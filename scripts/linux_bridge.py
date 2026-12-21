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
    try:
        out, err = p.communicate(input=input_bytes, timeout=timeout)
    except subprocess.TimeoutExpired:
        p.kill()
        p.communicate()
        raise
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


_MULTIWFN_PROBE_RAW = (
    "[ -f \"$HOME/.bashrc\" ] && source \"$HOME/.bashrc\" >/dev/null 2>&1 || true; "
    "for cand in $(command -v Multiwfn_noGUI 2>/dev/null || true) "
    "$(command -v Multiwfn 2>/dev/null || true) "
    "$(command -v multiwfn 2>/dev/null || true) "
    "\"$HOME\"/Multiwfn*/Multiwfn_noGUI \"$HOME\"/Multiwfn*/Multiwfn "
    "\"$HOME\"/*/Multiwfn*/Multiwfn_noGUI \"$HOME\"/*/Multiwfn*/Multiwfn "
    "\"$HOME\"/software/*/Multiwfn* \"$HOME\"/apps/*/Multiwfn* "
    "\"$HOME\"/opt/Multiwfn*/Multiwfn_noGUI \"$HOME\"/opt/Multiwfn*/Multiwfn "
    "/opt/Multiwfn*/Multiwfn_noGUI /opt/Multiwfn*/Multiwfn "
    "/opt/soft/Multiwfn*/Multiwfn_noGUI /opt/soft/Multiwfn*/Multiwfn "
    "/opt/soft/multiwfn*/Multiwfn_noGUI /opt/soft/multiwfn*/Multiwfn "
    "/opt/soft/*/Multiwfn*/Multiwfn_noGUI /opt/soft/*/Multiwfn*/Multiwfn "
    "/opt/*/Multiwfn*/Multiwfn_noGUI /opt/*/Multiwfn*/Multiwfn "
    "/usr/local/Multiwfn*/Multiwfn_noGUI /usr/local/Multiwfn*/Multiwfn "
    "/usr/local/*/Multiwfn*/Multiwfn_noGUI /usr/local/*/Multiwfn*/Multiwfn; do "
    "  [ -f \"$cand\" ] && [ -x \"$cand\" ] && echo \"$cand\"; "
    "done | awk '!seen[$0]++' | head -n 6; "
    "( command -v timeout >/dev/null 2>&1 && "
    "  timeout 4 find \"$HOME\" /opt /usr/local /usr/share -maxdepth 4 -type f "
    "  \\( -name 'Multiwfn_noGUI' -o -name 'Multiwfn' -o -name 'multiwfn' \\) "
    "  -perm -u+x 2>/dev/null || true ) | head -n 8 "
    "| while read -r f; do echo \"$f\"; done | awk '!seen[$0]++' | head -n 10"
)


def _detect_scheduler_snippet() -> str:
    return (
        "if command -v sinfo >/dev/null 2>&1 || command -v squeue >/dev/null 2>&1 || command -v sbatch >/dev/null 2>&1; then echo slurm; "
        "elif command -v qhost >/dev/null 2>&1 || command -v qconf >/dev/null 2>&1 || command -v qsub >/dev/null 2>&1 && command -v qstat >/dev/null 2>&1; then echo sge; "
        "elif command -v pbsnodes >/dev/null 2>&1; then echo pbs; "
        "else echo none; fi"
    )


def _build_test_probe_script() -> str:
    return (
        "echo \"$HOME\"; echo '---'; "
        + _MULTIWFN_PROBE_SNIPPET + "; "
        "echo '---'; uname -a; echo '---'; "
        + _detect_scheduler_snippet() + "; "
        "echo '---'; lscpu 2>/dev/null | grep 'Model name' | head -n 1 || true; "
        "echo '---'; nproc 2>/dev/null || true"
    )


_MULTIWFN_PROBE_SNIPPET = "(" + _MULTIWFN_PROBE_RAW + ") | awk '!seen[$0]++' | head -n 8"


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


