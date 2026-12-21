#!/usr/bin/env node
"use strict";

const { spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const os = require("os");
const path = require("path");
const pkg = require("../package.json");

const REPO = "yangdw2024/WaveCraft";

function platformAssetInfo() {
  const key = `${process.platform}-${process.arch}`;
  if (key === "win32-x64") {
    return { label: "windows-x86_64", ext: ".zip", bin: "wavecraft-app.exe" };
  }
  if (key === "linux-x64") {
    return { label: "linux-x86_64", ext: ".tar.gz", bin: "wavecraft-app" };
  }
  if (key === "darwin-arm64") {
    return { label: "macos-arm64", ext: ".tar.gz", bin: "wavecraft-app" };
  }
  return null;
}

function getCacheRoot() {
  if (process.env.WAVECRAFT_CACHE_DIR) return process.env.WAVECRAFT_CACHE_DIR;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "WaveCraft", "bin");
  }
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "wavecraft", "bin");
}

function httpsGetBuffer(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": `wavecraft-npm/${pkg.version}` }, timeout: 25000 },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error("Too many redirects"));
          const next = new URL(res.headers.location, url).toString();
          if (!next.startsWith("https://")) return reject(new Error("Refusing non-HTTPS redirect"));
          return resolve(httpsGetBuffer(next, redirectsLeft - 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on("timeout", () => req.destroy(new Error(`Timeout downloading ${url}`)));
    req.on("error", reject);
  });
}

function parseSha256Sums(text, targetFile) {
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m && path.basename(m[2].trim()) === targetFile) {
      return m[1].toLowerCase();
    }
  }
  return null;
}

async function ensureNativeBinary() {
  const info = platformAssetInfo();
  if (!info) return null;

  const folderName = `wavecraft-v${pkg.version}-${info.label}`;
  const assetName = `${folderName}${info.ext}`;
  const cacheDir = path.join(getCacheRoot(), pkg.version, info.label);
  const exePath = path.join(cacheDir, folderName, info.bin);
  if (fs.existsSync(exePath)) return exePath;

  const baseUrl = `https://github.com/${REPO}/releases/download/v${pkg.version}`;
  console.log(`[WaveCraft] Fetching native binary ${assetName}...`);

  const sumsBuf = await httpsGetBuffer(`${baseUrl}/SHA256SUMS.txt`);
  const expectedSha = parseSha256Sums(sumsBuf.toString("utf8"), assetName);
  if (!expectedSha) {
    throw new Error(`SHA256SUMS.txt does not contain checksum for ${assetName}`);
  }

  const archiveBuf = await httpsGetBuffer(`${baseUrl}/${assetName}`);
  const actualSha = crypto.createHash("sha256").update(archiveBuf).digest("hex");
  if (actualSha !== expectedSha) {
    throw new Error(`SHA-256 mismatch for ${assetName} (expected ${expectedSha}, got ${actualSha})`);
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpArchive = path.join(cacheDir, assetName);
  fs.writeFileSync(tmpArchive, archiveBuf);
  try {
    let extractRes;
    if (info.ext === ".zip") {
      extractRes = spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${tmpArchive.replace(/'/g, "''")}' -DestinationPath '${cacheDir.replace(/'/g, "''")}' -Force`,
        ],
        { stdio: "inherit" }
      );
    } else {
      extractRes = spawnSync("tar", ["-xzf", tmpArchive, "-C", cacheDir], { stdio: "inherit" });
    }
    if (extractRes.status !== 0 || !fs.existsSync(exePath)) {
      throw new Error(`Failed to extract ${assetName}`);
    }
    if (process.platform !== "win32") {
      fs.chmodSync(exePath, 0o755);
    }
  } finally {
    try {
      fs.unlinkSync(tmpArchive);
    } catch {}
  }

  console.log(`[WaveCraft] Verified SHA-256 and cached native binary at ${exePath}`);
  return exePath;
}

function findPython() {
  const candidates = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
  for (const cmd of candidates) {
    const res = spawnSync(cmd, ["--version"], { stdio: "ignore" });
    if (res.status === 0) return cmd;
  }
  return null;
}

function runPythonFallback() {
  const py = findPython();
  if (!py) {
    console.error(
      `[WaveCraft] Error: Could not download native binary and Python 3.9+ was not found in PATH.\n` +
        `Please download a release archive from https://github.com/${REPO}/releases`
    );
    process.exit(1);
  }

  const pinnedSpec = `wavecraft-gui==${pkg.version}`;
  const check = spawnSync(
    py,
    [
      "-c",
      `import sys, wavecraft_gui; sys.exit(0 if getattr(wavecraft_gui, "__version__", "") == "${pkg.version}" else 1)`,
    ],
    { stdio: "ignore" }
  );
  if (check.status !== 0) {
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
          `  # Or download a release archive from https://github.com/${REPO}/releases`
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

async function main() {
  // 1. Check local Rust release binary if invoked inside WaveCraft repository workspace
  const binName = process.platform === "win32" ? "wavecraft-app.exe" : "wavecraft-app";
  const localExe = path.resolve(__dirname, "..", "..", "target", "release", binName);
  if (fs.existsSync(localExe)) {
    const r = spawnSync(localExe, process.argv.slice(2), { stdio: "inherit" });
    process.exit(r.status ?? 0);
  }

  // 2. Prefer SHA-256-verified prebuilt native binary from GitHub Releases (no Python / PEP 668 dependency)
  if (process.env.WAVECRAFT_USE_PYTHON !== "1") {
    try {
      const nativeExe = await ensureNativeBinary();
      if (nativeExe) {
        const r = spawnSync(nativeExe, process.argv.slice(2), { stdio: "inherit" });
        process.exit(r.status ?? 0);
      }
    } catch (err) {
      console.warn(
        `[WaveCraft] Native binary unavailable (${err instanceof Error ? err.message : String(err)}); falling back to Python launcher...`
      );
    }
  }

  // 3. Fallback: version-pinned Python wavecraft_gui launcher
  runPythonFallback();
}

main();
