import type { IsosurfaceMesh } from '../types/quantum';

export type ColorStops = [string, string, string];
export type ColorMode = 'bwr' | 'bgr' | 'custom';

function rgb(hex: string) {
  const value = parseInt(hex.replace(/^#/, ''), 16);
  return [16, 8, 0].map(shift => Math.fround(((value >> shift) & 255) / 255));
}

// Match cube.rs: normalize in f64, then interpolate the three sRGB stops in f32.
export function recolorMeshFromScalars(
  mesh: IsosurfaceMesh,
  mode: ColorMode,
  [min, max]: [number, number],
  customStops?: ColorStops,
): Float32Array {
  const { scalars } = mesh;
  if (!scalars) throw new Error('Missing surface scalars');
  const colors = new Float32Array(3 * scalars.length);
  const span = Math.max(max - min, 1e-9);
  const f = Math.fround;
  const [low, mid, high] = customStops?.map(rgb) ?? (mode === 'bwr'
    ? [[f(0.1), f(0.1), 1], [1, 1, 1], [1, f(0.1), f(0.1)]]
    : [[0, 0, 1], [0, 1, 0], [1, 0, 0]]);
  for (let i = 0; i < scalars.length; i++) {
    const t = f(Math.max(0, Math.min(1, (scalars[i] - min) / span)));
    const a = t < 0.5 ? low : mid;
    const b = t < 0.5 ? mid : high;
    const u = t < 0.5 ? 2 * t : 2 * t - 1;
    const v = f(1 - u);
    colors[3 * i] = f(a[0] * v) + f(b[0] * u);
    colors[3 * i + 1] = f(a[1] * v) + f(b[1] * u);
    colors[3 * i + 2] = f(a[2] * v) + f(b[2] * u);
  }
  return colors;
}
