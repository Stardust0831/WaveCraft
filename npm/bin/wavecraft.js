#!/usr/bin/env node
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const pkg = require("../package.json");

function findPython() {
  const candidates = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
  for (const cmd of candidates) {
    const res = spawnSync(cmd, ["--version"], { stdio: "ignore" });
    if (res.status === 0) return cmd;
  }
  return null;
}

function main() {
  // 1. Check local Rust release binary if invoked inside WaveCraft repository workspace
  const binName = process.platform === "win32" ? "wavecraft-app.exe" : "wavecraft-app";
  const localExe = path.resolve(__dirname, "..", "..", "target", "release", binName);
  if (fs.existsSync(localExe)) {
    const r = spawnSync(localExe, process.argv.slice(2), { stdio: "inherit" });
    process.exit(r.status ?? 0);
  }

  // 2. Python wavecraft_gui launcher (version-pinned)
  const py = findPython();
  if (!py) {
    console.error("[WaveCraft] Error: Python 3.9+ not found in PATH. Please install Python or clone https://github.com/yangdw2024/WaveCraft.");
    process.exit(1);
  }

  const check = spawnSync(
    py,
    [
      "-c",
      `import sys, wavecraft_gui; sys.exit(0 if getattr(wavecraft_gui, "__version__", "") == "${pkg.version}" else 1)`,
    ],
    { stdio: "ignore" }
  );
  if (check.status !== 0) {
    const pinnedSpec = `wavecraft-gui==${pkg.version}`;
    // Detect PEP 668 externally-managed Python environments (Debian 12 / Ubuntu 24.04 / Homebrew macOS)
    const isVenv =
      spawnSync(py, ["-c", "import sys; sys.exit(0 if sys.prefix != sys.base_prefix else 1)"], {
        stdio: "ignore",
      }).status === 0;
    const isExternallyManaged =
      !isVenv &&
      spawnSync(
        py,
        [
          "-c",
          "import pathlib, sysconfig; p = pathlib.Path(sysconfig.get_path('stdlib')) / 'EXTERNALLY-MANAGED'; import sys; sys.exit(0 if p.exists() else 1)",
        ],
        { stdio: "ignore" }
      ).status === 0;

    if (isExternallyManaged) {
      // Prefer pipx if available so we never mutate the system Python environment
      const hasPipx = spawnSync("pipx", ["--version"], { stdio: "ignore" }).status === 0;
      if (hasPipx) {
        console.log(`[WaveCraft] Externally-managed Python detected (PEP 668). Running via pipx (${pinnedSpec})...`);
        const runPipx = spawnSync("pipx", ["run", pinnedSpec, ...process.argv.slice(2)], {
          stdio: "inherit",
        });
        process.exit(runPipx.status ?? 0);
      }
      console.error(
        `[WaveCraft] Your system Python is externally managed (PEP 668). Please install ${pinnedSpec} cleanly without modifying system packages:\n` +
          `  pipx install ${pinnedSpec}   # or:\n` +
          `  uv tool install ${pinnedSpec}\n` +
          `  # Or download a release archive from https://github.com/yangdw2024/WaveCraft/releases`
      );
      process.exit(1);
    }

    console.log(`[WaveCraft] Installing/syncing pinned ${pinnedSpec} from PyPI...`);
    const install = spawnSync(
      py,
      ["-m", "pip", "install", "--upgrade", "--disable-pip-version-check", pinnedSpec],
      { stdio: "inherit" }
    );
    if (install.status !== 0) {
      console.error(`[WaveCraft] Failed to install ${pinnedSpec} via pip.`);
      process.exit(install.status ?? 1);
    }
  }

  const run = spawnSync(py, ["-m", "wavecraft_gui.cli", ...process.argv.slice(2)], {
    stdio: "inherit",
  });
  process.exit(run.status ?? 0);
}

main();
