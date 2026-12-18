#!/usr/bin/env python3
"""CLI entrypoint for WaveCraft v4.0."""

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

from wavecraft_gui import __version__


def _find_binary() -> Path | None:
    pkg_dir = Path(__file__).resolve().parent
    candidates = [
        pkg_dir / "assets" / "wavecraft-app.exe",
        pkg_dir / "assets" / "wavecraft-app",
        Path.cwd() / "target" / "release" / "wavecraft-app.exe",
        Path.cwd() / "target" / "release" / "wavecraft-app",
    ]
    for c in candidates:
        if c.exists() and c.is_file():
            return c
    return None


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="wavecraft",
        description="WaveCraft v4.0 - Quantum Chemistry Wavefunction Analysis Workbench for Multiwfn 3.8",
    )
    parser.add_argument("--port", type=int, default=18420, help="HTTP server port (default: 18420)")
    parser.add_argument("--no-open", action="store_true", help="Do not auto-open desktop window")
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="Run built-in Multiwfn compatibility contract self-test and exit",
    )
    parser.add_argument("--version", action="store_true", help="Print version and exit")
    args = parser.parse_args()

    if args.version:
        print(f"wavecraft-gui {__version__}")
        return 0

    binary = _find_binary()
    pkg_dir = Path(__file__).resolve().parent
    assets_dir = pkg_dir / "assets"

    if binary is None:
        if shutil.which("cargo") and (Path.cwd() / "Cargo.toml").exists():
            cmd = ["cargo", "run", "--release", "--bin", "wavecraft-app", "--"]
            if args.self_test:
                cmd.append("--self-test")
            else:
                cmd.extend(["--port", str(args.port)])
                if args.no_open:
                    cmd.append("--no-open")
            return subprocess.call(cmd)
        print(
            "Error: wavecraft-app binary not found. On Linux/macOS, clone https://github.com/yangdw2024/WaveCraft "
            "and build with `cargo build --release`.",
            file=sys.stderr,
        )
        return 1

    # wavecraft-app automatically resolves `exe.parent()/dist` for bundled frontend assets,
    # so we keep the user's working directory and never pollute `site-packages`.
    cmd = [str(binary)]
    if args.self_test:
        cmd.append("--self-test")
    else:
        cmd.extend(["--port", str(args.port)])
        if args.no_open:
            cmd.append("--no-open")

    try:
        return subprocess.call(cmd)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
