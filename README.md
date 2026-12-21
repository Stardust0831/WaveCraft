<div align="center">

# WaveCraft

**High-Performance Rust + WebGL Quantum Chemistry Wavefunction Workbench for Multiwfn 3.8 / 2026.12**

[![CI](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml/badge.svg)](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/wavecraft-gui.svg)](https://pypi.org/project/wavecraft-gui/)
[![npm](https://img.shields.io/npm/v/@yangdw2024/wavecraft.svg)](https://www.npmjs.com/package/@yangdw2024/wavecraft)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24931956.svg)](https://doi.org/10.5281/zenodo.24931956)
[![Release](https://img.shields.io/github/v/release/yangdw2024/WaveCraft?style=flat-square&color=2563eb&label=Release)](https://github.com/yangdw2024/WaveCraft/releases) [![Website](https://img.shields.io/badge/Website-Live_Portal-2563eb?style=flat-square&logo=githubpages&logoColor=white)](https://yangdw2024.github.io/WaveCraft/) [![Platform](https://img.shields.io/badge/platform-Windows_%7C_macOS_%7C_Linux-475569?style=flat-square)](https://github.com/yangdw2024/WaveCraft/)

English | [简体中文](README_ZH.md) | [Complete Tutorial (中文教程)](docs/TUTORIAL.md) | [Scientific Validation Report](docs/VALIDATION.md)

</div>

---

WaveCraft pairs a native **Rust** computational core (Tokio async Multiwfn process isolation, 128 KB early-exit zero-copy streaming parsers, full-precision `f64` Gaussian Cube & Marching Cubes engine) with a **React 19 + TypeScript + Three.js (WebGL)** desktop workbench — featuring **6 refined dark themes + 3 crisp light/white themes**, **custom global font selection** (System, KaiTi, SimSun, Microsoft YaHei, `Times New Roman`, `Georgia`, `Arial`, monospace, or custom font name, `12–26 px`), and a **4-group collapsible sidebar**.

## Visual Showcase

| 3D Frontier Molecular Orbital (HOMO Dual-Phase Isosurface) | ESP Mapped Surface (ρ = 0.001 a.u. · Dual-Unit BWR Colorbar) |
| :---: | :---: |
| ![HOMO Orbital Isosurface](docs/assets/wavecraft_orbital_homo.png) | ![ESP Mapped Surface BWR](docs/assets/wavecraft_esp_bwr.png) |

| Weak Interaction (NCI / RDG Scatter & 3D BGR Surface) |
| :---: |
| ![Weak Interaction NCI RDG](docs/assets/wavecraft_nci_rdg.png) |

---

## Module Guide (4 Collapsible Sidebar Groups · 14 Workspaces)

### 1. Data & 3D Viewport
- **File Hub (`波函数中心`)**: Native OS file picker for zero-copy multi-GB inspection (189.4 MB OPV dimer parsed in **20.5 ms**), built-in Multiwfn example library browser, recent files, and engine/thread configuration.
- **3D Structure & Orbitals (`3D 结构与轨道`)**: Ball-stick / CPK Spacefill / Wireframe / Licorice styles, atom distance/angle/dihedral picking, box/lasso selection with undo/redo, MO dual-phase isosurfaces with wrap-safe journal palettes, and **2×–4× transparent/white PNG export** (always decoupled from UI theme).
- **Real-Space Analysis (`实空间分析`)**: 14 real-space fields with 2D slice heatmaps and 3D isosurfaces, **ESP-mapped surfaces** ($\rho = 0.001\text{ a.u.}$) with VMD-standard dual-unit BWR colorbars (`kcal/mol` + `a.u.`/`eV`), bounded `float32`-LE cube streaming (`/api/cube/{id}/stream`), and OS RAM headroom guards.

### 2. Electronic Structure & Spectra
- **Atomic Charges (`原子电荷`)**: **20 schemes** (including Multiwfn `2026.12.11+` `HLY`, `MMFF94`, `AM1-BCC`, `ABCG2` with fail-closed version guard on legacy `3.8`), 3D charge coloring, and multi-model comparison tables.
- **Bond Orders (`键级分析`)**: Mayer, Wiberg, Fuzzy (FBO), Laplacian (LBO), Mulliken, and IBSI with interactive charts and CSV / Word / LaTeX export.
- **Orbital Composition (`轨道成分`)**: Single-molecule MO breakdown **plus Multi-Molecule HOMO/LUMO Energy Level Diagrams** (hollow bars, filled bars, level lines, adaptive spacing, optional transparent MO thumbnails, reference level line, draggable `FloatingPlotCard`). State persists across TopBar molecule switching.
- **DOS (`DOS 态密度`)**: Gaussian/Lorentzian broadened TDOS with HOMO/LUMO markers, band gap callout, journal presets, and 7 export formats.
- **Spectra (`光谱分析`)**: **ORCA 4–7 & Gaussian** IR / Raman / UV-Vis / ECD / VCD / NMR parsing (auto UTF-16LE/UTF-8/GBK decoding), IR default double-reversed axes, **GaussView-style click-to-animate 3D normal modes & displacement vectors**, and **Multi-Molecule Spectrum Overlays** (normalized 0–1).
- **Weak Interactions (`弱相互作用`)**: NCI(RDG) / IGM / IGMH / mIGM / IRI / DORI with BFS covalent-bond fragment auto-detection, properly cased `sign(λ₂)ρ` labels, synchronized BGR colorbars, and full-precision raw binary scatter export.

### 3. Advanced & Export Tools
- **Advanced Quantum Tools (`高级量子工具`)**: QTAIM critical points, aromaticity (HOMA/Bird/PDI/FLU/MCI/Shannon), Fuzzy LI/DI, Conceptual DFT (OW-Fukui), **fragment dipole moments** (BFS auto-split + per-fragment styles/visibility), MPP/SDP planarity with 3D $d_s$ BWR coloring, ESP surface descriptors, and **async batch queue** (up to 500 molecules with resume).
- **Function Menu (`全功能菜单 CLI`)**: 30 categories / 120+ Multiwfn menu templates, embedded interactive console, raw-command escape hatch, custom JSON templates, and `.sh` / `.bat` script export.
- **Export Hub (`导出与归档`)**: Custom output directory, automatic pre-overwrite backups, one-click archive rollback, existing-artifact reuse scanning, and **RFC 5987 UTF-8 safe download headers** (zero CJK filename mojibake).

### 4. AI Agent & HPC
- **AI Quantum Agent (`AI 量子智能体`)**: Default zero-key **Prompt Relay**, local **Ollama**, allowlisted official CLI bridges (`codex` / `gemini`), and custom OpenAI-compatible endpoints with strict SSRF & server-key isolation; `DOMPurify`-sanitized Markdown/KaTeX rendering.
- **Linux HPC Center (`Linux 智算中心`)**: Auto-discovers `~/.ssh/config` and WSL2 distros, SFTP file manager, remote terminal, remote Multiwfn offload, read-only Slurm/SGE/PBS cluster probe, and safe job script generator (passwords/keys stripped before disk write).

---

## Scientific Validation Summary

WaveCraft maintains a public, reproducible [**Scientific Validation Suite**](tests/scientific_validation/) (`16` self-contained fixtures + `15` live Multiwfn benchmarks). Full error matrices and reproduction commands are in [**`docs/VALIDATION.md`**](docs/VALIDATION.md).

| Verification Domain | Reference Ground Truth | Measured Result |
| :--- | :--- | :--- |
| Gaussian Cube scalar parsing (`531k` voxels) | Independent `f64` reference parser | Max pointwise diff **`0.000e+00`** (`< 1e-6` gate) |
| Marching Cubes surface area (`H2O` / `CH3Cl`, $\rho=0.001$) | Multiwfn Menu 12 (`43.15` / `80.87 Å²`) | **`43.29`** (**0.31%**) / **`81.06 Å²`** (**0.24%**) |
| Marching Cubes enclosed volume (`H2O` / `CH3Cl`) | Multiwfn Menu 12 (`26.24` / `63.16 Å³`) | **`26.40`** (**0.60%**) / **`63.49 Å³`** (**0.52%**) |
| Frontier orbital gaps (closed, open UKS, ECP Pt/Au) | Live Multiwfn (`9` `.fch/.fchk` systems) | **`0.0000 eV`** delta across all 9 systems |
| 189.4 MB OPV dimer 128 KB early-exit streaming | Real 216-atom `.fchk` (`2,096` MOs) | **`20.53 ms`** parse latency |

---

## Quick Start

### Option 1: npm / npx (Recommended — auto-downloads SHA-256-verified native binary)
```bash
npx @yangdw2024/wavecraft
```
Downloads the prebuilt `windows-x86_64`, `linux-x86_64`, or `macos-arm64` archive from GitHub Releases with strict `SHA256SUMS.txt` verification (no system Python / PEP 668 issues). Falls back gracefully to the PEP-668-aware Python launcher if unavailable.

### Option 2: PyPI
```bash
pip install -U wavecraft-gui
wavecraft
```
*(On PEP 668 systems such as Debian 12 / Ubuntu 24.04 / Homebrew macOS, use `pipx install wavecraft-gui` or `uv tool install wavecraft-gui`.)*

### Option 3: GitHub Releases Portable Archives
Download the archive for your OS from [Releases](https://github.com/yangdw2024/WaveCraft/releases), extract, and run `wavecraft-app` (`wavecraft-app.exe` on Windows).

### Option 4: Build from Source
```bash
cd frontend && pnpm install --frozen-lockfile && pnpm run build && cd ..
export Multiwfnpath=/path/to/Multiwfn_2026.12.11_bin_Linux_noGUI   # Linux / macOS
cargo run --release --bin wavecraft-app -- --port 18420
```

Default URL: `http://127.0.0.1:18420` (supports `--port <PORT>`, `--no-open`, `--self-test`, `--version`).

---

## Common Errors & Troubleshooting

| Symptom | Cause & Fix |
| :--- | :--- |
| `400` error when running ESP / Charges / Bonds / AIM / IGMH | Input is a log/coordinate file (`.log`/`.out`/`.xyz`/`.pdb`) without wavefunction data. Convert via `formchk` or `orca_2mkl job -molden` first. |
| `HLY` / `MMFF94` / `AM1-BCC` / `ABCG2` blocked | These Menu 7 (`27..30`) schemes require **Multiwfn `2026.12.11+`**. Legacy `3.8 (2026-Jan-7)` silently falls through to Hirshfeld, so WaveCraft fails closed. |
| `pip install` fails with `externally-managed-environment` (PEP 668) | Use `npx @yangdw2024/wavecraft`, `pipx install wavecraft-gui`, or `uv tool install wavecraft-gui`. |
| `.gbw` or `.chk` conversion fails | Binary checkpoints are version/platform bound. Export `.molden.input` (same ORCA version) or `.fchk` on the originating machine. |
| Empty intermolecular IGMH surface | Without fragment splits, Multiwfn outputs only `δg_intra`. Click auto-fill fragments (e.g., `1-6; c` where `c` is the complementary set). |
| `forrtl 59` / `forrtl 24` in raw console | `59` = wrong input type (e.g., dipole origin `-10` expects two lines: coords + unit `1/2`); `24` = command stream ended early without `q`. |
| Does Light/Dark UI theme affect exported figures? | No. UI themes, fonts, and sizes affect only the chrome; 3D/SVG publication exports stay strictly transparent or pure white. |

---

## Ecosystem Boundaries

- **WaveCraft** (this repo): Wavefunction & real-space analysis workbench built around **Multiwfn**.
- **CalChem**: Standalone quantum chemistry SCF/optimization solver core.
- **MolForge**: AI-native molecular preparation, geometry editing, and workflow orchestration.
- **MolNova**: Native GPU molecular/trajectory visualization engine.

## Known Limitations

- **Multiwfn Menu Contract**: Automated command scripts are calibrated against **Multiwfn `2026.12.11`** (backward-compatible with `3.8 / 2026-Jan-7`); older 3.7 builds should use the raw command runner.
- **Large Grid Striding**: Volumetric cubes with `max(nx, ny, nz) > 160` stride by 2 during real-time WebGL Marching Cubes rendering; use Multiwfn Menu 12 outputs for exact quantitative surface descriptors.
- **Periodic Systems (`Experimental`)**: `crates/wavecraft-core/src/pbc.rs` provides experimental parsing for `.cif`, VASP `POSCAR`/`DOSCAR`/`EIGENVAL`, and CP2K `.pdos` plus supercell expansion (with `|det(lattice)| > 1e-8` guards); periodic wavefunctions and external solid-state benchmark parity are not yet validated.
- **External Binary**: WaveCraft does not bundle Multiwfn; install [Multiwfn](http://sobereva.com/multiwfn/) separately and place it on `PATH` or set `Multiwfnpath`.

## Links

- **GitHub**: https://github.com/yangdw2024/WaveCraft
- **PyPI**: https://pypi.org/project/wavecraft-gui/
- **npm**: https://www.npmjs.com/package/@yangdw2024/wavecraft
- **Validation Report**: [docs/VALIDATION.md](docs/VALIDATION.md)
