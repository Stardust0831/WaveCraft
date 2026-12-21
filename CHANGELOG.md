# Changelog

All notable changes to **WaveCraft** are documented in this file.

## [v4.0.36] - 2026-12-21

- **Community PR #1 Merged (`@Stardust0831`)**:
  - Preserved sRGB midtones in `deviationToBwrHex()` and `chargeToHexColor()` (`THREE.SRGBColorSpace`), eliminating washed-out atom coloring under Three.js r152+ `ColorManagement`.
  - Fixed BGR colorbar midpoint/sign labeling for asymmetric (`[-0.04, 0.02]`) and negative-only ranges via `buildBgrColorbarTicks()` and `formatSigned()`.
  - Aligned default ESP 2D slice colormap polarity from `'rdbu'` to `'bwr'`.
  - Added unit tests in `Molecule3DCanvas.test.ts` and `publicationExport.test.ts`.
- **Multi-Molecule Publication Figures & UX Fixes**:
  - Added **Multi-Molecule HOMO/LUMO Comparison Diagram** (`MultiMolEnergyDiagram.tsx`) supporting hollow bars, filled bars, and level lines with adaptive column spacing, per-molecule colors, file deduplication, optional orbital thumbnail uploads (`60–280 px` slider, default `148 px`), reference level dashed lines, draggable/resizable `FloatingPlotCard`, and 4× PNG / SVG / Word / LaTeX export.
  - Added **Multi-Molecule Spectrum Overlay Comparison** (`MultiMolSpectrumCompare.tsx`) supporting normalized (`0–1`) UV-Vis / IR / Raman / ECD / VCD overlays with per-curve visibility, colors, labels, `FloatingPlotCard` controls, and 4× PNG / SVG export.
  - Fixed `自动二分` to use **BFS covalent-bond connected-component detection** (`自动分片`, e.g., `C2H4_HF.wfn` → `1-6; 7-8`), added one-click dipole label toggle (`隐藏角标 / 显示角标`), and added **per-fragment dipole styling** (visibility, color, label, length, shaft, head).
  - Fixed `FloatingPlotCard` inner responsiveness (`grid-cols-[repeat(auto-fit,minmax(190px,1fr))]` + bottom clearance) and added a native `浏览` button for Multiwfn executable selection.
  - Fixed `orbital_cube_handler` / `realspace_handler` silently masking `CubeData::from_file` / memory-budget errors behind `"Multiwfn 未生成轨道 Cube 文件"`.
- **Security, Hygiene & Cross-Platform Hardening**:
  - Scoped Vite dev-server port `5173` Host/Origin/CORS allowance to `#[cfg(debug_assertions)]` only.
  - Eliminated `partial_cmp().unwrap()` potential panic in DOS window min/max calculation (`f64::total_cmp`).
  - Added PEP 668 externally-managed Python detection to `npm/bin/wavecraft.js` (auto-routes to `pipx` when present or prints clean `pipx`/`uv` instructions instead of mutating system Python).
  - Removed unused `assets_dir` variable in `wavecraft_gui/cli.py`.
  - Aligned `README.md`, `README_ZH.md`, and `docs/VALIDATION.md` to accurately mark `pbc.rs` as `Experimental` and added unit tests for spin-polarized `DOSCAR`, invalid inputs, and singular periodic cells.

## [v4.0.35] - 2026-12-20

- **GaussView-Style Synchronized 3D Vibrational Mode Animation (`parser.rs`, `lib.rs`, `main.rs`, `Molecule3DCanvas.tsx`, `DosSpectrumWeakWorkspaces.tsx`)**:
  - Added zero-dependency `parse_normal_modes()` supporting both **Gaussian `.log/.out`** (`Frequencies --` / `Atom AN X Y Z` 1–3 column blocks) and **ORCA 4/5/6/7 `.out`** (`VIBRATIONAL FREQUENCIES` + `NORMAL MODES` matrix, automatically skipping translational/rotational zero modes), bounded to `≤ 2000` atoms and `≤ 3N` modes with finite-float checks.
  - Extended `POST /api/spectrum` to return `normal_modes` alongside `curve` and `thermochemistry` (verified live on ORCA 7.0.0 `CH4.out` 9/9 modes and Gaussian `NH3BF3_freq.out` 18/18 modes).
  - Upgraded `Molecule3DCanvas` with zero-allocation 60 fps sinusoidal oscillation of atom spheres and bond cylinders (single/double/triple/aromatic) plus decoupled equilibrium displacement vector arrows (cyan for real modes, amber for imaginary modes) while preserving camera orientation across mode switches.
  - Upgraded `SpectrumWorkspace` so clicking any row in the right-hand peak table (or using `↑`/`↓`/`Space`) immediately highlights the mode, switches the synchronized 3D viewer, and plays/pauses the vibration with amplitude, speed, and vector-arrow controls.
- **Large-System Memory Budget, Binary Cube Streaming & Singular PBC Guard (`cube.rs`, `pbc.rs`, `main.rs`, `docs/THIRD_PARTY_ATTRIBUTION.md`)**:
  - Added cross-platform system RAM headroom probing (`GlobalMemoryStatusEx` on Windows, `/proc/meminfo` on Linux) reserving `max(2 GiB, 20% available RAM)` before allocating volumetric grids (`GET /api/system/memory` + enforced inside `CubeData::parse`).
  - Added bounded binary `float32`-LE chunked streaming endpoint `GET /api/cube/{cube_id}/stream?offset=&limit=` (capped at 4 MiB / 1M voxels per chunk) with `x-cube-dims`, `x-cube-total-voxels`, `x-cube-next-offset`, and `x-cube-eof` headers.
  - Added `lattice_determinant()` and `SINGULAR_CELL_EPS` guard in `build_supercell()` rejecting degenerate/coplanar periodic unit cells with HTTP 400.
  - Added `docs/THIRD_PARTY_ATTRIBUTION.md` crediting architectural ideas inspired by `Stardust0831/Multiwfn` (`https://github.com/Stardust0831/Multiwfn`).

## [v4.0.34] - 2026-12-20

