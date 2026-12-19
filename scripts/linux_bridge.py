#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WaveCraft Linux Server Bridge
Handles remote SSH / SFTP interactions with Linux clusters, HPC nodes,
and native local WSL2 environments running Multiwfn.
"""

import sys
import os
import re
import json
import time
import shlex
import shutil
import fnmatch
import subprocess
import posixpath
from pathlib import Path
from typing import Dict, Any, List, Optional, Sequence

QUANTUM_EXTENSIONS = {
    ".fchk", ".chk", ".log", ".out", ".cub", ".cube", ".wfn", ".wfx",
    ".xyz", ".mol2", ".pdb", ".gjf", ".com", ".molden", ".dat", ".txt"
}

_SAFE_PROFILE_KEYS = {
    "CLUSTER_NAME", "TRANSPORT", "SCHEDULER", "SSH_HOST", "PORTAL_URL",
    "ALLOWED_WORKDIR", "DEFAULT_PARTITION", "EXCLUDE_NODES", "ALLOWED_NODES",
    "MAX_CPUS_SAFE", "MAX_MEM_GB_SAFE", "SCRATCH_MODE", "SCRATCH_ROOT",
    "REMOTE_MULTIWFN_PATH", "G16_ROOT", "ORCA_ROOT", "GMX_BIN",
}
_SSH_HOST_RE = re.compile(r"^[A-Za-z0-9._@:-]{1,128}$")
_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9._,:/-]{1,128}$")


def validate_remote_path(remote_path: str, allowed_workdir: Optional[str] = None) -> str:
    """Reject null bytes and '..' path-traversal segments on remote paths."""
    raw = (remote_path or "").strip()
    if not raw or "\x00" in raw:
        raise ValueError("必须提供合法的远端路径")
    norm_slash = raw.replace("\\", "/")
    parts = [p for p in norm_slash.split("/") if p]
    if any(p == ".." for p in parts):
        raise ValueError(f"安全拦截: 远端路径禁止包含 '..' 路径穿越段: {raw}")
    if allowed_workdir:
        aw = allowed_workdir.strip().replace("\\", "/").rstrip("/")
        if aw and not aw.startswith("~"):
            cand = posixpath.normpath(norm_slash)
            aw_norm = posixpath.normpath(aw)
            if cand != aw_norm and not cand.startswith(aw_norm + "/"):
                raise ValueError(
                    f"安全拦截: 远端路径 {raw} 超出允许工作目录 ALLOWED_WORKDIR ({aw_norm})"
                )
    return norm_slash


def is_wsl_mode(config: Dict[str, Any]) -> bool:
    host = str(config.get("host", "")).strip().lower()
    return bool(config.get("is_wsl")) or host in ("wsl", "localhost-wsl", "wsl-ubuntu", "wsl2")


_DISTRO_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def get_wsl_distro(config: Dict[str, Any]) -> str:
    distro = config.get("distro", "").strip() or config.get("wsl_distro", "").strip() or "Ubuntu"
    if not _DISTRO_RE.match(distro) or distro.startswith("-"):
        raise ValueError(f"非法 WSL 发行版名称: {distro}")
    return distro


def to_wsl_unc_path(linux_path: str, distro: str = "Ubuntu") -> str:
    distro = get_wsl_distro({"distro": distro})
    clean = linux_path.replace("\\", "/").strip()
    if clean.startswith("/"):
        clean = clean[1:]
    unc1 = os.path.join(f"\\\\wsl$\\{distro}", clean.replace("/", "\\"))
    if os.path.exists(unc1):
        return unc1
    unc2 = os.path.join(f"\\\\wsl.localhost\\{distro}", clean.replace("/", "\\"))
    if os.path.exists(unc2):
        return unc2
    return unc1


_WIN_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


def run_wsl_argv(argv: Sequence[str], distro: str = "Ubuntu", timeout: int = 60, input_bytes: bytes = None):
    distro = get_wsl_distro({"distro": distro})
    args = ["wsl", "-d", distro, "--", *argv]
    p = subprocess.Popen(
        args,
        stdin=subprocess.PIPE if input_bytes is not None else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=_WIN_NO_WINDOW,
    )
    out, err = p.communicate(input=input_bytes, timeout=timeout)
    return p.returncode, out, err


def run_wsl_command(cmd: str, distro: str = "Ubuntu", timeout: int = 60, input_data: str = None):
    distro = get_wsl_distro({"distro": distro})
    args = ["wsl", "-d", distro, "--", "bash", "-c", cmd]
    p = subprocess.Popen(
        args,
        stdin=subprocess.PIPE if input_data is not None else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=_WIN_NO_WINDOW,
    )
    out, err = p.communicate(input=input_data, timeout=timeout)
    return p.returncode, out, err


_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text or "")


def _decode_bytes(raw: bytes) -> str:
    if not raw:
        return ""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return raw.decode("gb18030")
        except Exception:
            return raw.decode("utf-8", errors="replace")


_MULTIWFN_PROBE_SNIPPET = (
    "[ -f \"$HOME/.bashrc\" ] && source \"$HOME/.bashrc\" >/dev/null 2>&1 || true; "
    "for cand in $(command -v Multiwfn_noGUI 2>/dev/null || true) "
    "$(command -v Multiwfn 2>/dev/null || true) "
    "$(command -v multiwfn 2>/dev/null || true) "
    "\"$HOME\"/Multiwfn*/Multiwfn_noGUI \"$HOME\"/Multiwfn*/Multiwfn "
    "\"$HOME\"/opt/Multiwfn*/Multiwfn_noGUI \"$HOME\"/opt/Multiwfn*/Multiwfn "
    "/opt/Multiwfn*/Multiwfn_noGUI /opt/Multiwfn*/Multiwfn "
    "/opt/soft/Multiwfn*/Multiwfn_noGUI /opt/soft/Multiwfn*/Multiwfn "
    "/opt/soft/multiwfn*/Multiwfn_noGUI /opt/soft/multiwfn*/Multiwfn "
    "/usr/local/Multiwfn*/Multiwfn_noGUI /usr/local/Multiwfn*/Multiwfn; do "
    "  [ -x \"$cand\" ] && echo \"$cand\"; "
    "done | awk '!seen[$0]++' | head -n 6 || true"
)


def create_ssh_client(config: Dict[str, Any]):
    try:
        import paramiko
    except ImportError:
        raise RuntimeError("Python 环境未安装 paramiko 库，请先执行 pip install paramiko 以启用远程 SSH")

    raw_host = config.get("host", "").strip()
    port = int(config.get("port", 22) or 22)
    username = config.get("username", "").strip()
    password = config.get("password")
    key_path = config.get("key_path")
    key_data = config.get("key_data")
    timeout = float(config.get("timeout", 10.0))

    # Automatically resolve ~/.ssh/config Host aliases (HostName, User, Port, IdentityFile)
    host = raw_host
    cfg_identity = None
    ssh_cfg_path = os.path.expanduser("~/.ssh/config")
    if raw_host and os.path.isfile(ssh_cfg_path):
        try:
            ssh_cfg = paramiko.SSHConfig()
            with open(ssh_cfg_path, "r", encoding="utf-8", errors="replace") as f:
                ssh_cfg.parse(f)
            looked = ssh_cfg.lookup(raw_host)
            if looked.get("hostname"):
                host = looked["hostname"]
            if not username and looked.get("user"):
                username = looked["user"]
            if looked.get("port") and (not config.get("port") or int(config.get("port", 22)) == 22):
                port = int(looked["port"])
            if looked.get("identityfile"):
                for cand in looked["identityfile"]:
                    expanded = os.path.expanduser(cand)
                    if os.path.isfile(expanded):
                        cfg_identity = expanded
                        break
        except Exception:
            pass

    if not host or not username:
        raise ValueError("必须提供 host 与 username（或选择 ~/.ssh/config 中已配置的主机别名）")

    client = paramiko.SSHClient()
    client.load_system_host_keys()
    known_hosts = os.path.expanduser("~/.ssh/known_hosts")
    if os.path.isfile(known_hosts):
        try:
            client.load_host_keys(known_hosts)
        except Exception:
            pass
    if bool(config.get("trust_host_key")):
        client.set_missing_host_key_policy(paramiko.WarningPolicy())
    else:
        client.set_missing_host_key_policy(paramiko.RejectPolicy())

    connect_kwargs = {
        "hostname": host,
        "port": port,
        "username": username,
        "timeout": timeout,
        "banner_timeout": timeout,
    }

    expanded_key = os.path.expanduser(key_path.strip()) if isinstance(key_path, str) and key_path.strip() else ""
    if password:
        connect_kwargs["password"] = password
    elif expanded_key and os.path.isfile(expanded_key):
        connect_kwargs["key_filename"] = expanded_key
    elif cfg_identity:
        connect_kwargs["key_filename"] = cfg_identity
    elif key_data:
        import io
        try:
            pkey = paramiko.RSAKey.from_private_key(io.StringIO(key_data))
        except Exception:
            pkey = paramiko.Ed25519Key.from_private_key(io.StringIO(key_data))
        connect_kwargs["pkey"] = pkey

    client.connect(**connect_kwargs)
    return client


def handle_test(payload: Dict[str, Any]) -> Dict[str, Any]:
    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        test_cmd = (
            "echo \"$HOME\"; echo '---'; uname -a; echo '---'; "
            "command -v Multiwfn_noGUI 2>/dev/null || command -v Multiwfn 2>/dev/null || command -v multiwfn 2>/dev/null || "
            "ls -1 \"$HOME\"/opt/Multiwfn*/Multiwfn* \"$HOME\"/Multiwfn*/Multiwfn* 2>/dev/null | head -n 1 || true; "
            "echo '---'; "
            "lscpu 2>/dev/null | grep 'Model name' | head -n 1 || true; "
            "echo '---'; nproc 2>/dev/null || true"
        )
        code, out, err = run_wsl_command(test_cmd, distro=distro, timeout=15)
        if code != 0 and not out:
            raise RuntimeError(f"WSL2 ({distro}) 测试连接失败: {err.strip()}")

        parts = out.split('---')
        remote_home = parts[0].strip() if len(parts) > 0 and parts[0].strip() else "~"
        uname = parts[1].strip() if len(parts) > 1 else ""
        multiwfn_path = parts[2].strip() if len(parts) > 2 else ""
        cpu_model = parts[3].strip() if len(parts) > 3 else ""
        cpu_cores = parts[4].strip() if len(parts) > 4 else ""

        return {
            "ok": True,
            "message": f"本地 WSL2 ({distro}) 原生连接成功",
            "remote_home": remote_home,
            "uname": uname,
            "cpu_model": cpu_model,
            "cpu_cores": int(cpu_cores) if cpu_cores.isdigit() else None,
            "remote_multiwfn_path": multiwfn_path if multiwfn_path else None,
            "is_wsl": True,
            "distro": distro,
        }

    client = create_ssh_client(payload)
    try:
        probe_sh = (
            "echo \"$HOME\"; echo '---'; uname -a; echo '---'; "
            + _MULTIWFN_PROBE_SNIPPET + "; "
            "echo '---'; lscpu 2>/dev/null | grep 'Model name' | head -n 1 || true; "
            "echo '---'; nproc 2>/dev/null || true"
        )
        stdin, stdout, stderr = client.exec_command(probe_sh, timeout=12)
        out = strip_ansi(_decode_bytes(stdout.read())).strip()
        parts = out.split('---')
        remote_home = parts[0].strip() if len(parts) > 0 and parts[0].strip() else "~"
        uname = parts[1].strip() if len(parts) > 1 else ""
        mwfn_cands = [ln.strip() for ln in (parts[2] if len(parts) > 2 else "").splitlines() if ln.strip()]
        multiwfn_path = mwfn_cands[0] if mwfn_cands else ""
        cpu_model = parts[3].strip() if len(parts) > 3 else ""
        cpu_cores = parts[4].strip() if len(parts) > 4 else ""

        return {
            "ok": True,
            "message": "SSH 连接成功",
            "remote_home": remote_home,
            "uname": uname,
            "cpu_model": cpu_model,
            "cpu_cores": int(cpu_cores) if cpu_cores.isdigit() else None,
            "remote_multiwfn_path": multiwfn_path if multiwfn_path else None,
            "detected_multiwfn_paths": mwfn_cands,
            "is_wsl": False,
        }
    finally:
        client.close()


def handle_list_files(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_dir = payload.get("remote_dir", "").strip() or "."
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    remote_dir = validate_remote_path(raw_dir, allowed_workdir=allowed_workdir) if raw_dir != "." else "."
    pattern = payload.get("pattern", "*").strip()

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        unc_dir = to_wsl_unc_path(remote_dir, distro=distro)

        if os.path.exists(unc_dir) and os.path.isdir(unc_dir):
            files: List[Dict[str, Any]] = []
            with os.scandir(unc_dir) as entries:
                for entry in entries:
                    name = entry.name
                    if name.startswith("."):
                        continue
                    try:
                        stat = entry.stat()
                        is_dir = entry.is_dir()
                        ext = os.path.splitext(name)[1].lower()
                        is_quantum = ext in QUANTUM_EXTENSIONS

                        if not is_dir and pattern and pattern != "*":
                            if not fnmatch.fnmatch(name.lower(), pattern.lower()):
                                continue

                        linux_path = (remote_dir.rstrip("/") + "/" + name).replace("//", "/")
                        files.append({
                            "name": name,
                            "path": linux_path,
                            "size": stat.st_size if not is_dir else 0,
                            "is_dir": is_dir,
                            "mtime": stat.st_mtime,
                            "is_quantum_file": is_quantum,
                            "ext": ext,
                        })
                    except Exception:
                        continue

            files.sort(key=lambda x: (not x["is_dir"], not x["is_quantum_file"], x["name"].lower()))
            return {
                "ok": True,
                "current_dir": remote_dir,
                "count": len(files),
                "files": files,
                "is_wsl": True,
            }

        # Fallback via wsl ls argv (no shell interpolation)
        code, out_bytes, _err_bytes = run_wsl_argv(["ls", "-la", "--", remote_dir], distro=distro)
        return {
            "ok": code == 0,
            "current_dir": remote_dir,
            "count": 0,
            "files": [],
            "raw_output": out_bytes.decode("utf-8", errors="replace"),
            "is_wsl": True,
        }

    client = create_ssh_client(payload)
    try:
        sftp = client.open_sftp()
        try:
            try:
                resolved_dir = sftp.normalize(remote_dir)
            except Exception:
                resolved_dir = remote_dir

            entries = sftp.listdir_attr(resolved_dir)
            files: List[Dict[str, Any]] = []

            for attr in entries:
                name = attr.filename
                if name.startswith("."):
                    continue
                is_dir = bool(attr.st_mode and (attr.st_mode & 0o040000))
                full_path = os.path.join(resolved_dir, name).replace("\\", "/")
                ext = os.path.splitext(name)[1].lower()
                is_quantum = ext in QUANTUM_EXTENSIONS

                if not is_dir and pattern and pattern != "*":
                    if not fnmatch.fnmatch(name.lower(), pattern.lower()):
                        continue

                files.append({
                    "name": name,
                    "path": full_path,
                    "size": attr.st_size if not is_dir else 0,
                    "is_dir": is_dir,
                    "mtime": attr.st_mtime,
                    "is_quantum_file": is_quantum,
                    "ext": ext,
                })

            files.sort(key=lambda x: (not x["is_dir"], not x["is_quantum_file"], x["name"].lower()))

            return {
                "ok": True,
                "current_dir": resolved_dir,
                "count": len(files),
                "files": files,
                "is_wsl": False,
            }
        finally:
            sftp.close()
    finally:
        client.close()


def handle_fetch_file(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_remote = payload.get("remote_path", "").strip()
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    remote_path = validate_remote_path(raw_remote, allowed_workdir=allowed_workdir)
    local_dir = payload.get("local_dir", "").strip() or "./uploads"

    abs_local_dir = os.path.abspath(local_dir)
    os.makedirs(abs_local_dir, exist_ok=True)
    raw_name = os.path.basename(remote_path.rstrip("/\\"))
    if not raw_name or raw_name in (".", "..") or "/" in raw_name or "\\" in raw_name or ":" in raw_name:
        raise ValueError(f"非法的远端文件名: {remote_path}")
    filename = raw_name
    local_path = os.path.abspath(os.path.join(abs_local_dir, filename))
    if os.path.commonpath([abs_local_dir, local_path]) != abs_local_dir:
        raise ValueError("安全拦截: 本地保存路径越界")

    start_t = time.time()

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        unc_path = to_wsl_unc_path(remote_path, distro=distro)
        if os.path.exists(unc_path) and os.path.isfile(unc_path):
            shutil.copyfile(unc_path, local_path)
            duration = time.time() - start_t
            file_size = os.path.getsize(local_path)
            return {
                "ok": True,
                "remote_path": remote_path,
                "local_path": local_path,
                "filename": filename,
                "size_bytes": file_size,
                "duration_seconds": round(duration, 3),
                "message": f"成功从 WSL2 读取文件 {filename} ({round(file_size / 1024 / 1024, 2)} MB)",
            }
        # Fallback to binary wsl cat argv (no shell interpolation, preserves binary/GBK bytes)
        code, out_bytes, _err_bytes = run_wsl_argv(["cat", "--", remote_path], distro=distro)
        if code == 0:
            with open(local_path, "wb") as f:
                f.write(out_bytes)
            duration = time.time() - start_t
            file_size = os.path.getsize(local_path)
            return {
                "ok": True,
                "remote_path": remote_path,
                "local_path": local_path,
                "filename": filename,
                "size_bytes": file_size,
                "duration_seconds": round(duration, 3),
                "message": f"成功从 WSL2 流式传输文件 {filename}",
            }
        raise FileNotFoundError(f"WSL2 文件不存在: {remote_path} (UNC: {unc_path})")

    client = create_ssh_client(payload)
    try:
        sftp = client.open_sftp()
        try:
            sftp.get(remote_path, local_path)
            duration = time.time() - start_t
            file_size = os.path.getsize(local_path)

            return {
                "ok": True,
                "remote_path": remote_path,
                "local_path": local_path,
                "filename": filename,
                "size_bytes": file_size,
                "duration_seconds": round(duration, 3),
                "message": f"成功拉取文件 {filename} ({round(file_size / 1024 / 1024, 2)} MB)",
            }
        finally:
            sftp.close()
    finally:
        client.close()


def _parse_optional_timeout(value: Any, default: float = 0.0):
    """Parse exec timeout; 0 / empty / None means unlimited (matches native multi-hour Multiwfn)."""
    try:
        t = float(value if value not in (None, "") else default)
    except (TypeError, ValueError):
        t = float(default)
    return None if t <= 0 else t


def handle_exec_cmd(payload: Dict[str, Any]) -> Dict[str, Any]:
    cmd = payload.get("command", "").strip()
    work_dir = payload.get("work_dir", "").strip()
    timeout = _parse_optional_timeout(payload.get("exec_timeout"), 60.0)

    if not cmd:
        raise ValueError("必须提供 command")

    full_cmd = f"cd -- {shlex.quote(work_dir)} && {cmd}" if work_dir else cmd

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        code, out_text, err_text = run_wsl_command(full_cmd, distro=distro, timeout=timeout)
        return {
            "ok": code == 0,
            "exit_code": code,
            "stdout": out_text,
            "stderr": err_text,
            "is_wsl": True,
        }

    client = create_ssh_client(payload)
    try:
        stdin, stdout, stderr = client.exec_command(full_cmd, timeout=timeout)
        out_text = strip_ansi(_decode_bytes(stdout.read()))
        err_text = strip_ansi(_decode_bytes(stderr.read()))
        exit_code = stdout.channel.recv_exit_status()

        return {
            "ok": True,
            "exit_code": exit_code,
            "stdout": out_text,
            "stderr": err_text,
            "is_wsl": False,
        }
    finally:
        client.close()


def handle_exec_multiwfn(payload: Dict[str, Any]) -> Dict[str, Any]:
    multiwfn_bin = payload.get("multiwfn_bin", "multiwfn").strip()
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    raw_file = payload.get("remote_file", "").strip()
    remote_file = validate_remote_path(raw_file, allowed_workdir=allowed_workdir)
    commands = payload.get("commands", [])
    raw_wd = payload.get("work_dir", "").strip() or os.path.dirname(remote_file) or "."
    work_dir = validate_remote_path(raw_wd, allowed_workdir=allowed_workdir) if raw_wd != "." else "."
    # Default 0 = unlimited so remote Multiwfn can run for hours/days just like local Multiwfn.
    timeout = _parse_optional_timeout(payload.get("exec_timeout"), 0.0)

    cmd_stream = "\n".join(commands) + "\n" if commands else ""

    safe_dir = shlex.quote(work_dir)
    safe_bin = shlex.quote(multiwfn_bin)
    safe_file = shlex.quote(remote_file)
    remote_cmd = (
        f"cd -- {safe_dir} && "
        f"export OMP_NUM_THREADS=$(nproc 2>/dev/null || echo 4); "
        f"exec {safe_bin} {safe_file}"
    )

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        code, out_text, err_text = run_wsl_command(
            remote_cmd, distro=distro, timeout=timeout, input_data=cmd_stream
        )
        return {
            "ok": code == 0,
            "exit_code": code,
            "stdout": out_text,
            "stderr": err_text,
            "work_dir": work_dir,
            "is_wsl": True,
        }

    client = create_ssh_client(payload)
    try:
        stdin, stdout, stderr = client.exec_command(remote_cmd, timeout=timeout)

        if cmd_stream:
            stdin.write(cmd_stream)
            stdin.flush()
            stdin.channel.shutdown_write()

        out_text = strip_ansi(stdout.read().decode('utf-8', errors='replace'))
        err_text = strip_ansi(stderr.read().decode('utf-8', errors='replace'))
        exit_code = stdout.channel.recv_exit_status()

        return {
            "ok": exit_code == 0,
            "exit_code": exit_code,
            "stdout": out_text,
            "stderr": err_text,
            "work_dir": work_dir,
            "is_wsl": False,
        }
    finally:
        client.close()


def _parse_profile_env(path: Path) -> Dict[str, Any]:
    kv: Dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        if k not in _SAFE_PROFILE_KEYS:
            continue
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        kv[k] = v
    profile_id = path.name[:-len(".profile.env")] if path.name.endswith(".profile.env") else path.stem
    return {
        "id": profile_id,
        "name": kv.get("CLUSTER_NAME") or profile_id,
        "transport": (kv.get("TRANSPORT") or ("web-cdp" if kv.get("PORTAL_URL") and not kv.get("SSH_HOST") else "ssh")).lower(),
        "scheduler": (kv.get("SCHEDULER") or "auto").lower(),
        "ssh_host": kv.get("SSH_HOST", ""),
        "portal_url": kv.get("PORTAL_URL", ""),
        "allowed_workdir": kv.get("ALLOWED_WORKDIR", ""),
        "default_partition": kv.get("DEFAULT_PARTITION", ""),
        "exclude_nodes": kv.get("EXCLUDE_NODES", ""),
        "allowed_nodes": kv.get("ALLOWED_NODES", ""),
        "max_cpus_safe": int(kv["MAX_CPUS_SAFE"]) if kv.get("MAX_CPUS_SAFE", "").isdigit() else None,
        "max_mem_gb_safe": int(kv["MAX_MEM_GB_SAFE"]) if kv.get("MAX_MEM_GB_SAFE", "").isdigit() else None,
        "scratch_mode": kv.get("SCRATCH_MODE", "shared"),
        "scratch_root": kv.get("SCRATCH_ROOT", "/tmp"),
        "remote_multiwfn_path": kv.get("REMOTE_MULTIWFN_PATH", "Multiwfn"),
    }


def _discover_ssh_config_hosts() -> List[Dict[str, Any]]:
    """Zero-plugin discovery of standard ~/.ssh/config Host aliases."""
    cfg_path = Path.home() / ".ssh" / "config"
    if not cfg_path.is_file():
        return []
    hosts: List[Dict[str, Any]] = []
    seen = set()
    try:
        current_aliases: List[str] = []
        current_hostname = ""
        current_user = ""
        def _flush():
            for alias in current_aliases:
                if alias in seen or not _SSH_HOST_RE.match(alias):
                    continue
                seen.add(alias)
                hosts.append({
                    "id": f"sshcfg_{alias}",
                    "name": f"{alias} (~/.ssh/config)",
                    "source": "ssh_config",
                    "transport": "ssh",
                    "scheduler": "auto",
                    "ssh_host": alias,
                    "hostname": current_hostname or alias,
                    "username": current_user,
                    "default_partition": "",
                    "max_cpus_safe": "",
                    "max_mem_gb_safe": "",
                    "allowed_nodes": "",
                    "exclude_nodes": "",
                    "allowed_workdir": "",
                    "scratch_root": "/tmp",
                    "remote_multiwfn_path": "Multiwfn",
                })
        for raw_line in cfg_path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw_line.split("#", 1)[0].strip()
            if not line:
                continue
            parts = line.split(None, 1)
            if len(parts) < 2:
                continue
            key, val = parts[0].lower(), parts[1].strip()
            if key == "host":
                _flush()
                current_aliases = [
                    tok for tok in val.split()
                    if "*" not in tok and "?" not in tok and not tok.startswith("!")
                ]
                current_hostname = ""
                current_user = ""
            elif key == "hostname" and not current_hostname:
                current_hostname = val
            elif key == "user" and not current_user:
                current_user = val
        _flush()
    except Exception:
        return []
    return hosts


def _discover_wsl_distros() -> List[str]:
    """Detect real installed WSL2 distributions (never hardcode 'Ubuntu' if not present)."""
    wsl_bin = shutil.which("wsl")
    if not wsl_bin:
        return []
    try:
        p = subprocess.Popen(
            [wsl_bin, "-l", "-q"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=_WIN_NO_WINDOW,
        )
        out_b, _ = p.communicate(timeout=4)
        if p.returncode != 0 or not out_b:
            return []
        text = out_b.decode("utf-16-le", errors="ignore") if b"\x00" in out_b else out_b.decode("utf-8", errors="ignore")
        distros = []
        for raw in text.splitlines():
            name = raw.replace("\ufeff", "").replace("\x00", "").strip()
            if name and _DISTRO_RE.match(name) and "docker-desktop" not in name.lower():
                distros.append(name)
        return distros
    except Exception:
        return []


def handle_hpc_profiles(_payload: Dict[str, Any]) -> Dict[str, Any]:
    """Read-only discovery of ~/.ssh/config hosts, WSL distros, & optional HPC profiles."""
    profiles_dir = Path.home() / ".hpc-web-copilot" / "profiles"
    profiles: List[Dict[str, Any]] = []
    seen_ssh_hosts = set()
    if profiles_dir.is_dir():
        for p in sorted(profiles_dir.glob("*.profile.env")):
            try:
                parsed = _parse_profile_env(p)
                parsed["source"] = "hpc_profile"
                profiles.append(parsed)
                if parsed.get("ssh_host"):
                    seen_ssh_hosts.add(parsed["ssh_host"])
            except Exception:
                continue
    ssh_hosts = _discover_ssh_config_hosts()
    for sh in ssh_hosts:
        if sh["ssh_host"] not in seen_ssh_hosts:
            profiles.append(sh)
    # Prioritize direct SSH-probeable clusters ahead of web-portal-only (web-cdp) profiles
    profiles.sort(key=lambda p: (0 if p.get("transport") == "ssh" else 1, p.get("name", "")))
    wsl_distros = _discover_wsl_distros()
    return {
        "ok": True,
        "profiles_dir": str(profiles_dir),
        "count": len(profiles),
        "profiles": profiles,
        "ssh_config_count": len(ssh_hosts),
        "wsl_distros": wsl_distros,
        "tools": {
            "ssh": bool(shutil.which("ssh")),
            "wsl": bool(shutil.which("wsl")),
            "hpc_web_copilot_cli": bool(shutil.which("hpc-web-copilot")),
        },
    }


def _run_readonly_ssh_alias(ssh_host: str, remote_cmd: str, timeout: int = 15):
    host = (ssh_host or "").strip()
    if not host or not _SSH_HOST_RE.match(host) or host.startswith("-"):
        raise ValueError(f"非法的 SSH 主机别名: {ssh_host}")
    ssh_bin = shutil.which("ssh")
    if not ssh_bin:
        raise RuntimeError("本机未检测到 OpenSSH 客户端 (ssh)，请安装 OpenSSH 或改用 Paramiko SSH 配置")
    argv = [
        ssh_bin,
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=8",
        "-o", "StrictHostKeyChecking=accept-new",
        "--",
        host,
        remote_cmd,
    ]
    p = subprocess.Popen(
        argv,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=_WIN_NO_WINDOW,
    )
    out, err = p.communicate(timeout=timeout)
    return p.returncode, out, err


def handle_hpc_probe(payload: Dict[str, Any]) -> Dict[str, Any]:
    """100% read-only HPC scheduler/node/queue probe (Slurm / SGE / PBS)."""
    scheduler = str(payload.get("scheduler", "auto")).strip().lower() or "auto"
    ssh_alias = str(payload.get("ssh_host", "")).strip()
    timeout = min(max(int(payload.get("timeout", 18)), 5), 45)

    probe_script = (
        "echo '===HOST==='; uname -snrm; "
        "echo '===SCHED==='; "
        "if command -v sinfo >/dev/null 2>&1; then echo slurm; "
        "elif command -v qhost >/dev/null 2>&1; then echo sge; "
        "elif command -v pbsnodes >/dev/null 2>&1; then echo pbs; "
        "else echo none; fi; "
        "echo '===NODES==='; "
        "if command -v sinfo >/dev/null 2>&1; then sinfo -N -h -o '%N|%P|%t|%C|%m|%e|%O' 2>/dev/null | head -n 60; "
        "elif command -v qhost >/dev/null 2>&1; then qhost 2>/dev/null | head -n 60; "
        "elif command -v pbsnodes >/dev/null 2>&1; then pbsnodes -aS 2>/dev/null | head -n 60; "
        "else nproc 2>/dev/null || true; free -h 2>/dev/null | head -n 3 || true; fi; "
        "echo '===QUEUE==='; "
        "if command -v squeue >/dev/null 2>&1; then squeue --me -h -o '%i|%j|%t|%M|%N|%P' 2>/dev/null | head -n 40; "
        "elif command -v qstat >/dev/null 2>&1; then qstat 2>/dev/null | head -n 40; "
        "else true; fi; "
        "echo '===SOFTWARE==='; "
        "[ -f \"$HOME/.bashrc\" ] && source \"$HOME/.bashrc\" >/dev/null 2>&1 || true; "
        "for b in Multiwfn_noGUI Multiwfn multiwfn g16 orca gmx vasp_std lmp; do "
        "  p=$(command -v \"$b\" 2>/dev/null || true); [ -n \"$p\" ] && echo \"$b=$p\"; "
        "done; "
        "for cand in \"$HOME\"/Multiwfn*/Multiwfn_noGUI \"$HOME\"/Multiwfn*/Multiwfn "
        "\"$HOME\"/opt/Multiwfn*/Multiwfn_noGUI \"$HOME\"/opt/Multiwfn*/Multiwfn "
        "/opt/Multiwfn*/Multiwfn_noGUI /opt/Multiwfn*/Multiwfn "
        "/opt/soft/Multiwfn*/Multiwfn_noGUI /opt/soft/Multiwfn*/Multiwfn "
        "/opt/soft/multiwfn*/Multiwfn_noGUI /opt/soft/multiwfn*/Multiwfn; do "
        "  [ -x \"$cand\" ] && echo \"Multiwfn_detected=$cand\"; "
        "done; true"
    )

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        code, out, err = run_wsl_command(probe_script, distro=distro, timeout=timeout)
        transport_used = f"wsl:{distro}"
    elif ssh_alias and not payload.get("password") and not payload.get("key_data"):
        code, out, err = _run_readonly_ssh_alias(ssh_alias, probe_script, timeout=timeout)
        transport_used = f"ssh-alias:{ssh_alias}"
    else:
        client = create_ssh_client(payload)
        try:
            _stdin, stdout, stderr = client.exec_command(probe_script, timeout=timeout)
            out = stdout.read().decode("utf-8", errors="replace")
            err = stderr.read().decode("utf-8", errors="replace")
            code = stdout.channel.recv_exit_status()
            transport_used = "ssh-paramiko"
        finally:
            client.close()

    if code != 0 and not out.strip():
        raise RuntimeError(f"只读集群探测失败 ({transport_used}): {err.strip() or f'exit={code}'}")

    def _section(text: str, marker: str, next_marker: Optional[str]) -> str:
        start = text.find(marker)
        if start < 0:
            return ""
        start += len(marker)
        end = text.find(next_marker, start) if next_marker else len(text)
        if end < 0:
            end = len(text)
        return text[start:end].strip()

    host_info = _section(out, "===HOST===", "===SCHED===")
    detected_sched = _section(out, "===SCHED===", "===NODES===").splitlines()[0].strip() if "===SCHED===" in out else scheduler
    nodes_raw = _section(out, "===NODES===", "===QUEUE===")
    queue_raw = _section(out, "===QUEUE===", "===SOFTWARE===")
    sw_raw = _section(out, "===SOFTWARE===", None)

    nodes_parsed: List[Dict[str, Any]] = []
    if detected_sched == "slurm" and nodes_raw:
        for line in nodes_raw.splitlines():
            cols = line.strip().split("|")
            if len(cols) >= 5:
                nodes_parsed.append({
                    "node": cols[0],
                    "partition": cols[1],
                    "state": cols[2],
                    "cpus_aiot": cols[3],
                    "mem_mb": cols[4],
                    "free_mem_mb": cols[5] if len(cols) > 5 else "",
                    "load": cols[6] if len(cols) > 6 else "",
                })
    elif detected_sched == "sge" and nodes_raw:
        for line in nodes_raw.splitlines():
            s = line.strip()
            if not s or s.startswith("HOSTNAME") or s.startswith("-") or s.startswith("global"):
                continue
            cols = s.split()
            if len(cols) >= 9:
                load_val = cols[6]
                nodes_parsed.append({
                    "node": cols[0],
                    "partition": "all.q",
                    "state": "down" if load_val == "-" else "idle/mix",
                    "cpus_aiot": f"{cols[2]} cores",
                    "mem_mb": cols[7],
                    "free_mem_mb": f"used {cols[8]}",
                    "load": load_val,
                })

    queue_parsed: List[Dict[str, Any]] = []
    if detected_sched == "slurm" and queue_raw:
        for line in queue_raw.splitlines():
            cols = line.strip().split("|")
            if len(cols) >= 4:
                queue_parsed.append({
                    "job_id": cols[0],
                    "name": cols[1],
                    "state": cols[2],
                    "elapsed": cols[3],
                    "nodes": cols[4] if len(cols) > 4 else "",
                    "partition": cols[5] if len(cols) > 5 else "",
                })
    elif detected_sched == "sge" and queue_raw:
        for line in queue_raw.splitlines():
            s = line.strip()
            if not s or s.startswith("job-ID") or s.startswith("-"):
                continue
            cols = s.split()
            if len(cols) >= 8 and cols[0].isdigit():
                q_and_node = cols[7] if "@" in cols[7] else ""
                if "@" in q_and_node:
                    part, nd = q_and_node.split("@", 1)
                    slots = cols[8] if len(cols) > 8 else ""
                else:
                    part, nd = "pending", "queued"
                    slots = cols[7]
                queue_parsed.append({
                    "job_id": cols[0],
                    "name": cols[2],
                    "state": cols[4],
                    "elapsed": f"{cols[5]} {cols[6]}",
                    "nodes": f"{nd} ({slots}c)" if slots else nd,
                    "partition": part,
                })

    software: Dict[str, str] = {}
    for line in sw_raw.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            software[k.strip()] = v.strip()

    return {
        "ok": True,
        "readonly": True,
        "transport": transport_used,
        "host_info": host_info,
        "scheduler": detected_sched or scheduler,
        "nodes": nodes_parsed,
        "nodes_raw": nodes_raw,
        "queue": queue_parsed,
        "queue_raw": queue_raw,
        "software": software,
    }


def handle_hpc_gen_job(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Generate guardrail-enforced Slurm/SGE/PBS job script preview (zero disk writes)."""
    software = str(payload.get("software", "gaussian")).strip().lower()
    if software not in ("gaussian", "multiwfn", "orca", "gromacs"):
        raise ValueError(f"不支持的作业软件类型: {software}")
    scheduler = str(payload.get("scheduler", "slurm")).strip().lower()
    if scheduler not in ("slurm", "sge", "pbs"):
        scheduler = "slurm"

    job_name = re.sub(r"[^A-Za-z0-9._-]", "_", str(payload.get("job_name", "wavecraft_job")).strip() or "wavecraft_job")[:48]
    input_file = str(payload.get("input_file", "job.gjf")).strip() or "job.gjf"
    if "\n" in input_file or "\r" in input_file or ";" in input_file or "`" in input_file:
        raise ValueError("input_file 包含非法控制字符")

    req_cpus = max(1, int(payload.get("cpus", 8)))
    req_mem_gb = max(1, int(payload.get("mem_gb", 16)))
    max_cpus = payload.get("max_cpus_safe")
    max_mem = payload.get("max_mem_gb_safe")
    warnings: List[str] = []

    if isinstance(max_cpus, int) and max_cpus > 0 and req_cpus > max_cpus:
        warnings.append(f"请求核数 {req_cpus} 超过安全上限 MAX_CPUS_SAFE={max_cpus}，已自动钳制为 {max_cpus}")
        req_cpus = max_cpus
    if isinstance(max_mem, int) and max_mem > 0 and req_mem_gb > max_mem:
        warnings.append(f"请求内存 {req_mem_gb} GB 超过安全上限 MAX_MEM_GB_SAFE={max_mem} GB，已自动钳制为 {max_mem} GB")
        req_mem_gb = max_mem

    partition = str(payload.get("partition", "")).strip()
    exclude_nodes = str(payload.get("exclude_nodes", "")).strip()
    allowed_workdir = str(payload.get("allowed_workdir", "")).strip()
    scratch_mode = str(payload.get("scratch_mode", "tmp")).strip().lower()
    scratch_root = str(payload.get("scratch_root", "/tmp")).strip() or "/tmp"

    for label, val in [("allowed_workdir", allowed_workdir), ("scratch_root", scratch_root)]:
        if any(ch in val for ch in ("\n", "\r", "\x00", "`", ";")):
            raise ValueError(f"{label} 包含非法控制字符或命令分隔符")

    for label, val in [("partition", partition), ("exclude_nodes", exclude_nodes)]:
        if val and not _SAFE_TOKEN_RE.match(val):
            raise ValueError(f"非法的 {label} 参数: {val}")

    lines: List[str] = ["#!/usr/bin/env bash", "set -euo pipefail", ""]
    if scheduler == "slurm":
        lines.append(f"#SBATCH --job-name={job_name}")
        if partition:
            lines.append(f"#SBATCH --partition={partition}")
        lines.append("#SBATCH --nodes=1")
        lines.append(f"#SBATCH --ntasks-per-node={req_cpus}")
        lines.append(f"#SBATCH --mem={req_mem_gb}G")
        if exclude_nodes:
            lines.append(f"#SBATCH --exclude={exclude_nodes}")
        lines.append(f"#SBATCH --output={job_name}_%j.out")
        lines.append(f"#SBATCH --error={job_name}_%j.err")
    elif scheduler == "sge":
        lines.append(f"#$ -N {job_name}")
        if partition:
            lines.append(f"#$ -q {partition}")
        lines.append(f"#$ -pe smp {req_cpus}")
        lines.append("#$ -cwd")
        lines.append("#$ -j y")
    else:
        lines.append(f"#PBS -N {job_name}")
        lines.append(f"#PBS -l select=1:ncpus={req_cpus}:mem={req_mem_gb}gb")
        lines.append("#PBS -j oe")

    lines.append("")
    if allowed_workdir:
        lines.append(f"# Guardrail: ALLOWED_WORKDIR={allowed_workdir}")
    lines.append('SUBMIT_DIR="${SLURM_SUBMIT_DIR:-${PBS_O_WORKDIR:-$PWD}}"')
    lines.append('cd -- "$SUBMIT_DIR"')
    lines.append(f"export OMP_NUM_THREADS={req_cpus}")

    if scratch_mode == "tmp":
        safe_sroot = shlex.quote(scratch_root)
        lines.extend([
            f'SCRATCH_DIR={safe_sroot}/"${{USER}}.${{SLURM_JOB_ID:-${{JOB_ID:-$$}}}}"',
            'mkdir -p "$SCRATCH_DIR"',
            'cleanup() {',
            '  rc=$?',
            '  cp -f "$SCRATCH_DIR"/*.fchk "$SCRATCH_DIR"/*.log "$SCRATCH_DIR"/*.out "$SCRATCH_DIR"/*.cub "$SUBMIT_DIR/" 2>/dev/null || true',
            '  rm -rf "$SCRATCH_DIR"',
            '  exit $rc',
            '}',
            'trap cleanup EXIT',
            'export GAUSS_SCRDIR="$SCRATCH_DIR"',
        ])

    g16_mem_ratio = float(payload.get("g16_mem_ratio") or 0.82)
    g16_mem_ratio = min(0.95, max(0.30, g16_mem_ratio))
    kmp_stack = str(payload.get("kmp_stacksize") or "200000000").strip()
    if not kmp_stack.isdigit():
        kmp_stack = "200000000"
    remote_mwfn = str(payload.get("remote_multiwfn_path") or "Multiwfn_noGUI").strip() or "Multiwfn_noGUI"
    if not _SAFE_TOKEN_RE.match(remote_mwfn):
        remote_mwfn = "Multiwfn_noGUI"

    safe_in = shlex.quote(input_file)
    lines.append("")
    if software == "gaussian":
        g16_mem = max(1, int(req_mem_gb * g16_mem_ratio))
        lines.extend([
            f"# %mem={g16_mem}GB ({int(round(g16_mem_ratio*100))}% of {req_mem_gb}G), %nprocshared={req_cpus}",
            f"g16 {safe_in}",
            'for chk in *.chk; do [ -f "$chk" ] && formchk "$chk" "${chk%.chk}.fchk"; done',
        ])
    elif software == "multiwfn":
        lines.extend([
            f"export KMP_STACKSIZE={kmp_stack}",
            f"{shlex.quote(remote_mwfn)} {safe_in} < multiwfn_cmds.txt > {job_name}_mwfn.log",
        ])
    elif software == "orca":
        maxcore = max(256, int((req_mem_gb * 1024) / (req_cpus * 1.3)))
        lines.extend([
            f"# Recommended %maxcore {maxcore} (nprocs * maxcore * 1.3 <= {req_mem_gb} GB)",
            f"$(command -v orca) {safe_in} > {job_name}.out",
            f"orca_2mkl {shlex.quote(Path(input_file).stem)} -molden || true",
        ])
    elif software == "gromacs":
        lines.extend([
            f"gmx mdrun -deffnm {shlex.quote(Path(input_file).stem)} -ntomp {req_cpus} -cpi -append",
        ])

    return {
        "ok": True,
        "preview_only": True,
        "software": software,
        "scheduler": scheduler,
        "cpus": req_cpus,
        "mem_gb": req_mem_gb,
        "warnings": warnings,
        "script": "\n".join(lines) + "\n",
    }


def main():
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    data = {}
    if len(sys.argv) >= 3 and sys.argv[1] == "--json":
        data = json.loads(sys.argv[2])
    elif not sys.stdin.isatty():
        raw_input = sys.stdin.read()
        if raw_input.strip():
            data = json.loads(raw_input)
    elif len(sys.argv) >= 2:
        data = {"action": sys.argv[1]}

    action = data.get("action", "")

    try:
        if action == "test":
            res = handle_test(data)
        elif action == "list_files":
            res = handle_list_files(data)
        elif action == "fetch_file":
            res = handle_fetch_file(data)
        elif action == "exec_cmd":
            res = handle_exec_cmd(data)
        elif action == "exec_multiwfn":
            res = handle_exec_multiwfn(data)
        elif action == "hpc_profiles":
            res = handle_hpc_profiles(data)
        elif action == "hpc_probe":
            res = handle_hpc_probe(data)
        elif action == "hpc_gen_job":
            res = handle_hpc_gen_job(data)
        else:
            res = {"ok": False, "error": f"未知 action: {action}"}
        print(json.dumps(res, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
