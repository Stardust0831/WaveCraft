# Changelog

All notable changes to **WaveCraft** are documented in this file.

## [v4.0.14] - 2026-12-15

- **Automatic Surface ESP Range Detection**: `POST /api/realspace/esp-mapped` now automatically detects the exact minimum and maximum ESP values across the $\rho = 0.001\text{ a.u.}$ molecular surface (`auto_range: true` by default), so charged ions (cations/anions) render with full blue–white–red contrast instead of saturating to solid red or solid blue.
- **Accessible Dual-Unit ESP Colorbar Controls**: Moved the interactive ESP Min/Max range editor directly beneath the 3D viewport with `kcal/mol` ↔ `a.u.` unit switching, zero-safe numeric parsing, one-click `自动识别表面极值`, and `OPV 标准` / `对称 (±0.040)` presets.

## [v4.0.13] - 2026-12-14

- **Responsive Split-Pane & Narrow-Viewport Layout Fix**: Replaced inline `width`/`flex` styles in `ResizableSplitPane` with responsive CSS custom properties (`lg:w-[var(--split-left)]` / `lg:w-[var(--split-right)]`) so panes expand to 100% width with vertical spacing when stacked on `< 1024px` half-screen viewports instead of staying squeezed to 46%.
- **File Hub Input & KPI Card Overflow Fix**: Added `min-w-0` to flex path inputs and `shrink-0 whitespace-nowrap` to action buttons (`载入/解析`, thread count, `保存`) so controls never overflow card boundaries, and switched the 4 KPI summary cards to `grid-cols-2 xl:grid-cols-4` with `overflow-hidden` and `truncate` to eliminate text overlap.

## [v4.0.12] - 2026-12-14

- **Linux SSH Bridge Bundling & Resolution (P1-1)**: Resolved `scripts/linux_bridge.py` relative to `wavecraft-app` executable (`exe.parent()/scripts/linux_bridge.py`), `WAVECRAFT_LINUX_BRIDGE`, and workspace paths instead of user CWD, and bundled `scripts/linux_bridge.py` into the PyPI wheel so Remote Linux HPC SSH works from any working directory.
- **Zero Hardcoded AI Proxy Default (P1-2)**: Removed developer-local `http://127.0.0.1:8045/v1` fallback from both Rust backend and React `AiAgentWorkspace`; unconfigured requests to `/api/agent/models` and `/api/agent/chat` now fail closed with HTTP `400` and clear OpenAI/Ollama configuration guidance.
- **CLI & Inspection Hardening (P2-1 / P2-2 / P2-3)**:
  - Added `-h`/`--help` and `-V`/`--version` support to `wavecraft-app` binary (exits `0` without launching HTTP server or browser).
  - `/api/inspect` now rejects 0-byte and corrupt/non-wavefunction files with HTTP `400` and never records invalid files in `recent_files`.
  - Tightened `is_allowed_local_host` to enforce exact listening port matching (blocking mismatched local `Host` headers such as `127.0.0.1:9999`).
- **Platform-Tagged Windows Wheel & UI Polish (P2-4 / P3)**:
  - Published platform-tagged `py3-none-win_amd64.whl` alongside pure-Python `sdist` so Linux/macOS users no longer download Windows `.exe` binaries.
  - Added SVG `/favicon.ico` route and `frontend/public/favicon.svg` (zero 404 network errors) and widened TopBar filename pill to prevent truncation of common wavefunction filenames.

## [v4.0.11] - 2026-12-14

- **QTAIM CPprop Parser Fix**: Switched `parse_critical_points` to line-by-line state parsing for Multiwfn 3.8 `*_CPprop.txt` headers so `ρ(r)`, `∇²ρ(r)`, and `ELF` populate for all critical points (NCP/BCP/RCP/CCP).
- **Aromaticity Workflow Fix**: Added ring atom / BCP index input, HTTP 400 validation, and verified Multiwfn 3.8 command sequences & parsers for HOMA (`25-6-0`), Bird (`25-6-2`), PDI (`15-5`), FLU (`15-6`), MCI (`25-1`), and Shannon (`2-20`).
- **Scientific UI & State Fixes**: Removed erroneous `±` sign from unsigned real-space functions (`ρ(r)` / ESP-mapped surface), reset stale analysis state when switching wavefunctions, and updated the NCI/RDG preview screenshot.
- **Packaging & Launcher Hardening**: Resolved writable user data directories (`%LOCALAPPDATA%\WaveCraft` / `~/.wavecraft`) for `pip` installs so `site-packages` is never written to, synced `npx @yangdw2024/wavecraft` version checks, and rebuilt Windows PyPI wheel with latest Rust + WebGL assets.

## [v4.0.10]

- Initial / latest documented release of **WaveCraft**: WaveCraft v4.0: High-performance Rust + React 19 / Three.js WebGL quantum chemistry wavefunction analysis workbench for Multiwfn 3.8
- Deployed interactive project portal at https://yangdw2024.github.io/WaveCraft/
- Standardized CI verification, redlines audit compliance, and OSS governance files.