- **Multiwfn `2026.12.11` Atomic Charges (`HLY`, `MMFF94`, `AM1-BCC`, `ABCG2`) (`commands.rs`, `menu_catalog.rs`, `parser.rs`, `ChargeBondOrbitalsWorkspaces.tsx`, `Sidebar.tsx`)**:
  - Added exact, live-probed Menu 7 command sequences for `7 -> 27 HLY` (`["7","27","1","y","0","0","q"]`), `7 -> 28 MMFF94` (`["7","28","0","y","-1","0","q"]`), `7 -> 29 AM1-BCC` (`["7","29","0","y","-1","0","q"]`), and `7 -> 30 ABCG2` (`["7","30","0","y","-1","0","q"]`), expanding WaveCraft's atomic charge suite from 16 to **20 methods**.
  - Added fallback stdout table parsing for `AM1-BCC` / `ABCG2` multi-column tables and `HLY` `Center/Charge` tables alongside `.chg` parsing.
  - Verified zero index conflict with legacy Multiwfn `3.8 (2026-Jan-7)` (whose Menu 7 ends at `20 MBIS`).
- **Fail-Closed Version Guard Preventing Silent Charge Corruption (`engine.rs`, `main.rs`)**:
  - Added `MultiwfnVersionInfo::supports_2026_12_charges()` and enforced it in `/api/charges` and `/api/charges/compare`: running `HLY`, `MMFF94`, `AM1-BCC`, or `ABCG2` on legacy Multiwfn `3.8 (2026-Jan-7)` now fails closed with an explicit HTTP 400 version message instead of silently falling through to `7 -> 1` (Hirshfeld).
- **Cross-Platform Validation Note**:
  - Verified `HLY` and `MMFF94` parity (`max|Δq| = 0.00e+00`) between Windows `2026.12.11` and WSL2 `Linux_noGUI 2026.12.11` on `CH3Cl.fchk`.
  - Documented an upstream `Multiwfn_noGUI 2026.12.11` (Linux) behavior where single-point AM1 NDDO SCF for `CH3Cl.fchk` converges to `+268.88 eV` (vs `-543.40 eV` on Windows `2026.12.11`) while BCC bond shifts remain identical.

## [v4.0.33] - 2026-12-20

- **ORCA Spectra, Thermochemistry & UTF-16LE Log Support (`parser.rs`, `lib.rs`, `main.rs`, `DosSpectrumWeakWorkspaces.tsx`)**:
  - Added dedicated ORCA `IR SPECTRUM` (ORCA 4.0/4.1 legacy `T**2`, 4.2 `Int`, and 5/6/7 `eps + Int` layouts), `RAMAN SPECTRUM`, `ABSORPTION SPECTRUM` (UV-Vis), and `CD SPECTRUM` (ECD) parsers, plus ORCA `THERMOCHEMISTRY` (ZPE, thermal energy, enthalpy, Gibbs correction) and `VIBRATIONAL FREQUENCIES` parsing.
  - Guarded generic 2/4-column fallback table scraping against raw ORCA logs so SCF iterations and `ORBITAL ENERGIES` are never misread as spectral peaks.
  - Added UTF-16LE/BE BOM, UTF-8 BOM, and GBK decoding (`decode_text_bytes`) for Windows PowerShell-redirected ORCA `.out`/`.log` outputs across both `/api/inspect` and `/api/spectrum`.
- **Resizable Plot Floating Card & Literature-Standard Spectrum Axes (`FloatingPlotCard.tsx`, `spectrumPlotSettings.ts`)**:
  - Added right-edge, bottom-edge, and bottom-right corner drag resizing with viewport clamping and `localStorage` persistence (double-click corner to reset size).
  - Updated default axis directions to match literature conventions: **IR defaults to inverted X and Y** (high→low cm⁻¹ + downward transmittance-style peaks); VCD/NMR default to inverted X; Raman/UV-Vis/ECD default to standard positive axes.
- **Multiwfn `2026.12.11` Banner Support & ESP Baseline Upgrade (`engine.rs`, `docs/VALIDATION.md`)**:
  - Updated `parse_multiwfn_banner()` to cleanly parse the new `Version 2026.12.11 (release date is the same as version name)` banner format.
  - Verified Menu 12 Libreta ESP parity side-by-side against `2026-Jan-7` (`ΔArea = 0.00000 Å²`, `ΔVol = 0.00000 Å³`, `ΔVs ≤ 0.00025 kcal/mol`, `3.40×` faster on 25-atom `2-pyridoxine_2-aminopyridine.wfn`).

## [v4.0.32] - 2026-12-19

- **IGMH 3D Color Accuracy, Severed-Bond Guard & Palette Persistence (`Molecule3DCanvas.tsx`, `DosSpectrumWeakWorkspaces.tsx`)**:
  - Converted backend sRGB `[0..1]` mapped-isosurface vertex colors to linear RGB inside `buildMeshGeometry` so Three.js r152+ `ColorManagement` renders vivid, accurate blue-green-red transitions matching the 2D scatter plot (`VMD默认 -0.05~+0.05` vs `经典 -0.04~+0.02`).
  - Added real-time `severedBonds` detection for IGM/IGMH/mIGM: when a user fragment split cuts across covalent bonds, WaveCraft displays an amber warning banner listing the severed bonds and offers a one-click fix button (`自动按连通分子修正`).
  - Preserved custom BGR color scale selections when recomputing weak interactions and surfaced cache-miss errors explicitly instead of failing silently.
- **Zero-OpenSSL Cross-Platform Linux Builds (`crates/wavecraft-app/Cargo.toml`, `Cargo.lock`)**:
  - Switched `reqwest` from `native-tls` (OpenSSL on Linux) to pure-Rust `rustls-tls` (`default-features = false, features = ["json", "rustls-tls", "charset", "http2"]`), eliminating the `libssl-dev` / `pkg-config` system build requirement on Linux/WSL2. Verified natively on WSL2 Ubuntu (`Linux 6.18.40.1 x86_64`, `rustc 1.100.1`): 51/51 workspace tests + release build + `--version/--help` smoke pass.
- **Periodic Boundary Condition (PBC) Phase 1 (`parser.rs`, `engine.rs`, `lib.rs`, `quantum.ts`, `Molecule3DCanvas.tsx`, `FileHubWorkspace.tsx`, `StructureOrbitalWorkspace.tsx`)**:
  - Added native `.cif`, VASP `POSCAR`/`CONTCAR`/`.vasp`, and PDB `CRYST1` unit-cell parsing (`UnitCell` parameters, lattice vectors, and space group) with honest PBC capability disclosures.
  - Rendered a 3D parallelepiped wireframe unit-cell box (`a`=red, `b`=green, `c`=blue, remaining edges cyan) in `Molecule3DCanvas` and displayed lattice dimensions in `FileHubWorkspace`.

## [v4.0.31] - 2026-12-19