def _parse_test_probe_output(out: str) -> Dict[str, Any]:
    parts = out.split("---")
    remote_home = parts[0].strip() if len(parts) > 0 and parts[0].strip() else "~"
    mwfn_cands = [
        ln.strip()
        for ln in (parts[1] if len(parts) > 1 else "").splitlines()
        if ln.strip() and ln.strip().startswith("/")
    ]
    uname = parts[2].strip() if len(parts) > 2 else ""
    sched_raw = parts[3].strip().splitlines()[0].strip().lower() if len(parts) > 3 and parts[3].strip() else "none"
    scheduler = sched_raw if sched_raw in ("slurm", "sge", "pbs") else "none"
    cpu_model = parts[4].strip() if len(parts) > 4 else ""
    cpu_cores = parts[5].strip() if len(parts) > 5 else ""
    return {
        "remote_home": remote_home,
        "detected_multiwfn_paths": mwfn_cands,
        "remote_multiwfn_path": mwfn_cands[0] if mwfn_cands else None,
        "uname": uname,
        "scheduler": scheduler,
        "cpu_model": cpu_model,
        "cpu_cores": int(cpu_cores) if cpu_cores.isdigit() else None,
    }


def handle_test(payload: Dict[str, Any]) -> Dict[str, Any]:
    probe_sh = _build_test_probe_script()
    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        code, out, err = run_wsl_command(probe_sh, distro=distro, timeout=18)
        if code != 0 and not out:
            raise RuntimeError(f"WSL2 ({distro}) 测试连接失败: {err.strip()}")
        parsed = _parse_test_probe_output(strip_ansi(out))
        parsed.update({
            "ok": True,
            "message": f"本地 WSL2 ({distro}) 原生连接成功 · 调度器: {parsed['scheduler']}",
            "is_wsl": True,
            "distro": distro,
        })
        return parsed

    client = create_ssh_client(payload)
    try:
        _stdin, stdout, stderr = client.exec_command(probe_sh, timeout=18)
        out = strip_ansi(_decode_bytes(stdout.read())).strip()
        parsed = _parse_test_probe_output(out)
        parsed.update({
            "ok": True,
            "message": f"SSH 连接成功 · 调度器: {parsed['scheduler']}",
            "is_wsl": False,
        })
        return parsed
    finally:
        client.close()


