# Third-Party Attribution

WaveCraft acknowledges architectural ideas and open-source inspiration from the following projects:

## Stardust0831/Multiwfn (MatterViz GUI)
- **Repository**: https://github.com/Stardust0831/Multiwfn
- **Ideas adopted (re-implemented cleanly in WaveCraft's Rust + React/Three.js stack)**:
  1. **System Memory Budget Guard**: Reserving `max(2 GiB, 20% of available RAM)` before loading large volumetric cube grids to prevent OOM crashes on multi-GB scientific files.
  2. **Bounded Streaming Volume Broker**: Backpressure-limited chunked streaming (`mpsc::channel(8)`) for large volumetric data delivery (`GET /api/cube/{cube_id}/stream`).
  3. **Vibrational Normal-Mode Animation UX**: Pause-first / camera-preserving playback, imaginary-mode labeling, and strict validation bounds (`<= 2000` atoms, `<= 3N` modes).
  4. **Singular Periodic Cell Guard**: Checking `|det(lattice)| > EPS` before supercell expansion and fractional lattice operations.

No GPL-incompatible binary assets or code snippets were copied verbatim; all implementations in WaveCraft are written natively for WaveCraft's MIT-licensed Rust core and TypeScript frontend.