- **Fragment Dipole Moments & Customizable 3D Dipole Arrows (`commands.rs`, `parser.rs`, `main.rs`, `Molecule3DCanvas.tsx`, `AdvancedAndMenuWorkspaces.tsx`)**:
  - Added `POST /api/multipole/fragments` powered by Multiwfn `Menu 15 -> -5 -> 2 -> 1` (fuzzy atomic space integration) supporting up to 8 fragments, Becke / built-in Hirshfeld (`-1 -> 3`) partitions, explicit reference origin (`centroid` via `-10 -> x,y,z -> 1` Bohr vs molecular origin `(0,0,0)`), net charge, `<r²>`, pairwise dipole angles, and structured CSV/JSON artifact persistence.
  - Added `require_wavefunction_file` guard to `/api/multipole` and fail-closed atom range validation.
  - Added draggable `FloatingPlotCard` controls for 3D dipole arrow styling (color, length scale, shaft/cone radius, head ratio, origin mode, Debye badges, X/Y/Z component arrows, and fragment dipole arrows).
- **VMD/Publication-Grade Planarity (MPP/SDP) Visualization & Script Export**:
  - Parsed fitted least-squares plane equation `[A, B, C, D]` from Multiwfn `Menu 26 -> 3` output (`PlanarityResult.plane_equation`) and rendered an optional translucent fitted plane in `Molecule3DCanvas`.
  - Added BWR deviation colorbar legend, manual/auto symmetric range, optional `|d_s| > limit` dark overflow mode, VMD-style dark outline halo, draggable `FloatingPlotCard` controls, and one-click relative-path `.vmd` script export.
- **Native Folder Picker, Archive Result Reuse & Rollback Clarity (`main.rs`, `ExportHubWorkspace.tsx`, `AdvancedAndMenuWorkspaces.tsx`)**:
  - Added `POST /api/dialog/folder` (Win32 `SHBrowseForFolderW` + macOS/Linux fallbacks, protected by `DIALOG_OPEN_LOCK` and session token) and wired `浏览目录` buttons into both Export Hub and the Batch Queue directory scanner.
  - Added `POST /api/archive/scan-existing` and one-click `载入复用（免重算）` to reload existing analysis JSON/CSV artifacts directly into the UI without rerunning Multiwfn.
  - Clarified rollback vs reuse semantics in Export Hub and added a toggle to hide rolled-back archive records.
- **Full Resizability, Prominent Full-Menu Nav & Spectrum Plot Polish**:
  - Converted all `AdvancedToolsWorkspace` cards (Fuzzy, CDFT/Dipole, MPP/SDP, ESP surface, Batch Queue) to `ResizableSplitPane` + `ResizablePanel`.
  - Raised `ResizablePanel` default `maxHeight` from `1100` to `4000` (with double-click to reset height) and highlighted `全功能菜单` (`CLI`) in the left sidebar.
  - Included clean spectrum defaults (grid off by default, single-source grid toggle fix, `reverseY` axis reversal, wider `FloatingPlotCard`, and curated 5-group example selector in `TopBar`).

## [v4.0.30] - 2026-12-19

- **P0/P1 Scientific Fail-Closed Guards (`main.rs`, `engine.rs`, `RealSpaceWorkspace.tsx`)**:
  - Added `require_wavefunction_file` across all 10 wavefunction-only endpoints (`/realspace/esp-mapped`, `/realspace`, `/esp-surface`, `/charges`, `/charges/compare`, `/bonds`, `/orbital-comp`, `/aim`, `/fuzzy`, `/cdft`), returning `HTTP 400` with `formchk` / `orca_2mkl` instructions for `.log/.out/.xyz/.pdb` inputs instead of silent zero or pure-nuclear ESP results.
  - Fixed `weak_interaction_handler` so Gaussian `.log` orbital eigenvalues (`quick_orbitals`) are never mistaken for full wavefunction coefficients.
  - Added `Intel MKL ERROR:` detection in `engine.rs` and all-zero ESP surface range rejection in `esp_mapped_surface_handler`.
  - Disabled `RealSpaceWorkspace` compute/ESP buttons when `!has_wavefunction` and clarified the 2D slice title during shell-optimized ESP mode (`电子密度 ρ(r) (壳层优化)`).
- **Layout, UX & Resizability Polish**:
  - Restored `FileHubWorkspace` balanced above-the-fold two-column layout: compact single-line format capability strip under KPIs + collapsible full-width `ResizablePanel` matrix (`默认收起`).
  - Added read-only current file path bar with one-click copy (`复制路径`) in `FileHubWorkspace`.
  - Made `CapabilityNotice` collapsible (single slim bar by default).
  - Added draggable, non-blocking `FloatingPlotCard` for `SpectrumPlotControls`, triggered via the `绘图参数` button or right-clicking the spectrum chart.
  - Added clear IGMH fragment syntax help (`空=对半自动 / 1-94 / 1-14; 15-25 / c`) in `AiAgentWorkspace`.
  - Added Chinese quota/rate-limit diagnosis for CLI bridges (`hit your usage limit` / `quota exceeded`).
  - Upgraded `LinuxServerWorkspace` terminal input to an auto-growing scrollable `<textarea>` (`Enter` runs, `Shift+Enter` newline).
  - Converted `AllMenusWorkspace` to freely resizable `ResizableSplitPane` + `ResizablePanel`.
  - Added dedicated `ExportToolbar` with clean human-readable headers directly on the AIM Critical Points table in `AdvancedToolsWorkspace`.

## [v4.0.29] - 2026-12-19

- **Complete WaveCraft Chinese Manual, Format Capability Matrix & Fixed Official Links (`frontend/src/data/wavecraftManual.ts`, `ManualDrawer.tsx`, `docs/manual.html`, `docs/index.html`, `main.rs`)**:
  - Rewrote the in-app manual drawer with three tabs (**WaveCraft 中文手册 / 格式能力矩阵 / Multiwfn 官方章节**), unified search across all tabs, copyable command snippets, drag-resizable width with `localStorage` persistence, and direct links to the WaveCraft online manual.
  - Added a standalone Chinese manual page `docs/manual.html` (12 chapters + FAQ + search + capability matrix + TOC) and linked it from the project homepage nav/CTA; updated homepage version metadata to `v4.0.29`.
  - Replaced all broken `https://` Sobereva manual URLs with verified `http://` links (`manual/`, `misc/Multiwfn_manual_2026.12.11.pdf`, `download.html`, `overview.html`) and added `download`, `overview`, and `wavecraft_manual_online` fields to `/manual/info`; local manual PDF discovery now also scans `manual/doc/docs` subdirectories.
