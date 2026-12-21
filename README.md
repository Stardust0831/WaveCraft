<div align="center">

# WaveCraft

**High-Performance Rust + WebGL Quantum Chemistry Wavefunction Workbench for Multiwfn 3.8**

[![CI](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml/badge.svg)](https://github.com/yangdw2024/WaveCraft/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/wavecraft-gui.svg)](https://pypi.org/project/wavecraft-gui/)
[![npm](https://img.shields.io/npm/v/@yangdw2024/wavecraft.svg)](https://www.npmjs.com/package/@yangdw2024/wavecraft)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24931956.svg)](https://doi.org/10.5281/zenodo.24931956)
[![Release](https://img.shields.io/github/v/release/yangdw2024/WaveCraft?style=flat-square&color=2563eb&label=Release)](https://github.com/yangdw2024/WaveCraft/releases) [![Website](https://img.shields.io/badge/Website-Live_Portal-2563eb?style=flat-square&logo=githubpages&logoColor=white)](https://yangdw2024.github.io/WaveCraft/) [![Platform](https://img.shields.io/badge/platform-Windows_%7C_macOS_%7C_Linux-475569?style=flat-square)](https://yangdw2024.github.io/WaveCraft/)

English | [简体中文](README_ZH.md) | [Complete Tutorial (完整教程)](docs/TUTORIAL.md) | [Scientific Validation Report](docs/VALIDATION.md)

</div>

---

WaveCraft pairs a native **Rust** computational core (Tokio async Multiwfn process isolation, 128 KB early-exit zero-copy streaming parsers, full-precision `f64` Gaussian Cube & Marching Cubes engine) with a **React 19 + TypeScript + Three.js (WebGL)** desktop workbench — turning Multiwfn 3.8 into an interactive, publication-ready wavefunction analysis platform.

## Visual Showcase

| 3D Frontier Molecular Orbital (HOMO Dual-Phase Isosurface) | ESP Mapped Surface (ρ = 0.001 a.u. · Dual-Unit BWR Colorbar) |
| :---: | :---: |
| ![HOMO Orbital Isosurface](docs/assets/wavecraft_orbital_homo.png) | ![ESP Mapped Surface BWR](docs/assets/wavecraft_esp_bwr.png) |

| Weak Interaction (NCI / RDG Scatter & 3D BGR Surface) |
| :---: |
| ![Weak Interaction NCI RDG](docs/assets/wavecraft_nci_rdg.png) |

---

## Core Capabilities

- **Zero-Copy Large-File Inspection (`crates/wavecraft-core/src/parser.rs`)**
  - Native OS file picker (`/api/dialog/open-file` on Windows/macOS/Linux) opens multi-GB `.fchk` / `.cube` / `.out` files directly on disk with zero HTTP upload overhead.
  - 128 KB early-exit streaming parser with UTF-8/GBK fallback (`LossyLines`) parses a **189.4 MB** OPV dimer (216 atoms, 2,096 orbitals) in **20.5 ms**.
  - Full spin-resolved **open-shell UHF/UKS** (`Alpha` / `Beta` HOMO, LUMO, gaps) and **heavy-atom ECP** inner-core electron detection across `.fchk`, `.fch`, `.wfn`, `.wfx`, `.molden`, `.cube`, `.out`, `.gjf`, `.xyz`, `.pdb`.
- **Double-Precision Volumetric, Streaming & Memory-Budget Engine (`crates/wavecraft-core/src/cube.rs`, `pbc.rs`)**
  - Supports Bohr & Angstrom (negative-$N$) grids, MO negative-`natoms` headers, Fortran `D`-exponents, and non-orthogonal 3×3 triclinic lattices via analytical $A^{-1}$ trilinear interpolation and $A^{-T}$ outward Cartesian normals.
  - Built-in system RAM headroom probe (`GlobalMemoryStatusEx` / `/proc/meminfo`, reserving `max(2 GiB, 20% available RAM)`), bounded binary `float32`-LE cube streaming (`/api/cube/{id}/stream`, ≤ 4 MiB/chunk), and singular/coplanar periodic cell guards (`|det(lattice)| > 1e-8`).
  - Matches Multiwfn 3.8 / `2026.12.11` `Menu 12` molecular surface integration ($\rho = 0.001\text{ a.u.}$) within **0.24%–0.31%** surface area and **0.52%–0.60%** enclosed volume.
- **Publication-Grade Export & Dual-Unit BWR Colorbar**
  - One-click **2×–4× (300 DPI)** transparent or white-background PNG export directly from the 3D viewport (automatically hiding interactive selection overlays).
  - Verified VMD-standard **Blue–White–Red (BWR)** ESP colorbar (`Blue` = negative/electron-rich → `White` = midpoint → `Red` = positive/electron-deficient) with simultaneous **`kcal/mol` + `a.u.` / `eV`** dual-unit ticks and standalone colorbar export.
- **11 Specialized Workspaces + GaussView-Style 3D Vibrational Sync**
  - Structure & MO isosurfaces, Real-Space 2D/3D fields + ESP-mapped surfaces, **20 Atomic Charge schemes** (incl. Multiwfn `2026.12.11+` `HLY` / `MMFF94` / `AM1-BCC` / `ABCG2` with fail-closed version guard on legacy `3.8`), 10 Bond Order methods, Orbital Composition, TDOS/PDOS, **ORCA 4–7 & Gaussian IR/Raman/UV-Vis/ECD spectra with click-to-animate 3D normal modes & displacement vectors**, NCI/RDG/IGM/IGMH weak interactions, QTAIM critical points, Aromaticity & MPP planarity, and remote Linux/Slurm SSH bridge.

---

## Scientific Validation Summary

WaveCraft maintains a public, reproducible [**Scientific Validation Suite**](tests/scientific_validation/) (`16` self-contained fixtures + `15` live Multiwfn 3.8 cross-validation benchmarks). Full tables and reproduction commands are published in [**`docs/VALIDATION.md`**](docs/VALIDATION.md).

| Verification Domain | Reference Ground Truth | Measured Result |
| :--- | :--- | :--- |
| Gaussian Cube scalar parsing (`531k` voxels) | Independent `f64` reference parser | Max pointwise diff **`0.000e+00`** (`< 1e-6` gate) |
| Marching Cubes surface area (`H2O` / `CH3Cl`, $\rho=0.001$) | Multiwfn 3.8 Menu 12 (`43.15` / `80.87 Å²`) | **`43.29`** (**0.31%**) / **`81.06 Å²`** (**0.24%**) |
| Marching Cubes enclosed volume (`H2O` / `CH3Cl`) | Multiwfn 3.8 Menu 12 (`26.24` / `63.16 Å³`) | **`26.40`** (**0.60%**) / **`63.49 Å³`** (**0.52%**) |
| Frontier orbital gaps (closed RHF/RKS, open UKS, ECP Pt/Au) | Live Multiwfn 3.8 (`9` `.fch/.fchk` systems) | **`0.0000 eV`** delta across all 9 systems |
| 128 KB early-exit streaming on 189.4 MB OPV dimer | Real 216-atom `.fchk` (`2,096` MOs) | **`20.53 ms`** parse latency |

---

## Quick Start

### Option 1: PyPI (Recommended for Windows)
```bash
pip install wavecraft-gui
wavecraft
```

### Option 2: npm / npx
```bash
npx @yangdw2024/wavecraft
```

### Option 3: Build from Source (Windows / Linux / macOS)
```bash
# 1. Build frontend
cd frontend
pnpm install --frozen-lockfile
pnpm run build
cd ..

# 2. Build & run Rust server (auto-detects Multiwfn via PATH / Multiwfnpath / standard dirs)
export Multiwfnpath=/path/to/Multiwfn_3.8_dev_bin_Linux_noGUI   # Linux/macOS
cargo run --release --bin wavecraft-app -- --port 18420
```

WaveCraft listens on `http://127.0.0.1:18420` by default (supports `--port <PORT>` and `--no-open`).

---

## Ecosystem Boundaries

Within this computational chemistry suite, each repository has a clear single responsibility:
- **WaveCraft** (this repo): Wavefunction & real-space analysis workbench built around **Multiwfn 3.8**.
- **CalChem**: Standalone quantum chemistry SCF/optimization solver core.
- **MolForge**: AI-native molecular preparation, geometry editing, and workflow orchestration.
- **MolNova**: Native GPU molecular/trajectory visualization engine.

## Known Limitations

- **Multiwfn Menu Contract**: Automated command scripts are calibrated against **Multiwfn `2026.12.11`** (and backward-compatible with `3.8 / 2026-Jan-7`); older 3.7 builds with different submenu indices should use the *Function Menu / Raw Command* runner.
- **Large Grid Striding**: Volumetric cubes with `max(nx, ny, nz) > 160` stride by 2 during real-time WebGL Marching Cubes rendering; use Multiwfn Menu 12 outputs for exact quantitative surface descriptors.
- **Periodic Systems (`Experimental`)**: `crates/wavecraft-core/src/pbc.rs` provides experimental parsing for `.cif`, VASP `POSCAR`/`DOSCAR`/`EIGENVAL`, and CP2K `.pdos` plus supercell expansion (with singular-cell `|det| > 1e-8` guards); periodic wavefunctions and external solid-state benchmark parity are not yet validated.
- **External Binary**: WaveCraft does not bundle Multiwfn; install [Multiwfn 3.8](http://sobereva.com/multiwfn/) separately and place it on `PATH` or set `Multiwfnpath`.

## Links

- **GitHub**: https://github.com/yangdw2024/WaveCraft
- **PyPI**: https://pypi.org/project/wavecraft-gui/
- **npm**: https://www.npmjs.com/package/@yangdw2024/wavecraft
- **Validation Report**: [docs/VALIDATION.md](docs/VALIDATION.md)

---

## Governance & Resources

- **Interactive Website**: [https://yangdw2024.github.io/WaveCraft/](https://yangdw2024.github.io/WaveCraft/)
- **Trust & Policies**: [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md)