def handle_list_files(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_dir = payload.get("remote_dir", "").strip() or "."
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    remote_dir = validate_remote_path(raw_dir, allowed_workdir=allowed_workdir) if raw_dir != "." else "."
    pattern = payload.get("pattern", "*").strip()

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        if remote_dir == "~" or remote_dir.startswith("~/"):
            _code, _out, _err = run_wsl_command(
                f"cd -- {_shell_dir_expr(remote_dir)} && pwd -P", distro=distro, timeout=15
            )
            resolved = (_out or "").strip().splitlines()
            if _code == 0 and resolved:
                remote_dir = resolved[-1].strip()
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


def handle_remote_cube(payload: Dict[str, Any]) -> Dict[str, Any]:
    allowed = payload.get("allowed_workdir") or None
    keys = ("action", "plane", "slice_index", "isovalue", "include_negative", "max_dim")
    request = {key: payload[key] for key in keys if key in payload}
    request["allowed_workdir"] = allowed
    for key in ("remote_path", "color_remote_path"):
        if key == "color_remote_path" and not payload.get(key):
            continue
        path = validate_remote_path(payload.get(key, ""), allowed)
        if not path.lower().endswith((".cube", ".cub")):
            raise ValueError("仅支持 .cub / .cube 文件")
        request[key] = path

    # Only data fields enter the JSON literal. No filenames or credentials in argv.
    worker = Path(__file__).with_name("remote_cube.py").read_bytes()
    program = worker + f"\nrespond(json.loads({json.dumps(request)!r}))\n".encode("ascii")
    argv = ["env", "OPENBLAS_NUM_THREADS=1", "OMP_NUM_THREADS=1", "python3", "-"]
    if is_wsl_mode(payload):
        code, out, err = run_wsl_argv(argv, distro=get_wsl_distro(payload),
                                      timeout=180, input_bytes=program)
    else:
        client = create_ssh_client(payload)
        try:
            stdin, stdout, stderr = client.exec_command(" ".join(argv), timeout=180)
            stdin.write(program)
            stdin.channel.shutdown_write()
            out = stdout.read(32 * 1024 * 1024)
            if len(out) >= 32 * 1024 * 1024:
                raise ValueError("远程预览超出限制，请降低 max_dim")
            err = stderr.read(4096)
            code = stdout.channel.recv_exit_status()
        finally:
            client.close()
    if code or not out:
        raise ValueError(_decode_bytes(err)[:500] or "远端 Python 3 提取失败")
    result = json.loads(out)
    if result.get("ok"):
        # Exact response bytes on stdout, including JSON, Base64 and the newline.
        result["wire_bytes"] = len(out)
        result["compression_ratio"] = result["raw_cube_bytes"] / len(out)
    return result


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


_REMOTE_TEXT_MAX_BYTES = 4 * 1024 * 1024


def handle_read_file(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Read a remote text file for the in-app SFTP editor."""
    raw_remote = payload.get("remote_path", "").strip()
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    remote_path = validate_remote_path(raw_remote, allowed_workdir=allowed_workdir)
    raw = b""
    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        unc = to_wsl_unc_path(remote_path, distro=distro)
        if os.path.isfile(unc):
            size = os.path.getsize(unc)
            if size > _REMOTE_TEXT_MAX_BYTES:
                raise ValueError(f"文件过大 ({round(size / 1024 / 1024, 2)} MB)，不支持内置文本编辑器")
            with open(unc, "rb") as f:
                raw = f.read(_REMOTE_TEXT_MAX_BYTES + 1)
        else:
            code, out_b, _err_b = run_wsl_argv(["cat", "--", remote_path], distro=distro, timeout=20)
            if code != 0:
                raise FileNotFoundError(f"WSL2 文件不存在或无权限读取: {remote_path}")
            raw = out_b[:_REMOTE_TEXT_MAX_BYTES + 1]
    else:
        client = create_ssh_client(payload)
        try:
            sftp = client.open_sftp()
            try:
                stat = sftp.stat(remote_path)
                if stat.st_size is not None and stat.st_size > _REMOTE_TEXT_MAX_BYTES:
                    raise ValueError(f"文件过大 ({round(stat.st_size / 1024 / 1024, 2)} MB)，不支持内置文本编辑器")
                with sftp.open(remote_path, "rb") as f:
                    raw = f.read(_REMOTE_TEXT_MAX_BYTES + 1)
            finally:
                sftp.close()
        finally:
            client.close()
    if len(raw) > _REMOTE_TEXT_MAX_BYTES:
        raise ValueError("文件超过 4 MB 上限，不支持内置文本编辑器")
    if b"\x00" in raw[:4096]:
        raise ValueError("检测到二进制文件，内置编辑器仅支持文本文件")
    return {
        "ok": True,
        "remote_path": remote_path,
        "content": _decode_bytes(raw),
        "size": len(raw),
    }


def handle_write_file(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Save UTF-8 text content to a remote file via SFTP/WSL."""
    raw_remote = payload.get("remote_path", "").strip()
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    remote_path = validate_remote_path(raw_remote, allowed_workdir=allowed_workdir)
    content = payload.get("content", "")
    if not isinstance(content, str):
        raise ValueError("content 必须为字符串")
    encoded = content.encode("utf-8")
    if len(encoded) > _REMOTE_TEXT_MAX_BYTES:
        raise ValueError("内容超过 4 MB 上限，无法保存")

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        unc = to_wsl_unc_path(remote_path, distro=distro)
        try:
            with open(unc, "wb") as f:
                f.write(encoded)
        except Exception:
            code, _out_b, err_b = run_wsl_argv(["tee", "--", remote_path], distro=distro, input_bytes=encoded, timeout=20)
            if code != 0:
                raise RuntimeError(f"写入 WSL2 文件失败: {_decode_bytes(err_b).strip()}")
    else:
        client = create_ssh_client(payload)
        try:
            sftp = client.open_sftp()
            try:
                with sftp.open(remote_path, "wb") as f:
                    f.write(encoded)
            finally:
                sftp.close()
        finally:
            client.close()
    return {
        "ok": True,
        "remote_path": remote_path,
        "bytes_written": len(encoded),
        "message": f"已保存到远程文件 {remote_path} ({len(encoded)} bytes)",
    }


_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024  # 1 GiB safety cap
_SAFE_REMOTE_NAME_RE = re.compile(r"^[^/\\:\x00-\x1f]{1,200}$")


def handle_upload_file(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Upload a local file (current molecule / .gjf / project file) to remote via SFTP/WSL."""
    local_path = str(payload.get("local_path", "")).strip()
    if not local_path:
        raise ValueError("必须提供 local_path")
    local_abs = os.path.abspath(os.path.expanduser(local_path))
    if not os.path.isfile(local_abs):
        raise FileNotFoundError(f"本地文件不存在: {local_abs}")
    size = os.path.getsize(local_abs)
    if size > _UPLOAD_MAX_BYTES:
        raise ValueError(f"本地文件过大 ({round(size / 1024 / 1024, 1)} MB)，超过 1 GB 上传上限")

    remote_dir = str(payload.get("remote_dir", "")).strip() or "~"
    allowed_workdir = payload.get("allowed_workdir", "").strip() or None
    raw_name = str(payload.get("remote_name", "")).strip() or os.path.basename(local_abs)
    if (
        not raw_name
        or raw_name in (".", "..")
        or "/" in raw_name
        or "\\" in raw_name
        or ":" in raw_name
        or not _SAFE_REMOTE_NAME_RE.match(raw_name)
    ):
        raise ValueError(f"非法的远端文件名: {raw_name}")

    joined = posixpath.join(remote_dir, raw_name) if remote_dir not in (".", "") else raw_name
    remote_path = validate_remote_path(joined, allowed_workdir=allowed_workdir)

    start_t = time.time()
    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        # Ensure remote directory exists via wsl mkdir (handles ~ expansion correctly).
        run_wsl_argv(["mkdir", "-p", "--", remote_dir], distro=distro, timeout=15)
        unc_path = to_wsl_unc_path(remote_path, distro=distro)
        os.makedirs(os.path.dirname(unc_path), exist_ok=True)
        shutil.copyfile(local_abs, unc_path)
    else:
        client = create_ssh_client(payload)
        try:
            sftp = client.open_sftp()
            try:
                try:
                    sftp.stat(remote_dir)
                except Exception:
                    # Create remote directory (best-effort; supports simple non-recursive paths).
                    parts = remote_dir.rstrip("/").split("/")
                    cur = ""
                    for part in parts:
                        if not part:
                            cur += "/"
                            continue
                        cur = posixpath.join(cur, part) if cur else part
                        if cur == "~":
                            continue
                        try:
                            sftp.stat(cur)
                        except Exception:
                            try:
                                sftp.mkdir(cur)
                            except Exception:
                                pass
                sftp.put(local_abs, remote_path)
            finally:
                sftp.close()
        finally:
            client.close()

    duration = time.time() - start_t
    return {
        "ok": True,
        "remote_path": remote_path,
        "filename": raw_name,
        "size_bytes": size,
        "duration_seconds": round(duration, 3),
        "message": f"已上传 {raw_name} 到 {remote_path} ({round(size / 1024 / 1024, 2)} MB)",
    }


def _parse_optional_timeout(value: Any, default: float = 0.0):
    """Parse exec timeout; 0 / empty / None means unlimited (matches native multi-hour Multiwfn)."""
    try:
        t = float(value if value not in (None, "") else default)
    except (TypeError, ValueError):
        t = float(default)
    return None if t <= 0 else t


_SHELL_PRELUDE = (
    "shopt -s expand_aliases 2>/dev/null || true\n"
    "[ -f \"$HOME/.bashrc\" ] && source \"$HOME/.bashrc\" >/dev/null 2>&1 || true\n"
    "alias ll >/dev/null 2>&1 || alias ll='ls -alF'\n"
    "alias la >/dev/null 2>&1 || alias la='ls -A'\n"
    "alias l >/dev/null 2>&1 || alias l='ls -CF'\n"
)


def _shell_dir_expr(path: str) -> str:
    """Quote a remote directory for bash while letting '~' expand to $HOME."""
    p = (path or "").strip()
    if p == "~":
        return '"$HOME"'
    if p.startswith("~/"):
        rest = p[2:].rstrip("/")
        return '"$HOME"' + ("/" + shlex.quote(rest) if rest else "")
    return shlex.quote(p)


_SIMPLE_BASH_WRAP_RE = re.compile(r"^\s*bash\s+-(?:l?c|lc)\s+(.+?)\s*$", re.S)


def _unwrap_simple_bash_lc(cmd: str) -> str:
    """Unwrap legacy 'bash -lc \"ll\"' wrappers so aliases/functions still resolve."""
    m = _SIMPLE_BASH_WRAP_RE.match(cmd or "")
    if not m:
        return cmd
    try:
        parts = shlex.split(m.group(1).strip())
    except Exception:
        return cmd
    if len(parts) == 1 and parts[0].strip():
        return parts[0].strip()
    return cmd


def _build_interactive_friendly_cmd(cmd: str, work_dir: str) -> str:
    """Run user command in a login bash with alias/function support (e.g. ll, module, conda)."""
    cmd = _unwrap_simple_bash_lc(cmd)
    script = _SHELL_PRELUDE + cmd + "\n"
    inner = f"bash -lc {shlex.quote(script)}"
    if work_dir:
        return f"cd -- {_shell_dir_expr(work_dir)} && {inner}"
    return inner


def handle_exec_cmd(payload: Dict[str, Any]) -> Dict[str, Any]:
    cmd = payload.get("command", "").strip()
    work_dir = payload.get("work_dir", "").strip()
    timeout = _parse_optional_timeout(payload.get("exec_timeout"), 60.0)

    if not cmd:
        raise ValueError("必须提供 command")

    full_cmd = _build_interactive_friendly_cmd(cmd, work_dir)

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        code, out_text, err_text = run_wsl_command(full_cmd, distro=distro, timeout=timeout)
        return {
            "ok": code == 0,
            "exit_code": code,
            "stdout": out_text,
            "stderr": err_text,
            "is_wsl": True,
            "work_dir": work_dir,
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
            "work_dir": work_dir,
        }
    finally:
        client.close()


def _list_remote_file_names(payload: Dict[str, Any], work_dir: str) -> Dict[str, int]:
    """Snapshot of regular file names + sizes in a remote directory (for detecting new outputs)."""
    names: Dict[str, int] = {}
    try:
        if is_wsl_mode(payload):
            distro = get_wsl_distro(payload)
            unc = to_wsl_unc_path(work_dir, distro=distro)
            if os.path.isdir(unc):
                with os.scandir(unc) as entries:
                    for e in entries:
                        try:
                            if e.is_file():
                                names[e.name] = e.stat().st_size
                        except Exception:
                            continue
            return names
        client = create_ssh_client(payload)
        try:
            sftp = client.open_sftp()
            try:
                for attr in sftp.listdir_attr(work_dir):
                    try:
                        st_mode = attr.st_mode or 0
                        if st_mode & 0o040000:
                            continue
                        names[attr.filename] = int(attr.st_size or 0)
                    except Exception:
                        continue
            finally:
                sftp.close()
        finally:
            client.close()
    except Exception:
        return names
    return names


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

    safe_dir = _shell_dir_expr(work_dir)
    safe_bin = shlex.quote(multiwfn_bin)
    safe_file = shlex.quote(remote_file)
    remote_cmd = (
        f"cd -- {safe_dir} && "
        f"export OMP_NUM_THREADS=$(nproc 2>/dev/null || echo 4); "
        f"exec {safe_bin} {safe_file}"
    )

    before_files = _list_remote_file_names(payload, work_dir)

    def _collect_created(after: Dict[str, int]) -> List[Dict[str, Any]]:
        created = []
        for name, size in sorted(after.items()):
            if name.startswith("."):
                continue
            if name not in before_files or after[name] != before_files.get(name):
                if name not in before_files:
                    created.append({
                        "name": name,
                        "path": posixpath.join(work_dir.rstrip("/") or ".", name),
                        "size": size,
                    })
        return created[:24]

    if is_wsl_mode(payload):
        distro = get_wsl_distro(payload)
        code, out_text, err_text = run_wsl_command(
            remote_cmd, distro=distro, timeout=timeout, input_data=cmd_stream
        )
        created = _collect_created(_list_remote_file_names(payload, work_dir))
        return {
            "ok": code == 0,
            "exit_code": code,
            "stdout": out_text,
            "stderr": err_text,
            "work_dir": work_dir,
            "created_files": created,
            "is_wsl": True,
        }

    client = create_ssh_client(payload)
    try:
        stdin, stdout, stderr = client.exec_command(remote_cmd, timeout=timeout)

        if cmd_stream:
            stdin.write(cmd_stream)
            stdin.flush()
            stdin.channel.shutdown_write()

        out_text = strip_ansi(_decode_bytes(stdout.read()))
        err_text = strip_ansi(_decode_bytes(stderr.read()))
        exit_code = stdout.channel.recv_exit_status()
        created = _collect_created(_list_remote_file_names(payload, work_dir))

        return {
            "ok": exit_code == 0,
            "exit_code": exit_code,
            "stdout": out_text,
            "stderr": err_text,
            "work_dir": work_dir,
            "created_files": created,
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
    detected_mwfn_paths: List[str] = []
    for line in sw_raw.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            key, val = k.strip(), v.strip()
            if key == "Multiwfn_detected" and val:
                if val not in detected_mwfn_paths:
                    detected_mwfn_paths.append(val)
                software["Multiwfn (已探测)"] = val
                continue
            software[key] = val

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
        "detected_multiwfn_paths": detected_mwfn_paths,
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

    in_ext = os.path.splitext(input_file)[1].lower()
    if software == "gaussian" and in_ext not in (".gjf", ".com", ".gau"):
        warnings.append(
            f"输入文件 {input_file} 不是 Gaussian 输入文件（.gjf/.com）；Gaussian 16 无法直接计算 {in_ext or '该格式'}。"
            "请在左侧打开 .gjf 输入文件，或点击「由当前分子结构生成 .gjf」生成输入文件后再提交。"
        )
    elif software == "orca" and in_ext != ".inp":
        warnings.append(f"ORCA 需要 .inp 输入文件，当前为 {input_file}。")
    elif software == "multiwfn":
        if in_ext not in (".fchk", ".fch", ".wfn", ".wfx", ".mwfn", ".molden", ".gbw", ".chg"):
            warnings.append(f"Multiwfn 需要波函数文件（.fchk/.fch/.wfn/.wfx/.mwfn/.molden/.gbw），当前为 {input_file}。")
    elif software == "gromacs" and in_ext not in (".tpr", ".edr", ""):
        warnings.append(f"GROMACS mdrun -deffnm 通常需要 .tpr 文件前缀，当前为 {input_file}，脚本将按前缀 {Path(input_file).stem} 运行。")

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
        "input_file": input_file,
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
        elif action in ("remote_cube_meta", "remote_cube_slice", "remote_cube_isosurface"):
            res = handle_remote_cube(data)
        elif action == "exec_cmd":
            res = handle_exec_cmd(data)
        elif action == "exec_multiwfn":
            res = handle_exec_multiwfn(data)
        elif action == "read_file":
            res = handle_read_file(data)
        elif action == "write_file":
            res = handle_write_file(data)
        elif action == "upload_file":
            res = handle_upload_file(data)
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