- **Multiwfn Auto-Detection & First-Run Onboarding (`config.rs`, `main.rs`, `FileHubWorkspace.tsx`)**:
  - Added `POST /multiwfn/autodetect` with nested `Multiwfn*/bin*` scanning plus environment variables, PATH, program directory, user folders (Downloads/Desktop/Documents/software/apps), `Program Files`, and C–H drive roots — returns source, searched roots, env vars checked/set, hints, and applies+saves the detected path by default.
  - File Center now shows a first-run onboarding panel (download steps, copyable PowerShell/Unix env var snippet, manuals, download link) and a 「自动扫描并连接 / 重新扫描并连接」 button with detailed success/failure feedback and current version/release date.
- **Format Capability Matrix, Gaussian Log Orbital Energies & Proactive Workspace Hints (`parser.rs`, `engine.rs`, `formatCapabilities.ts`, `CapabilityNotice.tsx`)**:
  - Added `FormatCapabilities` + marker scanning (geometry/energy/vibrational/excited/thermochemistry/orbital markers) to `/inspect` output, with honest Chinese notes, limitations and remediation commands per format (`.fchk/.wfn/.molden`, `.chk`→formchk, ORCA `.gbw/.json`→orca_2mkl, `.log/.out`, `.xyz/.gjf`, cube).
  - Gaussian `.log/.out` stream parser now extracts printed `Alpha/Beta occ./virt. eigenvalues` into orbital energies and HOMO/LUMO (marked as log-level, not wavefunction), unlocking level ladders / DOS when present.
  - File Center displays a per-file capability matrix panel with available/unavailable states and fix steps; Orbitals, Charges, Bonds, DOS, Spectrum, Weak Interaction, RealSpace, Advanced Tools and the Multiwfn Menu workspace show contextual capability notices instead of silent failures.
- **AI Official CLI Bridge Verification, Diagnostics & Setup Guidance (`main.rs`, `AiAgentWorkspace.tsx`)**:
  - Added `POST /agent/bridges/test` executing a real one-shot prompt (`timeout` clamped 15–600s, default 45s) and returning `ok/provider/bin_path/command_preview/exit_code/timed_out/duration_ms/output/error/diagnosis/stderr_tail/stdout_tail`; bridge runner drains pipes concurrently, caps output capture, kills process trees on timeout/cancel (`taskkill /F /T`), and sets `NO_COLOR/FORCE_COLOR/TERM` plus `GEMINI_CLI_TRUST_WORKSPACE=true`.
  - AI workspace now has a 「测试桥接」 button with result panel (command preview, binary path, duration, exit code, Chinese diagnosis, stderr/stdout tails), per-provider step-by-step setup guides with copyable commands, and an explicit Gemini personal-account deprecation warning with one-click switch to Codex / Claude / Prompt handoff.
  - Auto-selection and `recommended_zero_key` now prefer Ollama / Codex / Claude / Prompt handoff and never auto-recommend Gemini CLI (whose personal-account OAuth channel is deprecated); the Gemini provider description/setup hint states this honestly.
  - API/LLM & CLI timeouts are clamped to 10–600s / 15–600s in the UI; while running, the UI shows elapsed seconds, active timeout budget, and recovery hints; request errors now include mode-specific troubleshooting suggestions.
- **Publication-Grade Spectrum Plotting Controls (`spectrumPlotSettings.ts`, `SpectrumPlotControls.tsx`, `ScientificChart.tsx`)**:
  - Added a full collapsible 「光谱绘图控制」 panel persisted per spectrum type (`UV-Vis` / `IR` / `Raman` / `ECD` / `VCD`): X/Y auto or manual min/max (with invalid-range fallback warning), tick counts, tick decimal precision (auto/manual), editable axis titles, reverse X toggle, independent layer toggles for envelope curve / area fill / sticks / peak annotations / legend / grid, curve & stick colors/widths/opacities, fill opacity, annotation color / Top-N / relative-intensity threshold / precision / unit suffix.
  - UV-Vis right-axis oscillator strength `f` now supports independent auto/manual range, tick count/precision, custom title and visibility; all controls apply live to the SVG preview and every exported PNG/SVG/TIFF/PDF/JPEG/WebP file.

## [v4.0.28] - 2026-12-18

- **Appearance System: Global Font Size, Multi-Theme Palettes & ClearType Crispness (`appearance.ts`, `index.css`, `TopBar.tsx`, `main.tsx`)**:
  - Added an **「外观」** popover in the top bar with a global font-size slider (13–20 px, default 16), quick size presets, one-click reset, and 6 theme palettes (`deep-space`, `aurora-green`, `midnight-violet`, `sunset-amber`, `obsidian`, `nord-frost`), persisted in `localStorage` and applied pre-paint to avoid flashing.
  - Removed `-webkit-font-smoothing: antialiased` / grayscale smoothing so Windows ClearType renders Chinese and Latin glyphs crisply; scaled micro typography (`9–11px`) with `--ui-font-scale`; wired theme CSS variables into Tailwind color tokens and glass panels.
- **IGMH Color Scale Preset Highlight Sync (`Molecule3DCanvas.tsx`)**:
  - Active state of the 「VMD 默认」 / 「经典」 BGR presets is now derived from the actual applied `(min, max, low, mid, high)` values instead of stale local state, so editing bounds immediately drops the preset highlight and shows the 「自定义」 badge.
- **AI Agent Input UX & Provider Preset Sync (`AiAgentWorkspace.tsx`)**:
  - Prompt textarea now auto-grows with content (min 54 px, capped at ~42vh), Enter sends / Shift+Enter inserts a newline with IME composition guard, and duplicate sends are blocked while a request is running.
  - Quick command chips are disabled while running; switching from the local Ollama preset to OpenAI-compatible API clears the placeholder `ollama` key/URL so it can never be sent to a real endpoint.
- **Scheduler-Aware Linux Console, Interactive Terminal & Alias Support (`LinuxServerWorkspace.tsx`, `scripts/linux_bridge.py`)**:
  - Removed the hardcoded Slurm title/chips: the bridge probe now reports `scheduler` (`slurm` / `sge` / `pbs` / `none`), reflected in the header badge and scheduler-matched quick-command chips (SGE: `qa` / `pestat` / `qstat` / `qhost`; Slurm: `squeue` / `sinfo` / `sacct`; PBS: `qstat` / `pbsnodes`; generic fallback).
  - Terminal is now session-like: tracks remote `cwd` across built-in `cd` / `pwd` / `history` / `clear`, renders prompt-styled transcript lines, supports ↑/↓ persisted history and Ctrl+L, shows stderr and exit codes, and refreshes SFTP listings after directory changes.
  - Remote commands run through a login-bash prelude with `shopt -s expand_aliases`, sourced `~/.bashrc` and fallback `ll` / `la` / `l` aliases; legacy `bash -lc "..."` wrappers are unwrapped so aliases still resolve.
