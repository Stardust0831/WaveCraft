use serde::{Deserialize, Serialize};

use crate::parser::{compute_bonds, make_atom, Atom3D, BondLink, UnitCell};

const HA_TO_EV: f64 = 27.211_386_245_988;
const MAX_SUPERCELL_AXIS: usize = 5;
const MAX_SUPERCELL_ATOMS: usize = 10_000;

/// Linear affine row: c_x * x + c_y * y + c_z * z + offset
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SymOpRow {
    pub cx: f64,
    pub cy: f64,
    pub cz: f64,
    pub offset: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SymOp {
    pub rows: [SymOpRow; 3],
}

fn parse_fraction_or_float(token: &str) -> Result<f64, String> {
    let t = token.trim();
    if t.is_empty() {
        return Ok(0.0);
    }
    if let Some((num, den)) = t.split_once('/') {
        let n: f64 = num.trim().parse().map_err(|_| format!("Invalid numerator: {t}"))?;
        let d: f64 = den.trim().parse().map_err(|_| format!("Invalid denominator: {t}"))?;
        if d.abs() < 1e-12 {
            return Err(format!("Division by zero in symmetry op: {t}"));
        }
        return Ok(n / d);
    }
    t.parse::<f64>().map_err(|_| format!("Invalid number in symmetry op: {t}"))
}

fn parse_symop_row(expr: &str) -> Result<SymOpRow, String> {
    let compact: String = expr.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.is_empty() {
        return Err("Empty symmetry operation component".to_string());
    }
    let lower = compact.to_ascii_lowercase();
    let mut row = SymOpRow {
        cx: 0.0,
        cy: 0.0,
        cz: 0.0,
        offset: 0.0,
    };

    // Split into signed terms (e.g. "+1/2", "-x", "+2*y")
    let mut start = 0;
    let bytes = lower.as_bytes();
    let mut terms: Vec<&str> = Vec::new();
    for i in 1..bytes.len() {
        if bytes[i] == b'+' || bytes[i] == b'-' {
            terms.push(&lower[start..i]);
            start = i;
        }
    }
    terms.push(&lower[start..]);

    for term in terms {
        if term.is_empty() {
            continue;
        }
        let (sign, rest) = if let Some(r) = term.strip_prefix('-') {
            (-1.0, r)
        } else if let Some(r) = term.strip_prefix('+') {
            (1.0, r)
        } else {
            (1.0, term)
        };
        if rest.is_empty() {
            continue;
        }
        if let Some(axis) = rest.chars().last().filter(|c| matches!(c, 'x' | 'y' | 'z')) {
            let coef_str = rest[..rest.len() - 1].trim_end_matches('*');
            let coef = if coef_str.is_empty() {
                1.0
            } else {
                parse_fraction_or_float(coef_str)?
            };
            match axis {
                'x' => row.cx += sign * coef,
                'y' => row.cy += sign * coef,
                'z' => row.cz += sign * coef,
                _ => {}
            }
        } else {
            row.offset += sign * parse_fraction_or_float(rest)?;
        }
    }
    Ok(row)
}

/// Parse a CIF symmetry operation string such as `"-x, y+1/2, -z"`.
pub fn parse_cif_symop(expr: &str) -> Result<SymOp, String> {
    let cleaned = expr.trim().trim_matches('\'').trim_matches('"');
    let parts: Vec<&str> = cleaned.split(',').collect();
    if parts.len() != 3 {
        return Err(format!("Expected 3 components in CIF symop, got: {expr}"));
    }
    Ok(SymOp {
        rows: [
            parse_symop_row(parts[0])?,
            parse_symop_row(parts[1])?,
            parse_symop_row(parts[2])?,
        ],
    })
}

fn wrap_unit(v: f64) -> f64 {
    let mut w = v - v.floor();
    if w >= 1.0 - 1e-9 || w < 0.0 {
        w = 0.0;
    }
    w
}

fn frac_to_cart(f: [f64; 3], vectors: &[[f64; 3]; 3]) -> [f64; 3] {
    [
        f[0] * vectors[0][0] + f[1] * vectors[1][0] + f[2] * vectors[2][0],
        f[0] * vectors[0][1] + f[1] * vectors[1][1] + f[2] * vectors[2][1],
        f[0] * vectors[0][2] + f[1] * vectors[1][2] + f[2] * vectors[2][2],
    ]
}

fn periodic_min_image_dist(a: [f64; 3], b: [f64; 3], vectors: &[[f64; 3]; 3]) -> f64 {
    let mut df = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    for x in &mut df {
        *x -= x.round();
    }
    let d = frac_to_cart(df, vectors);
    (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt()
}

/// Expand asymmetric-unit fractional coordinates using CIF symmetry operations,
/// wrapping into `[0, 1)` and deduplicating overlapping sites (`< dedup_angstrom`).
pub fn expand_cif_symmetry(
    asym_atoms: &[(String, [f64; 3])],
    unit_cell: &UnitCell,
    symops: &[SymOp],
    dedup_angstrom: f64,
) -> Vec<Atom3D> {
    let identity = parse_cif_symop("x, y, z").unwrap();
    let ops: Vec<SymOp> = if symops.is_empty() {
        vec![identity]
    } else {
        symops.to_vec()
    };
    let vectors = &unit_cell.vectors;
    let mut placed: Vec<(String, [f64; 3])> = Vec::new();
    let tol = dedup_angstrom.max(1e-4);

    for (sym, f) in asym_atoms {
        for op in &ops {
            let nf = [
                wrap_unit(op.rows[0].cx * f[0] + op.rows[0].cy * f[1] + op.rows[0].cz * f[2] + op.rows[0].offset),
                wrap_unit(op.rows[1].cx * f[0] + op.rows[1].cy * f[1] + op.rows[1].cz * f[2] + op.rows[1].offset),
                wrap_unit(op.rows[2].cx * f[0] + op.rows[2].cy * f[1] + op.rows[2].cz * f[2] + op.rows[2].offset),
            ];
            let dup = placed
                .iter()
                .any(|(es, ef)| es == sym && periodic_min_image_dist(*ef, nf, vectors) < tol);
            if !dup {
                placed.push((sym.clone(), nf));
            }
        }
    }

    placed
        .into_iter()
        .enumerate()
        .map(|(i, (sym, f))| {
            let c = frac_to_cart(f, vectors);
            make_atom(
                i + 1,
                &sym,
                (c[0] * 10000.0).round() / 10000.0,
                (c[1] * 10000.0).round() / 10000.0,
                (c[2] * 10000.0).round() / 10000.0,
            )
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupercellResult {
    pub atoms: Vec<Atom3D>,
    pub bonds: Vec<BondLink>,
    pub unit_cell: UnitCell,
    pub repeats: [usize; 3],
    pub formula: String,
}

pub const SINGULAR_CELL_EPS: f64 = 1e-8;

/// Signed determinant (cell volume in Å³) of the 3×3 lattice vector matrix.
/// Guarding `|det| > SINGULAR_CELL_EPS` prevents degenerate/coplanar periodic cell crashes
/// (inspired by https://github.com/Stardust0831/Multiwfn).
pub fn lattice_determinant(vectors: &[[f64; 3]; 3]) -> f64 {
    let [a, b, c] = *vectors;
    a[0] * (b[1] * c[2] - b[2] * c[1])
        - a[1] * (b[0] * c[2] - b[2] * c[0])
        + a[2] * (b[0] * c[1] - b[1] * c[0])
}

/// Tile a periodic unit cell into an `na × nb × nc` supercell with strict safety bounds.
pub fn build_supercell(
    atoms: &[Atom3D],
    unit_cell: &UnitCell,
    na: usize,
    nb: usize,
    nc: usize,
) -> Result<SupercellResult, String> {
    if na == 0 || nb == 0 || nc == 0 {
        return Err("超胞重复倍数必须 ≥ 1".to_string());
    }
    if na > MAX_SUPERCELL_AXIS || nb > MAX_SUPERCELL_AXIS || nc > MAX_SUPERCELL_AXIS {
        return Err(format!(
            "单轴超胞重复倍数上限为 {MAX_SUPERCELL_AXIS}（当前请求 {na}×{nb}×{nc}）"
        ));
    }
    let det = lattice_determinant(&unit_cell.vectors);
    if !det.is_finite() || det.abs() <= SINGULAR_CELL_EPS {
        return Err(format!(
            "晶胞晶格矢量奇异或共面（体积 det = {det:.3e} Å³），无法安全构建超胞"
        ));
    }
    let total = atoms
        .len()
        .saturating_mul(na)
        .saturating_mul(nb)
        .saturating_mul(nc);
    if total > MAX_SUPERCELL_ATOMS {
        return Err(format!(
            "超胞总原子数将达到 {total}，超出安全上限 {MAX_SUPERCELL_ATOMS}，请减小重复倍数"
        ));
    }

    let va = unit_cell.vectors[0];
    let vb = unit_cell.vectors[1];
    let vc = unit_cell.vectors[2];
    let mut out_atoms = Vec::with_capacity(total);
    let mut idx = 1usize;

    for ia in 0..na {
        for ib in 0..nb {
            for ic in 0..nc {
                let dx = ia as f64 * va[0] + ib as f64 * vb[0] + ic as f64 * vc[0];
                let dy = ia as f64 * va[1] + ib as f64 * vb[1] + ic as f64 * vc[1];
                let dz = ia as f64 * va[2] + ib as f64 * vb[2] + ic as f64 * vc[2];
                for a in atoms {
                    out_atoms.push(Atom3D {
                        index: idx,
                        symbol: a.symbol.clone(),
                        atomic_number: a.atomic_number,
                        x: ((a.x + dx) * 10000.0).round() / 10000.0,
                        y: ((a.y + dy) * 10000.0).round() / 10000.0,
                        z: ((a.z + dz) * 10000.0).round() / 10000.0,
                        color: a.color.clone(),
                        covalent_radius: a.covalent_radius,
                        vdw_radius: a.vdw_radius,
                        charge: a.charge,
                    });
                    idx += 1;
                }
            }
        }
    }

    let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for a in &out_atoms {
        *counts.entry(a.symbol.clone()).or_insert(0) += 1;
    }
    let formula = counts
        .into_iter()
        .map(|(s, c)| if c == 1 { s } else { format!("{s}{c}") })
        .collect::<Vec<_>>()
        .join(" ");

    let bonds = if out_atoms.len() <= 1500 {
        compute_bonds(&out_atoms)
    } else {
        Vec::new()
    };

    let scaled_cell = UnitCell {
        a: unit_cell.a * na as f64,
        b: unit_cell.b * nb as f64,
        c: unit_cell.c * nc as f64,
        alpha: unit_cell.alpha,
        beta: unit_cell.beta,
        gamma: unit_cell.gamma,
        vectors: [
            [va[0] * na as f64, va[1] * na as f64, va[2] * na as f64],
            [vb[0] * nb as f64, vb[1] * nb as f64, vb[2] * nb as f64],
            [vc[0] * nc as f64, vc[1] * nc as f64, vc[2] * nc as f64],
        ],
        space_group: unit_cell.space_group.clone(),
        source: format!("{} ({na}x{nb}x{nc})", unit_cell.source),
    };

    Ok(SupercellResult {
        atoms: out_atoms,
        bonds,
        unit_cell: scaled_cell,
        repeats: [na, nb, nc],
        formula,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PbcDosData {
    pub source: String,
    pub fermi_ev: f64,
    pub spin_polarized: bool,
    pub energies_rel_ev: Vec<f64>,
    pub dos_up: Vec<f64>,
    pub dos_down: Vec<f64>,
    pub integrated_dos: Vec<f64>,
    pub orbital_labels: Vec<String>,
    pub orbital_columns: Vec<Vec<f64>>,
}

/// Parse VASP `DOSCAR` total DOS (supports non-spin-polarized 3-col and spin-polarized 5-col).
pub fn parse_vasp_doscar(content: &str) -> Result<PbcDosData, String> {
    let lines: Vec<&str> = content.lines().collect();
    if lines.len() < 7 {
        return Err("DOSCAR 文件过短，无法解析".to_string());
    }
    let header_parts: Vec<f64> = lines[5]
        .split_whitespace()
        .filter_map(|t| t.parse::<f64>().ok())
        .collect();
    if header_parts.len() < 4 {
        return Err("DOSCAR 第 6 行格式无效（应包含 Emax Emin NEDOS Efermi）".to_string());
    }
    let nedos = header_parts[2].round() as usize;
    let fermi_ev = header_parts[3];
    if nedos == 0 || lines.len() < 6 + nedos {
        return Err(format!("DOSCAR 数据行数不足：声明 NEDOS={nedos}"));
    }

    let mut energies_rel_ev = Vec::with_capacity(nedos);
    let mut dos_up = Vec::with_capacity(nedos);
    let mut dos_down = Vec::with_capacity(nedos);
    let mut integrated_dos = Vec::with_capacity(nedos);
    let mut spin_polarized = false;

    for line in &lines[6..6 + nedos] {
        let vals: Vec<f64> = line
            .split_whitespace()
            .filter_map(|t| t.parse::<f64>().ok())
            .collect();
        if vals.len() >= 5 {
            spin_polarized = true;
            energies_rel_ev.push(vals[0] - fermi_ev);
            dos_up.push(vals[1]);
            dos_down.push(vals[2]);
            integrated_dos.push(vals[3] + vals[4]);
        } else if vals.len() >= 3 {
            energies_rel_ev.push(vals[0] - fermi_ev);
            dos_up.push(vals[1]);
            integrated_dos.push(vals[2]);
        }
    }

    if energies_rel_ev.is_empty() {
        return Err("DOSCAR 未解析到有效态密度数据点".to_string());
    }

    Ok(PbcDosData {
        source: "vasp_doscar".to_string(),
        fermi_ev,
        spin_polarized,
        energies_rel_ev,
        dos_up,
        dos_down,
        integrated_dos,
        orbital_labels: Vec::new(),
        orbital_columns: Vec::new(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PbcBandData {
    pub source: String,
    pub num_kpoints: usize,
    pub num_bands: usize,
    pub num_electrons: f64,
    pub spin_polarized: bool,
    pub kpoints: Vec<[f64; 3]>,
    pub k_distances: Vec<f64>,
    /// `bands[band_idx][k_idx]` in eV (relative to `fermi_ev` if provided)
    pub bands: Vec<Vec<f64>>,
    pub fermi_ev: Option<f64>,
    pub vbm_ev: Option<f64>,
    pub cbm_ev: Option<f64>,
    pub band_gap_ev: Option<f64>,
    pub is_direct_gap: Option<bool>,
}

/// Parse VASP `EIGENVAL` band energies and estimate VBM/CBM/band gap.
pub fn parse_vasp_eigenval(content: &str, fermi_ev: Option<f64>) -> Result<PbcBandData, String> {
    let lines: Vec<&str> = content.lines().collect();
    if lines.len() < 8 {
        return Err("EIGENVAL 文件过短，无法解析".to_string());
    }
    let meta: Vec<f64> = lines[5]
        .split_whitespace()
        .filter_map(|t| t.parse::<f64>().ok())
        .collect();
    if meta.len() < 3 {
        return Err("EIGENVAL 第 6 行格式无效（应包含 NELECT NKPTS NBANDS）".to_string());
    }
    let num_electrons = meta[0];
    let num_kpoints = meta[1].round() as usize;
    let num_bands = meta[2].round() as usize;
    if num_kpoints == 0 || num_bands == 0 {
        return Err("EIGENVAL 中的 k 点数或能带数为 0".to_string());
    }

    let mut kpoints = Vec::with_capacity(num_kpoints);
    let mut k_distances = Vec::with_capacity(num_kpoints);
    let mut bands = vec![vec![0.0; num_kpoints]; num_bands];
    let mut spin_polarized = false;

    let mut vbm: Option<(f64, usize)> = None;
    let mut cbm: Option<(f64, usize)> = None;

    let mut cursor = 6usize;
    let mut parsed_k = 0usize;
    while cursor < lines.len() && parsed_k < num_kpoints {
        while cursor < lines.len() && lines[cursor].trim().is_empty() {
            cursor += 1;
        }
        if cursor >= lines.len() {
            break;
        }
        let kp: Vec<f64> = lines[cursor]
            .split_whitespace()
            .filter_map(|t| t.parse::<f64>().ok())
            .collect();
        if kp.len() < 3 {
            cursor += 1;
            continue;
        }
        let kvec = [kp[0], kp[1], kp[2]];
        let dist = if let Some(prev) = kpoints.last() {
            let p: &[f64; 3] = prev;
            k_distances.last().copied().unwrap_or(0.0)
                + ((kvec[0] - p[0]).powi(2) + (kvec[1] - p[1]).powi(2) + (kvec[2] - p[2]).powi(2)).sqrt()
        } else {
            0.0
        };
        kpoints.push(kvec);
        k_distances.push(dist);
        cursor += 1;

        for band_row in bands.iter_mut().take(num_bands) {
            if cursor >= lines.len() {
                break;
            }
            let row: Vec<f64> = lines[cursor]
                .split_whitespace()
                .filter_map(|t| t.parse::<f64>().ok())
                .collect();
            if row.len() >= 2 {
                if row.len() >= 5 {
                    spin_polarized = true;
                }
                let e_raw = row[1];
                let e_rel = fermi_ev.map_or(e_raw, |ef| e_raw - ef);
                band_row[parsed_k] = e_rel;
                let occ = if row.len() >= 3 && row.len() < 5 {
                    Some(row[2])
                } else {
                    None
                };
                if let Some(o) = occ {
                    if o >= 0.5 {
                        if vbm.is_none_or(|(best, _)| e_rel > best) {
                            vbm = Some((e_rel, parsed_k));
                        }
                    } else if cbm.is_none_or(|(best, _)| e_rel < best) {
                        cbm = Some((e_rel, parsed_k));
                    }
                } else if let Some(ef) = fermi_ev {
                    if e_raw <= ef {
                        if vbm.is_none_or(|(best, _)| e_rel > best) {
                            vbm = Some((e_rel, parsed_k));
                        }
                    } else if cbm.is_none_or(|(best, _)| e_rel < best) {
                        cbm = Some((e_rel, parsed_k));
                    }
                }
            }
            cursor += 1;
        }
        parsed_k += 1;
    }

    if parsed_k == 0 {
        return Err("EIGENVAL 未解析到有效 k 点数据".to_string());
    }
    for b in &mut bands {
        b.truncate(parsed_k);
    }
    let (vbm_ev, cbm_ev, band_gap_ev, is_direct_gap) = match (vbm, cbm) {
        (Some((v, vk)), Some((c, ck))) => (Some(v), Some(c), Some((c - v).max(0.0)), Some(vk == ck)),
        _ => (None, None, None, None),
    };

    Ok(PbcBandData {
        source: "vasp_eigenval".to_string(),
        num_kpoints: parsed_k,
        num_bands,
        num_electrons,
        spin_polarized,
        kpoints,
        k_distances,
        bands,
        fermi_ev,
        vbm_ev,
        cbm_ev,
        band_gap_ev,
        is_direct_gap,
    })
}

/// Parse CP2K `.pdos` projected density of states file (converting Ha -> eV).
pub fn parse_cp2k_pdos(content: &str) -> Result<PbcDosData, String> {
    let mut fermi_ha = 0.0f64;
    let mut orbital_labels: Vec<String> = Vec::new();
    let mut energies_rel_ev: Vec<f64> = Vec::new();
    let mut dos_up: Vec<f64> = Vec::new();
    let mut orbital_columns: Vec<Vec<f64>> = Vec::new();

    for line in content.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if t.starts_with('#') {
            if let Some(idx) = t.find("E(Fermi)") {
                let tail = &t[idx + "E(Fermi)".len()..];
                for tok in tail.split(|c: char| c == '=' || c.is_whitespace()) {
                    if let Ok(v) = tok.parse::<f64>() {
                        fermi_ha = v;
                        break;
                    }
                }
            }
            if t.contains("Eigenvalue") && t.contains("Occupation") {
                let cols: Vec<&str> = t.split_whitespace().collect();
                if let Some(occ_pos) = cols.iter().position(|c| c.eq_ignore_ascii_case("Occupation")) {
                    orbital_labels = cols[occ_pos + 1..].iter().map(|s| s.to_string()).collect();
                    orbital_columns = vec![Vec::new(); orbital_labels.len()];
                }
            }
            continue;
        }

        let vals: Vec<f64> = t
            .split_whitespace()
            .filter_map(|tok| tok.parse::<f64>().ok())
            .collect();
        if vals.len() >= 4 {
            let e_rel_ev = (vals[1] - fermi_ha) * HA_TO_EV;
            let pdos_vals = &vals[3..];
            let sum: f64 = pdos_vals.iter().sum();
            energies_rel_ev.push(e_rel_ev);
            dos_up.push(sum);
            for (ci, col) in orbital_columns.iter_mut().enumerate() {
                col.push(pdos_vals.get(ci).copied().unwrap_or(0.0));
            }
        }
    }

    if energies_rel_ev.is_empty() {
        return Err("CP2K .pdos 未解析到有效能级/态密度行".to_string());
    }

    Ok(PbcDosData {
        source: "cp2k_pdos".to_string(),
        fermi_ev: fermi_ha * HA_TO_EV,
        spin_polarized: false,
        energies_rel_ev,
        dos_up,
        dos_down: Vec::new(),
        integrated_dos: Vec::new(),
        orbital_labels,
        orbital_columns,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::unit_cell_vectors;

    #[test]
    fn test_pbc_symmetry_supercell_vasp_cp2k() {
        let vectors = unit_cell_vectors(5.0, 5.0, 5.0, 90.0, 90.0, 90.0);
        let cell = UnitCell {
            a: 5.0,
            b: 5.0,
            c: 5.0,
            alpha: 90.0,
            beta: 90.0,
            gamma: 90.0,
            vectors,
            space_group: Some("P21".to_string()),
            source: "cif".to_string(),
        };

        let op1 = parse_cif_symop("x, y, z").unwrap();
        let op2 = parse_cif_symop("-x, y+1/2, -z").unwrap();
        let expanded = expand_cif_symmetry(&[("C".to_string(), [0.25, 0.1, 0.25])], &cell, &[op1, op2], 1e-3);
        assert_eq!(expanded.len(), 2);
        assert!((expanded[1].y - 3.0).abs() < 1e-3);

        // Origin deduplication test
        let origin_exp = expand_cif_symmetry(&[("Na".to_string(), [0.0, 0.0, 0.0])], &cell, &[op1, parse_cif_symop("-x, -y, -z").unwrap()], 1e-3);
        assert_eq!(origin_exp.len(), 1);

        // Supercell 2x2x1
        let sc = build_supercell(&expanded, &cell, 2, 2, 1).unwrap();
        assert_eq!(sc.atoms.len(), 8);
        assert!((sc.unit_cell.a - 10.0).abs() < 1e-6);
        assert!((sc.unit_cell.b - 10.0).abs() < 1e-6);
        assert!(build_supercell(&expanded, &cell, 6, 1, 1).is_err());

        // VASP DOSCAR
        let doscar = "\
  2  2  1  0
 0.100E+01 0.500E-09 0.500E-09 0.500E-09 0.500E-15
 1.000E+01
 CAR
 Si test
   10.000  -10.000    3    2.000    1.000
   -2.000   0.100   0.100
    0.000   0.500   0.600
    2.000   1.200   1.800
";
        let dos = parse_vasp_doscar(doscar).unwrap();
        assert_eq!(dos.energies_rel_ev.len(), 3);
        assert!((dos.fermi_ev - 2.0).abs() < 1e-6);
        assert!((dos.energies_rel_ev[1] - (-2.0)).abs() < 1e-6);

        // VASP EIGENVAL
        let eigenval = "\
  2  2  1  1
 0.0 0.0 0.0 0.0
 1.0
 CAR
 Si band
  8  2  2
 
  0.0000000E+00  0.0000000E+00  0.0000000E+00  0.5000000E+00
    1     -1.500000   1.000000
    2      1.200000   0.000000
 
  0.5000000E+00  0.0000000E+00  0.0000000E+00  0.5000000E+00
    1     -1.200000   1.000000
    2      0.800000   0.000000
";
        let band = parse_vasp_eigenval(eigenval, Some(0.0)).unwrap();
        assert_eq!(band.num_kpoints, 2);
        assert_eq!(band.num_bands, 2);
        assert!((band.band_gap_ev.unwrap() - 2.0).abs() < 1e-6);
        assert_eq!(band.is_direct_gap, Some(true));

        // CP2K .pdos
        let pdos = "\
# Projected DOS for atomic kind C at iteration step i = 0, E(Fermi) = 0.100000 a.u.
#     MO Eigenvalue [a.u.] Occupation s p d
       1       0.000000    2.000000    0.30    0.70    0.00
       2       0.200000    0.000000    0.10    0.80    0.10
";
        let cpdos = parse_cp2k_pdos(pdos).unwrap();
        assert_eq!(cpdos.orbital_labels, vec!["s", "p", "d"]);
        assert_eq!(cpdos.energies_rel_ev.len(), 2);
        assert!((cpdos.energies_rel_ev[0] - (-0.1 * HA_TO_EV)).abs() < 1e-4);
        assert!((cpdos.dos_up[0] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_pbc_doscar_spin_polarized_and_errors() {
        let spin_dos = "\
  2  2  1  0
 0.100E+01 0.500E-09 0.500E-09 0.500E-09 0.500E-15
 1.000E+01
 CAR
 Fe spin test
   10.000  -10.000    3    1.500    1.000
   -1.500   0.200   0.150   0.200   0.350
    1.500   0.800   0.400   1.000   0.750
    3.500   0.300   0.250   1.300   1.000
";
        let dos = parse_vasp_doscar(spin_dos).expect("spin DOSCAR must parse");
        assert!(dos.spin_polarized);
        assert_eq!(dos.energies_rel_ev.len(), 3);
        assert!((dos.dos_up[1] - 0.8).abs() < 1e-6);
        assert!((dos.dos_down[1] - 0.4).abs() < 1e-6);

        // Truncated/invalid DOSCAR must fail closed
        assert!(parse_vasp_doscar("not a doscar").is_err());
        assert!(parse_vasp_eigenval("not an eigenval", None).is_err());
        assert!(parse_cp2k_pdos("# empty header only\n").is_err());
    }

    #[test]
    fn test_pbc_singular_cell_and_bad_symop() {
        let flat = UnitCell {
            a: 4.0,
            b: 4.0,
            c: 4.0,
            alpha: 90.0,
            beta: 90.0,
            gamma: 90.0,
            vectors: [[4.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 0.0, 4.0]],
            space_group: None,
            source: "test".into(),
        };
        let atom = Atom3D {
            index: 1,
            symbol: "Si".into(),
            atomic_number: 14,
            x: 0.0,
            y: 0.0,
            z: 0.0,
            color: "#94a3b8".into(),
            covalent_radius: 1.11,
            vdw_radius: 2.1,
            charge: None,
        };
        assert!(build_supercell(std::slice::from_ref(&atom), &flat, 1, 1, 1).is_err());
        let valid_cell = UnitCell {
            vectors: [[4.0, 0.0, 0.0], [0.0, 4.0, 0.0], [0.0, 0.0, 4.0]],
            ..flat
        };
        assert!(build_supercell(&[atom], &valid_cell, 0, 1, 1).is_err());
        assert!(parse_cif_symop("x, y").is_err());
    }
}
