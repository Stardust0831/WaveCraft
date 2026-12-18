#!/usr/bin/env python3
"""Automated Red-Team Security, Privacy & Hygiene Gatekeeper for WaveCraft."""

import importlib.util
import os
import re
import subprocess
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def load_linux_bridge():
    spec = importlib.util.spec_from_file_location(
        "linux_bridge", REPO_ROOT / "scripts" / "linux_bridge.py"
    )
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


class TestSecurityAndPrivacyRedlines(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        out = subprocess.check_output(
            ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
            cwd=str(REPO_ROOT),
            text=True,
            encoding="utf-8",
        )
        cls.tracked_files = [f.strip() for f in out.splitlines() if f.strip()]

    def test_zero_hardcoded_secrets_or_private_keys_in_tracked_files(self):
        secret_re = re.compile(
            r"(sk-[A-Za-z0-9_\-]{12,}"
            r"|ghp_[A-Za-z0-9]{20,}"
            r"|gho_[A-Za-z0-9]{20,}"
            r"|github_pat_[A-Za-z0-9_]{20,}"
            r"|AIza[0-9A-Za-z\-_]{30,}"
            r"|AKIA[0-9A-Z]{16}"
            r"|xox[baprs]-[A-Za-z0-9\-]{10,}"
            r"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"
            r"|ssh-rsa\s+AAAA"
            r"|ssh-ed25519\s+AAAA)"
        )
        violations = []
        for rel in self.tracked_files:
            if rel in ("Cargo.lock", "frontend/pnpm-lock.yaml", "tests/scientific_validation/test_security_redlines.py"):
                continue
            p = REPO_ROOT / rel
            if not p.is_file():
                continue
            text = p.read_bytes().decode("utf-8", errors="replace")
            for lineno, line in enumerate(text.splitlines(), 1):
                m = secret_re.search(line)
                if m:
                    violations.append(f"{rel}:{lineno}: {m.group(0)[:16]}...")
        self.assertEqual(violations, [], f"Hardcoded secret/key detected: {violations}")

    def test_zero_local_paths_private_ips_or_collaborator_codenames(self):
        win_drive_re = re.compile(r"\b[CDEcde]:\\[^\s\"'`<>|]+")
        unix_user_re = re.compile(r"/(?:home/administrator|Users/[A-Za-z0-9_.-]+)")
        private_ip_re = re.compile(
            r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
            r"|192\.168\.\d{1,3}\.\d{1,3}"
            r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b"
        )
        codename_re = re.compile(r"(?i)\bzmy(?:_2|01|02|03|_batch)?\b|zmy-batch|ZmyBatch")

        violations = []
        for rel in self.tracked_files:
            if rel in ("Cargo.lock", "frontend/pnpm-lock.yaml", "tests/scientific_validation/test_security_redlines.py"):
                continue
            p = REPO_ROOT / rel
            if not p.is_file():
                continue
            raw = p.read_bytes()
            if rel.endswith(".png"):
                # Verify PNG has zero tEXt/iTXt/zTXt/eXIf metadata chunks
                for chunk in (b"tEXt", b"iTXt", b"zTXt", b"eXIf"):
                    if chunk in raw:
                        violations.append(f"{rel}: contains metadata chunk {chunk!r}")
                continue
            text = raw.decode("utf-8", errors="replace")
            for lineno, line in enumerate(text.splitlines(), 1):
                for label, rx in (
                    ("WIN_PATH", win_drive_re),
                    ("UNIX_USER", unix_user_re),
                    ("PRIVATE_IP", private_ip_re),
                    ("CODENAME", codename_re),
                ):
                    m = rx.search(line)
                    if m:
                        violations.append(f"[{label}] {rel}:{lineno}: {m.group(0)}")
        self.assertEqual(violations, [], f"Privacy/path redline violation: {violations}")

    def test_fail_closed_security_invariants_and_gitignore(self):
        main_rs = (REPO_ROOT / "crates" / "wavecraft-app" / "src" / "main.rs").read_text(encoding="utf-8")
        self.assertNotIn("allow_origin(Any)", main_rs)
        self.assertIn("api_security_middleware", main_rs)
        self.assertIn("build_safe_llm_client", main_rs)

        bridge_py = (REPO_ROOT / "scripts" / "linux_bridge.py").read_text(encoding="utf-8")
        self.assertNotIn("AutoAddPolicy", bridge_py)
        self.assertIn("shlex.quote", bridge_py)

        gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
        for required_entry in (".env", "*secret*", "*token*", "*.key", "*.pem", "remote_servers.json", "config/"):
            self.assertIn(required_entry, gitignore)

    def test_linux_bridge_distro_and_fetch_filename_sanitization(self):
        bridge = load_linux_bridge()
        self.assertEqual(bridge.get_wsl_distro({"distro": "Ubuntu-24.04"}), "Ubuntu-24.04")
        with self.assertRaises(ValueError):
            bridge.get_wsl_distro({"distro": "-oProxyCommand=evil"})
        with self.assertRaises(ValueError):
            bridge.get_wsl_distro({"distro": "Ubuntu;id"})
        with self.assertRaises(ValueError):
            bridge.handle_fetch_file({"remote_path": "/tmp/..", "local_dir": "."})

    def test_linux_bridge_optional_exec_timeout_supports_unlimited(self):
        bridge = load_linux_bridge()
        self.assertIsNone(bridge._parse_optional_timeout(0, 60.0))
        self.assertIsNone(bridge._parse_optional_timeout("0", 0.0))
        self.assertIsNone(bridge._parse_optional_timeout("", 0.0))
        self.assertIsNone(bridge._parse_optional_timeout(None, 0.0))
        self.assertEqual(bridge._parse_optional_timeout(120, 60.0), 120.0)
        self.assertEqual(bridge._parse_optional_timeout(None, 60.0), 60.0)
        self.assertEqual(bridge._parse_optional_timeout("invalid", 60.0), 60.0)


if __name__ == "__main__":
    unittest.main()