- **Remote Multiwfn Kernel UX, SFTP Editor, Upload & Output Pull-Back (`LinuxServerWorkspace.tsx`, `scripts/linux_bridge.py`, `main.rs`, `client.ts`)**:
  - Remote Multiwfn kernel selector is always visible with detected paths auto-selected, editable manual path, 「探测内核」 button, and explicit notices when no kernel is detected or the server is not connected.
  - Added remote SFTP text editor modal (read/write via new `read_file` / `write_file` bridge actions and `/remote/read-file` / `/remote/write-file` routes, dirty tracking, Ctrl+S save, Esc close).
  - Added 「上传当前」 / 「上传本地…」 uploads (`upload_file` action and `/remote/upload-file` route) to the current remote directory.
  - Remote Multiwfn execution now diffs newly created files (`created_files`), lists them with one-click pull-back, and auto-pulls the first loadable wavefunction into WaveCraft.
- **HPC Job Generator Input Validation & Gaussian `.gjf` Builder (`LinuxServerWorkspace.tsx`, `scripts/linux_bridge.py`)**:
  - Editable job input filename with per-software extension validation (Gaussian `.gjf/.com/.gau`; ORCA `.inp`; Multiwfn wavefunction formats; GROMACS `.tpr/.edr`), loaded-file→input mapping, prominent mismatch warnings, and backend-side warnings in `hpc_gen_job`.
  - For Gaussian, users can generate a valid `.gjf` from the loaded molecule's coordinates with editable route card, charge and multiplicity, preview it, and upload it straight to the remote directory.
- **Balanced Resizable Layout (`LinuxServerWorkspace.tsx`)**:
  - Left SFTP column stretches to match the right column height (`lg:self-stretch`, full-height flex panel, fluid file list) instead of leaving empty space; optional drag handle can still override list height and double-click resets to adaptive fill.

## [v4.0.27] - 2026-12-18

- **Fix Linux/SSH Bridge UTF-8 Encoding & Non-Zero Exit Code Reporting (`main.rs`, `scripts/linux_bridge.py`)**:
  - Forced `PYTHONIOENCODING=utf-8` and `PYTHONUTF8=1` when spawning `scripts/linux_bridge.py` from Rust, plus `sys.stdout.reconfigure(encoding="utf-8")` and UTF-8→GB18030 fallback decoding in `linux_bridge.py`, eliminating `` mojibake in SSH status banners and SFTP directory listings.
  - Fixed non-zero remote shell exit codes (e.g., running `squeue` on an SGE cluster returning `exit_code=127`) so they return the real `stdout`/`stderr`/`exit_code` instead of failing with `未知远程执行错误`.
- **Remote Multiwfn Kernel Probing & Switching + Resizable HPC Script Preview (`scripts/linux_bridge.py`, `LinuxServerWorkspace.tsx`)**:
  - Upgraded `handle_test` and `handle_hpc_probe` to probe `Multiwfn_noGUI` / `Multiwfn` across `PATH`, `~/.bashrc`, `/opt/soft/Multiwfn*`, `/opt/Multiwfn*`, `$HOME/Multiwfn*`, and `$HOME/opt/Multiwfn*`, returning `detected_multiwfn_paths`.
  - Added a remote Multiwfn kernel selector/editor + **「探测内核」** button in the Remote Multiwfn panel, wrapped the HPC probe & job script preview in `ResizableSplitPane` + `ResizablePanel` (both horizontally & vertically resizable), and added a 1-click **「复制脚本」** button.
- **AI Agent Bridge UX & Always-Visible Chat Input (`AiAgentWorkspace.tsx`)**:
  - Auto-collapses the OpenAI API form when switching to `Prompt 接力` or `官方 CLI 桥接`, displays a clear CLI bridge status & usage guide in CLI mode, normalizes `0.0.0.0` Ollama URLs to `127.0.0.1`, and wraps the chat stream in `ResizablePanel` so the input dock is always visible.

## [v4.0.26] - 2026-12-18

- **Scientifically Rigorous `sign(λ₂)ρ (a.u.)` Color Reference & AI Grounding (`DosSpectrumWeakWorkspaces.tsx`, `main.rs`)**:
  - Replaced hardcoded `sign < -0.015` / `sign > +0.015` labels with exact physical notation **`sign(λ₂)ρ (a.u.)`** dynamically synchronized to the active customizable colorbar bounds (`[min, max]` & stop colors).
  - Added explicit scientific notes: BGR mapping is qualitative/semi-quantitative visualization (colorbar bounds are adjustable per system such as `±0.05`, `±0.03`, `±0.02 a.u.`), positive/red regions also arise intrinsically at aromatic/fused ring critical points (RCP) without implying steric clash, and quantitative conclusions should use binding energy ΔE (BSSE), EDA (sobEDA/SAPT), or AIM BCP parameters.
- **Smart Disconnected-Fragment Detection & IGMH Reminder (`DosSpectrumWeakWorkspaces.tsx`)**:
  - Automatically detects disconnected molecular fragments from the covalent bond graph (BFS); when running IGMH/IGM/mIGM without fragment definitions on a multi-fragment complex (or when 3D `δg_inter` yields 0 triangles), displays an amber reminder banner with a 1-click **「一键自动填入片段」** action so users never mistake missing fragment splits for zero intermolecular interaction.
- **Customizable 2D Scatter X/Y Axes & Live 3D↔2D Color Scale Sync (`ScientificChart.tsx`)**:
  - Added full numeric `X下限 / X上限 / Y下限 / Y上限` controls (plus quick presets `±0.05`, `±0.03`, `±0.02`, `±0.08`, `Y自动`) to `NciScatterChart`.
  - Synced 2D scatter point colors and colorbar directly with the active 3D custom BGR color scale.

## [v4.0.25] - 2026-12-18

