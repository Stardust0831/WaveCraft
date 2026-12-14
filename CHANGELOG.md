# Changelog

All notable changes to **WaveCraft** are documented in this file.

## [v4.0.11] - 2026-12-14

- **QTAIM CPprop Parser Fix**: Switched `parse_critical_points` to line-by-line state parsing for Multiwfn 3.8 `*_CPprop.txt` headers so `ρ(r)`, `∇²ρ(r)`, and `ELF` populate for all critical points (NCP/BCP/RCP/CCP).
- **Aromaticity Workflow Fix**: Added ring atom / BCP index input, HTTP 400 validation, and verified Multiwfn 3.8 command sequences & parsers for HOMA (`25-6-0`), Bird (`25-6-2`), PDI (`15-5`), FLU (`15-6`), MCI (`25-1`), and Shannon (`2-20`).
- **Scientific UI & State Fixes**: Removed erroneous `±` sign from unsigned real-space functions (`ρ(r)` / ESP-mapped surface), reset stale analysis state when switching wavefunctions, and updated the NCI/RDG preview screenshot.
- **Packaging & Launcher Hardening**: Resolved writable user data directories (`%LOCALAPPDATA%\WaveCraft` / `~/.wavecraft`) for `pip` installs so `site-packages` is never written to, synced `npx @yangdw2024/wavecraft` version checks, and rebuilt Windows PyPI wheel with latest Rust + WebGL assets.

## [v4.0.10]

- Initial / latest documented release of **WaveCraft**: WaveCraft v4.0: High-performance Rust + React 19 / Three.js WebGL quantum chemistry wavefunction analysis workbench for Multiwfn 3.8
- Deployed interactive project portal at https://yangdw2024.github.io/WaveCraft/
- Standardized CI verification, redlines audit compliance, and OSS governance files.
