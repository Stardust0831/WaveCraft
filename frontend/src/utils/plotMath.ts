import type { MoleculeInspection } from '../types/quantum';

/**
 * Compute a clean human-readable axis tick step (1, 2, 5 × 10^k).
 */
export function niceStep(range: number, targetTicks = 6): number {
  const safeRange = Number.isFinite(range) && range > 0 ? range : 1;
  const rough = Math.max(1e-6, safeRange / Math.max(2, targetTicks));
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const frac = rough / pow;
  if (frac <= 1.5) return 1 * pow;
  if (frac <= 3) return 2 * pow;
  if (frac <= 7) return 5 * pow;
  return 10 * pow;
}

/**
 * Normalize a spectrum intensity array to peak magnitude 1.0 when enabled.
 * Returns raw values untouched if disabled or if max(|y|) is zero/non-finite.
 */
export function normalizeCurveValues(yValues: number[], enabled: boolean): number[] {
  if (!enabled || yValues.length === 0) return yValues;
  let peak = 0;
  for (const y of yValues) {
    const a = Math.abs(y);
    if (Number.isFinite(a) && a > peak) peak = a;
  }
  if (peak <= 0) return yValues;
  return yValues.map((y) => (Number.isFinite(y) ? y / peak : 0));
}

/**
 * Extract HOMO/LUMO energies (eV) and gap from a MoleculeInspection,
 * falling back to scanning orbital occupancies if summary fields are absent.
 */
export function extractHomoLumoEv(
  ins: Pick<MoleculeInspection, 'summary' | 'orbitals'>,
): { homoEv: number; lumoEv: number; gapEv: number } | null {
  let homo = ins.summary.homo_energy_ev ?? null;
  let lumo = ins.summary.lumo_energy_ev ?? null;
  if (homo === null || lumo === null) {
    const occ = ins.orbitals.filter((o) => o.occupancy > 1e-4);
    const virt = ins.orbitals.filter((o) => o.occupancy <= 1e-4);
    if (homo === null && occ.length > 0) homo = occ[occ.length - 1].energy_ev;
    if (lumo === null && virt.length > 0) lumo = virt[0].energy_ev;
  }
  if (homo === null || lumo === null || !Number.isFinite(homo) || !Number.isFinite(lumo)) {
    return null;
  }
  return { homoEv: homo, lumoEv: lumo, gapEv: lumo - homo };
}