- **Critical Fix: Prevent ESP Isovalue Slider from Spawning Concurrent `Multiwfn.exe` Processes (`RealSpaceWorkspace.tsx`)**:
  - Removed automatic `computeEspMappedSurface` calls on every slider `onChange` tick when a shell-optimized ESP cube (`ρ=0.001`) is active; dragging the slider now shows an explicit single-flight **「重算全网格 ESP」** button, while regular cubes debounce `/api/cube/{id}/isosurface` cleanly.
  - Fixed ESP colorbar preset buttons (`自动识别表面极值`, `常用有机`, `对称`) and min/max inputs so they always recolor the active cached ESP surface instantaneously.
- **Universal Vertically & Horizontally Resizable Panels (`ResizablePanel.tsx`, `ResizableSplitPane.tsx`, `FileHubWorkspace.tsx`, `StructureOrbitalWorkspace.tsx`, `ChargeBondOrbitalsWorkspaces.tsx`)**:
  - Added `ResizablePanel` (matching the 3D molecule viewport UX: bottom drag-height handle with persistence, full-screen maximize/restore, and `flex-1 min-h-0` dynamic inner content filling with zero dead whitespace).
  - Fixed `ResizableSplitPane` from `items-stretch` to `items-start` so shorter panels never stretch into awkward blank gaps.
  - Converted FileHub (entry panel, built-in example library, recent files), Structure & Orbital (geometry table, Cartesian coordinates table), and Charge data tables to freely resizable panels.
- **Uniform Single-Bond Color & Full Table-to-3D Atom/Bond/Angle/Dihedral Sync (`Molecule3DCanvas.tsx`, `StructureOrbitalWorkspace.tsx`, `ChargeBondOrbitalsWorkspaces.tsx`)**:
  - Fixed bond colors in **仅单键** mode (and default geometry view) to be uniform neutral slate (`#64748b`) instead of tinting aromatic/double bonds cyan unless explicit quantum bond-order results are loaded.
  - Added click-to-highlight synchronization in **3D 结构与轨道** (Bond Length / Bond Angle / Dihedral tabs + Cartesian Atom Coordinates table) and **原子电荷** table, supporting 1-atom, 2-atom (bond), 3-atom (angle + arc), and 4-atom (dihedral + planes) 3D highlights with live HUD measurement banners.

## [v4.0.24] - 2026-12-18

- **Unlimited Multiwfn Timeout by Default + Per-Request Overrides (`config.rs`, `engine.rs`, `main.rs`, frontend, `scripts/linux_bridge.py`)**:
  - `WaveCraftConfig.multiwfn_timeout_secs` defaults to `0` (unlimited); the legacy config JSON without the key still parses.
  - `run_multiwfn` / `run_multiwfn_interactive` treat `timeout_secs == 0` as "run until completion or manual cancellation"; positive values enforce a wall-clock timeout.
  - All Multiwfn-facing API request structs accept an optional `timeout_secs` per request; `None` falls back to the global config default.
  - UI settings (FileHub, AiAgent, LinuxServer remote Multiwfn) expose the timeout with `0 = 无限制`; Linux bridge `exec_timeout: 0` means unlimited.
- **cubegen Thread Cap + OOM Retry (`engine.rs`)**:
  - Multiwfn forwards the `nthreads` setting to the Gaussian `cubegen` utility; cubegen reserves per-thread memory before computing ESP at fitting points, so when cubegen is used the thread budget is capped to 4 (and reduced to 2 on the first cubegen OOM, then external cubegen is disabled only if 2 threads also fail).
  - cubegen OOM detection now recognizes `Out-of-memory error in routine` / `Use %mem` in `nouseout`, enabling the staged retry instead of a hard failure.
- **ESP Mapped Surface ρ=0.001 Shell Optimization (`main.rs`, `engine.rs`)**:
  - The ESP mapped surface request with `isovalue ≈ 0.001` now applies Multiwfn's native shell optimization (`ESPrhoiso=0.001`, `ESPrhonlay=1`, internal ESP via new `MultiwfnSettingsOverrides` / `run_multiwfn_with_settings`), making the ESP grid evaluation shell-only (validated bit-identical at isovolume corners on CH3Cl).
  - The response reports `shell_optimized: true`; the frontend recomputes the full-grid ESP mapped surface when the isovalue is changed away from 0.001.
  - In shell-optimized mode the returned `slice_2d` is taken from the full-grid density cube (the shell-only ESP cube is zero outside the rho=0.001 shell), and plane/index slice changes use the density cube while the ESP color cube is still used for isosurface coloring.
- **Kill the Multiwfn process tree on cancel/timeout (`engine.rs`)**:
  - Cancellation, timeout, and interactive session termination now use `taskkill /F /T /PID` on Windows so spawned `cubegen` children do not keep running.
- **VMD-Matched Default IGMH/RDG Color Scale + Professional Color Picker Dialog (`cube.rs`, `Molecule3DCanvas.tsx`, `ColorPickerDialog.tsx`, `DosSpectrumWeakWorkspaces.tsx`, `StructureOrbitalWorkspace.tsx`, `ChartStyleToolbar.tsx`)**:
  - Aligned default BGR `sign(λ₂)ρ` mapping to Multiwfn's official `IGM_inter.vmd` / `IGMscatter.gnu` standard: symmetric `[-0.05, +0.05] a.u.` (`#0000ff` → `#00ff00` → `#ff0000`).
  - Added a full-featured professional `ColorPickerDialog` (48 basic colors, 2D HSV spectrum + value bar, HSV/RGB/Alpha/Hex inputs, persistent custom colors, and EyeDropper screen color picker) integrated into 3D background color, custom BGR/ESP color scales, orbital positive/negative phase colors, and 2D chart backgrounds.
  - Restored always-visible 3D viewport background color controls (dark/white/light-gray presets + custom palette) directly in the 3D toolbar.
- **Single / Double / Triple / Aromatic (1.5) Bond Rendering & Synchronized Geometry Highlighting (`parser.rs`, `Molecule3DCanvas.tsx`, `ChargeBondOrbitalsWorkspaces.tsx`)**:
  - Upgraded `compute_bonds` to infer single, double, triple, and 5/6-membered aromatic (1.5) bonds; `Molecule3DCanvas` renders parallel double/triple cylinders and solid+dashed aromatic bonds with a toolbar toggle.
  - Added tabbed Bond Length / Bond Angle / Dihedral / Bond Order tables in `BondOrderWorkspace`: clicking any row highlights the exact 2 / 3 / 4 atoms, connecting tubes, angle arc, or dihedral planes directly in the 3D viewport with a live measurement HUD.
- **Responsive & Resizable Panels (`Sidebar.tsx`, `Molecule3DCanvas.tsx`, `AiAgentWorkspace.tsx`, `RealSpaceWorkspace.tsx`)**:
  - Added drag-resizable sidebar width (persisted to `localStorage`) and viewport-adaptive heights (`clamp(...)`) across workspaces so layouts adapt cleanly across different monitor sizes.
- **Multiwfn 3.8 Official Manual & AI Knowledge Base Integration (`main.rs`, `ManualDrawer.tsx`, `TopBar.tsx`)**:
  - Added `/api/manual/info` and a top-bar Official Manual drawer with direct online links, local PDF detection, searchable chapter index, and automatic authoritative Multiwfn 3.8 manual grounding in `sobko_search_handler` and `agent_chat_handler`.
  - Fixed Menu `18_15` command sequence for TD-DFT `.out`/`.log` transition printing (121/121 built-in Multiwfn menu audit pass).
- **Tests**: config serde default/round-trip for `multiwfn_timeout_secs`, settings override patching, `resolve_timeout_value`, `test_vmd_bgr_default_range_and_custom_stops`, `test_compute_bonds_single_double_triple_and_aromatic`, and linux-bridge optional timeout parsing.

## [v4.0.23] - 2026-12-18

- **Two-Stage ESP `cubegen` / `Libreta` OOM Recovery (`engine.rs`)**:
  - Added automatic detection of Gaussian `cubegen` allocation failures (`galloc: could not allocate memory` in `nouseout`/stdout or missing `ESPresult.cub` on exit code `29`) and automatic two-stage recovery: Stage 1 disables external `cubegenpath` and retries with Multiwfn's fast built-in **Libreta (`iESPcode=2`)** engine; Stage 2 falls back to `iESPcode=1` (`nthreads <= 4`, `ompstacksize=64MB`) only if Libreta itself hits `forrtl: severe (41)`.
- **Laplacian (LBO) & IBSI Bond Order Parsing + Command Fix (`parser.rs` & `commands.rs`)**:
  - Updated `parse_bond_orders()` to parse Multiwfn Laplacian bond order lines (`# 1: 1(C ) 2(H ): 0.826834` with trailing colon) and `IBSI` output lines (`Dist: ... Int(...): ... IBSI: <val>`).
  - Fixed `CommandGenerator::bond_order_commands("IBSI")` to send `["9", "10", "1", "0", "0", "0", "q"]` instead of invalid `"n"`.
- **Menu Catalog Submenu Exit & Parameter Fixes (`menu_catalog.rs`)**:
  - Fixed `16_1` (CDA) and `23_1` (ETS-NOCV) submenu exit sequences (`-1` and `-10` before `q`), eliminating `forrtl: severe (59)` crashes after printing results.
  - Clarified `15_13` multi-element free-atom `.wfn` prompt behavior.
- **Unified Data Directory Isolation (`main.rs`)**:
  - Updated `remote_config_path()` and `custom_templates_path()` to use `WaveCraftConfig::data_root_dir().join("config")` (`WAVECRAFT_DATA_DIR` / `%LOCALAPPDATA%\WaveCraft` / repo root) instead of relative `"config"`, matching `wavecraft_config.json`.

## [v4.0.22] - 2026-12-17

- Added 3D **Licorice** rendering style, anti-clip camera scaling, `labelScope` toggles, resizable multi-panel layouts, full-catalog search, and complete 121-item Multiwfn menu catalog coverage.

## [v4.0.21] - 2026-12-17

- **Multi-Version ORCA `.gbw` & `.json` Auto-Conversion Pipeline (`engine.rs`)**:
  - Automatically discovers all locally installed `orca_2mkl` and `orca_2json` executables across Multiwfn's `settings.ini` (+ sibling ORCA version folders), `ORCA_HOME`/`ORCA_DIR`, `PATH`, and standard OS roots.
  - Opening an ORCA `.gbw` automatically tries each installed `orca_2mkl` in an isolated ASCII-safe workspace dir (`-molden` → `.molden.input`), eliminating manual `settings.ini` setup and automatically picking the matching ORCA version on multi-ORCA machines.
  - Opening an ORCA wavefunction `.json` (exported via `orca_2json` for cross-version transfer) or a `.gbw` with a sibling `.json` automatically runs `orca_2json <file>.json -gbw` → `orca_2mkl -molden` → Multiwfn seamlessly.
  - Verified end-to-end with real ORCA 6.1.1 (`h2o.gbw` and `h2o.json` yield identical Multiwfn Hirshfeld charges `[-0.3118, 0.1559, 0.1559]`; cross-version `TOrcaInfo` mismatch surfaces exact diagnostics).

## [v4.0.20] - 2026-12-17

- **Security Hardening (Red-Team Fixes)**:
  - **Eliminated Windows `cmd.exe /C` BatBadBut Shell Injection & Multi-Line Prompt Truncation (`main.rs`)**: `run_official_cli_bridge` now resolves npm `.cmd` shims (`gemini.cmd`, `codex.cmd`, `claude.cmd`, `local-browser-mcp.cmd`) directly to `(node.exe, entry.js)` via Win32 `CreateProcessW` (never passing user/molecule prompts through `cmd.exe`), with stdin streaming fallback and fail-closed rejection for non-Node batch wrappers.
  - **Blocked HPC Job Script Comment-Escape Injection (`scripts/linux_bridge.py`)**: `handle_hpc_gen_job` now strictly rejects `\r`, `\n`, `\0`, `` ` ``, and `;` in `allowed_workdir` and `scratch_root`.
- **Smarter ORCA `.gbw` Cross-Version Diagnostics (`engine.rs`)**:
  - Automatically differentiates missing `orca_2mklpath=` from cross-version `TOrcaInfo` / `Data_size` binary incompatibility, surfacing actionable recovery steps (`orca_2mkl <basename> -molden` or cross-version `orca_2json` `.json` transfer) and detecting sibling `.molden.input` / `.molden` files in the same directory.
- **Included New Features from `main` (`bfc4640` & `5b0e7bd`)**:
  - Zero-key low-risk AI bridges (`Prompt 接力`, official Gemini/Codex/Claude/local-browser CLI bridges, local Ollama probe) and DeepSeek reasoning/error diagnostics.
  - Remote HPC Copilot profile discovery (`/api/remote/hpc-profiles`), read-only Slurm/SGE/PBS cluster probe (`/api/remote/hpc-probe`), and guardrail-enforced job script preview (`/api/remote/hpc-gen-job`).

## [v4.0.19] - 2026-12-16

- **Ultra-HD 120k Packed Float32 Scatter Pipeline + On-Demand 100% Lossless Raw Mode (`parser.rs` & `main.rs`)**:
  - Upgraded weak-interaction scatter transport to an interleaved little-endian `Float32Array` sub-pixel `1000×720` grid (up to `120,000` points, achieving **99.0%–100.0% 2D silhouette recall** against `gnuplot` across 6 real systems including 1.73M-point Fine grids and 199-atom OPV systems) while keeping JSON responses compact and fast.
  - Added fail-closed binary endpoint `GET /api/weak-interaction/{task_id}/raw-scatter` (`application/octet-stream`) and one-click **「全量 100%」** toggle in `NciScatterChart` to stream and render 100% of Multiwfn's raw `output.txt` points (e.g., 1.38M points in ~200 ms) with zero subsampling.
  - Fixed single-fragment intramolecular IGM/IGMH/mIGM (`dg_inter == 0` automatic `dg_intra`/`dg_total` fallback), expanded 5-column IRI/NCI/RDG vertical range to `0.0..=5.0`, and switched `downsample_2d_grid` to linear vertical binning (eliminating IRI horizontal banding).
- **Global Publication Figure Style System & 6-Format Exporter (`chartTheme.ts`, `figureExport.ts`, `ChartStyleToolbar.tsx`)**:
  - Upgraded `NciScatterChart` to HiDPI GPU-accelerated `<canvas>` rendering with larger bold publication typography by default (`ACS 粗体`), official Multiwfn BGR palettes (`IGMscatter.gnu` / `RDGscatter.gnu` / `IRIscatter.gnu`), point-size control (`细`/`标准`/`饱满`), and live hover coordinate readout.
  - Added unified **7 publication presets** (`ACS 粗体`, `Nature 极简`, `透明黑字`, `Times 衬线`, `硕博宋体`, `深空暗色`, `透明白字`), custom background color / **true alpha transparent background**, 6 font families, font-size slider (`85%–145%`), Regular/SemiBold/Bold weights, and **6 export formats** (**PNG 600 DPI / 300 DPI**, **SVG**, **lossless 600-DPI TIFF**, **single-page PDF**, **JPEG 95%**, **WebP**) across all 8 2D figure panels (IGMH/NCI scatter, TDOS, IR/Raman/UV-Vis spectra, atomic charges, bond orders, MO ladder, 1D line profile, and 2D real-space heatmap).

## [v4.0.18] - 2026-12-16

- **2D Grid-Uniform Scatter Downsampling (`parser.rs` & `main.rs`)**: Replaced `rdg`-sorted top-75% truncation in `parse_nci_points` (which caused a horizontal gap across the lower/middle hydrogen-bond spike on High/Fine 1.73M-point grids) with fast O(N) 2D `(sign(λ2)ρ, δg)` bin deduplication (`downsample_2d_grid`) and raised the `/api/weak-interaction` payload cap from `8,000` to `24,000` points.
- **Pixel-Faithful Continuous BGR Scatter Chart (`ScientificChart.tsx`)**: Removed the frontend `step = Math.ceil(len / 3000)` stride drop in `NciScatterChart`, replaced 3,000 individual `<circle>` nodes with sub-pixel 2D-deduplicated, 33-bucket color-grouped `<path>` rendering, switched from the 3-step `±0.012` cutoff to a smooth Multiwfn/gnuplot-style BGR gradient (`-xBound` Blue → `0` Green → `+xBound` Red), and added a matching right-hand `sign(λ₂)ρ` colorbar.

## [v4.0.17] - 2026-12-15

- **IGM / mIGM Wavefunction Density Prompt Fix (P1)**: Added `CommandGenerator::path_likely_has_wavefunction` and `weak_interaction_commands_for_wfn` so `IGM` (`10`) and `mIGM` (`-10`) automatically select actual electron-density `sign(λ2)ρ` (`"1"`) when run on wavefunction files (`.fch`/`.fchk`/`.wfn`/`.wfx`/`.mwfn`/`.molden`/`.gbw`/`.chk`), fixing empty scatter plots and missing 3D isosurfaces.
- **Weak-Interaction Fragment & File-Type Validation (P2)**: Added `validate_weak_fragments` and `weak_interaction_requires_wavefunction` across Rust backend and `WeakInteractionWorkspace` frontend to reject out-of-range atom indices (e.g., `1-999; c`), inverted ranges, exhausted `c` complements, and wavefunction-only methods on coordinate-only files (`.xyz`/`.pdb`) with clear HTTP `400` messages instead of `500` errors or Multiwfn timeouts.

## [v4.0.16] - 2026-12-15

- **IGM / IGMH / mIGM Multi-Fragment Support (2, 3, 4+ Fragments)**: Updated `weak_interaction_commands` and the Weak Interactions toolbar with a dedicated multi-fragment editor (`+ 多片段` / `+ 添加片段` / `末尾设为互补集 (c)` or semicolon-separated input like `1-3; 4-6; 7-9`), plus clean Multiwfn exit code `0`.
- **IGMH / NCI 2D Scatter Plot Fix**: Removed the hardcoded `0.6` Y-axis floor that flattened IGMH `δg_inter` spikes (`~0.02–0.12 a.u.`) to the bottom of the plot, added adaptive auto-scaling (`1.15×` data max for IGMH), interactive `Y上限` / `X: ±0.05 | ±0.08` controls, numeric tick labels, gridlines, and SVG `<clipPath>`.

## [v4.0.15] - 2026-12-15

- **ORCA `.gbw` & Gaussian `.chk` Format Support**: Added `.gbw` and `.chk` across backend inspection (`engine.rs`), examples discovery (`config.rs`), Windows native file dialog (`main.rs`), upload/drag-and-drop UI (`FileHubWorkspace.tsx`, `TopBar.tsx`), and remote SSH filters (`LinuxServerWorkspace.tsx`). Multiwfn's `settings.ini` (`orca_2mklpath=` / `formchkpath=`) is preserved per run, and missing converter configuration now surfaces clear diagnostic guidance instead of failing silently.
- **Removed Remaining System-Specific Hardcoding**:
  - Replaced hardcoded `agent_chat_handler` IGMH dimer prompt & fabricated fallback metrics (`0.0286 a.u.` / `3.4 Å`) with general molecule inspection + optional weak-interaction execution and honest measured-only summaries.
  - Replaced hardcoded `default_threads: 8` with `std::thread::available_parallelism()` (`clamp(2, 16)`).
  - Generalized OPV-only UI labels (`常用有机` ESP preset, `均分双片段`, `wavecraft_batch_summary`) and guarded 1D line profile on single-atom systems.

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
