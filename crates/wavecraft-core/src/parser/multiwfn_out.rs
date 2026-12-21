use regex::Regex;
use serde::{Deserialize, Serialize};

use super::*;

pub fn parse_wfn_info(output: &str) -> WavefunctionSummary {
    let mut info = WavefunctionSummary::default();

    let cap_f64 = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .trim()
            .parse::<f64>()
            .ok()
    };
    let cap_usize = |pat: &str| -> Option<usize> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .trim()
            .parse::<usize>()
            .ok()
    };
    let cap_str = |pat: &str| -> Option<String> {
        Some(
            Regex::new(pat)
                .ok()?
                .captures(output)?
                .get(1)?
                .as_str()
                .trim()
                .to_string(),
        )
    };

    info.total_energy_hartree = cap_f64(r"(?i)Total energy\s*[:=]\s*([-+\d.Ee]+)");
    info.virial_ratio = cap_f64(r"(?i)Virial ratio\s*[:=]\s*([-+\d.Ee]+)");
    info.num_electrons = cap_f64(r"(?i)Total/Alpha/Beta electrons:\s*([\d.]+)");
    info.alpha_electrons = cap_f64(r"(?i)Total/Alpha/Beta electrons:\s*[\d.]+\s+([\d.]+)");
    info.beta_electrons = cap_f64(r"(?i)Total/Alpha/Beta electrons:\s*[\d.]+\s+[\d.]+\s+([\d.]+)");
    info.num_basis_functions = cap_usize(r"(?i)Basis functions:\s*(\d+)");
    info.num_gtfs = cap_usize(r"(?i)GTFs:\s*(\d+)");
    info.num_atoms = cap_usize(r"(?i)Atoms:\s*(\d+)");
    info.net_charge = cap_f64(r"(?i)Net charge:\s*([-+\d.]+)");
    info.multiplicity = cap_usize(r"(?i)Expected multiplicity:\s*(\d+)");
    info.molecular_weight = cap_f64(r"(?i)Molecule weight:\s*([\d.]+)");
    info.point_group = cap_str(r"(?i)Point group:\s*(\S+)");
    info.formula = cap_str(r"(?i)Formula:\s*(.+?)\s{2,}Total atoms");
    if info.formula.is_none() {
        info.formula = cap_str(r"(?i)Formula:\s*(\S+(?:\s+\S+)*)");
    }
    info.title = cap_str(r"(?i)Title line of this file:\s*(.+)");

    if let Some(caps) = cached_re!(r"(?i)Orbitals from\s+(\d+)\s+to\s+(\d+)\s+are occupied")
        .captures(output)
    {
        info.occ_start = caps[1].parse().ok();
        info.occ_end = caps[2].parse().ok();
    } else if let Some(caps) = cached_re!(r"(?i)Orbitals from\s+\d+\s+to\s+\d+\s+are alpha,\s*from\s+(\d+)\s+to\s+(\d+)\s+are occupied")
    .captures(output)
    {
        info.occ_start = caps[1].parse().ok();
        info.occ_end = caps[2].parse().ok();
    }

    if let Some(c) = cap_usize(r"(?i)total inner-core electrons:\s*(\d+)")
        .or_else(|| cap_usize(r"(?i)represents\s+(\d+)\s+inner-core electrons"))
    {
        info.core_electrons = Some(c);
    }

    let lower_out = output.to_lowercase();
    if lower_out.contains("unrestricted single-determinant") {
        info.wavefunction_type = Some("UHF/UKS".to_string());
        info.is_unrestricted = Some(true);
    } else if lower_out.contains("restricted single-determinant") {
        info.wavefunction_type = Some("RHF/RKS".to_string());
        info.is_unrestricted = Some(false);
    } else if lower_out.contains("restricted open-shell") {
        info.wavefunction_type = Some("ROHF/ROKS".to_string());
        info.is_unrestricted = Some(true);
    }

    info
}


#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinePoint {
    pub x_angstrom: f64,
    pub y_angstrom: f64,
    pub z_angstrom: f64,
    pub dist_angstrom: f64,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FuzzyLiEntry {
    pub index: usize,
    pub element: String,
    pub localization_index: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FuzzyResult {
    pub li_entries: Vec<FuzzyLiEntry>,
    pub di_matrix: Vec<Vec<f64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MultipoleResult {
    pub dipole_debye: Option<f64>,
    pub dipole_xyz_debye: Option<[f64; 3]>,
    pub spatial_extent_r2: Option<f64>,
    pub quadrupole_xx_yy_zz: Option<[f64; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FuzzyFragmentDipole {
    pub num_electrons: Option<f64>,
    pub net_charge: Option<f64>,
    pub dipole_debye: Option<f64>,
    pub dipole_xyz_debye: Option<[f64; 3]>,
    pub dipole_xyz_au: Option<[f64; 3]>,
    pub spatial_extent_r2: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CdftAtomEntry {
    pub index: usize,
    pub element: String,
    pub f_minus: Option<f64>,
    pub f_plus: Option<f64>,
    pub f_zero: Option<f64>,
    pub dual_descriptor: Option<f64>,
}

pub fn parse_line_txt(content: &str) -> Vec<LinePoint> {
    let mut pts = Vec::new();
    let mut origin: Option<[f64; 3]> = None;
    for line in content.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 5 {
            if let (Ok(xb), Ok(yb), Ok(zb), Ok(db), Ok(val)) = (
                parts[0].parse::<f64>(),
                parts[1].parse::<f64>(),
                parts[2].parse::<f64>(),
                parts[3].parse::<f64>(),
                parts[4].parse::<f64>(),
            ) {
                let _ = origin.get_or_insert([xb, yb, zb]);
                pts.push(LinePoint {
                    x_angstrom: xb * BOHR_TO_ANGSTROM,
                    y_angstrom: yb * BOHR_TO_ANGSTROM,
                    z_angstrom: zb * BOHR_TO_ANGSTROM,
                    dist_angstrom: db * BOHR_TO_ANGSTROM,
                    value: val,
                });
                continue;
            }
        }
        if parts.len() >= 4 {
            if let (Ok(xb), Ok(yb), Ok(zb), Ok(val)) = (
                parts[0].parse::<f64>(),
                parts[1].parse::<f64>(),
                parts[2].parse::<f64>(),
                parts[3].parse::<f64>(),
            ) {
                let o = origin.get_or_insert([xb, yb, zb]);
                let dist_b = ((xb - o[0]).powi(2) + (yb - o[1]).powi(2) + (zb - o[2]).powi(2)).sqrt();
                pts.push(LinePoint {
                    x_angstrom: xb * BOHR_TO_ANGSTROM,
                    y_angstrom: yb * BOHR_TO_ANGSTROM,
                    z_angstrom: zb * BOHR_TO_ANGSTROM,
                    dist_angstrom: dist_b * BOHR_TO_ANGSTROM,
                    value: val,
                });
            }
        }
    }
    if pts.len() > 400 {
        let step = (pts.len() / 350).max(1);
        pts = pts.into_iter().step_by(step).collect();
    }
    pts
}

pub fn parse_fuzzy_lidi(output: &str) -> FuzzyResult {
    let mut res = FuzzyResult::default();
    if let Some(idx) = output.find("Localization index:") {
        let slice = &output[idx..];
        let mut end = slice.find("Total delocalization").unwrap_or(slice.len().min(1500));
        while end > 0 && !slice.is_char_boundary(end) {
            end -= 1;
        }
        let re = cached_re!(r"(\d+)\(([A-Za-z]+)\s*\):\s*([-+\d.]+)");
        for caps in re.captures_iter(&slice[..end]) {
            if let (Ok(i), Ok(v)) = (caps[1].parse::<usize>(), caps[3].parse::<f64>()) {
                res.li_entries.push(FuzzyLiEntry {
                    index: i,
                    element: caps[2].trim().to_string(),
                    localization_index: v,
                });
            }
        }
    }
    if let Some(idx) = output.find("Total delocalization index matrix") {
        let slice = &output[idx..];
        for line in slice.lines().skip(2) {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 2 && parts[0].parse::<usize>().is_ok() {
                let row: Vec<f64> = parts[1..]
                    .iter()
                    .filter_map(|s| s.parse::<f64>().ok())
                    .collect();
                if !row.is_empty() {
                    res.di_matrix.push(row);
                }
            } else if !res.di_matrix.is_empty() && line.trim().is_empty() {
                break;
            }
        }
    }
    res
}

pub fn parse_multipole(output: &str) -> MultipoleResult {
    let mut res = MultipoleResult::default();
    if let Some(caps) = cached_re!(r"(?i)Dipole moment \(Debye\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)")
    .captures(output)
    {
        if let (Ok(x), Ok(y), Ok(z)) = (
            caps[1].parse::<f64>(),
            caps[2].parse::<f64>(),
            caps[3].parse::<f64>(),
        ) {
            res.dipole_xyz_debye = Some([x, y, z]);
        }
    }
    if let Some(caps) = cached_re!(r"(?i)Magnitude of dipole moment:\s*[-+\d.]+\s*a\.u\.\s*([-+\d.]+)\s*Debye")
        .captures(output)
    {
        res.dipole_debye = caps[1].parse::<f64>().ok();
    } else if let Some(caps) = cached_re!(r"(?i)Norm of dipole moment:\s*[-+\d.]+\s*a\.u\.\s*([-+\d.]+)\s*Debye")
        .captures(output)
    {
        res.dipole_debye = caps[1].parse::<f64>().ok();
    }
    if let Some(caps) = cached_re!(r"(?i)Electronic spatial extent\s*<R\^2>:\s*([-+\d.Ee]+)")
        .captures(output)
    {
        res.spatial_extent_r2 = caps[1].parse::<f64>().ok();
    }
    // Parse Standard Cartesian Quadrupole XX, YY, ZZ
    let mut in_std_quad = false;
    let (mut qxx, mut qyy, mut qzz) = (None, None, None);
    let re_xx = cached_re!(r"(?i)\bXX=\s*([-+\d.Ee]+)");
    let re_yy = cached_re!(r"(?i)\bYY=\s*([-+\d.Ee]+)");
    let re_zz = cached_re!(r"(?i)\bZZ=\s*([-+\d.Ee]+)");
    for line in output.lines() {
        let t = line.trim();
        if t.contains("Quadrupole moments (Standard Cartesian form)") {
            in_std_quad = true;
            continue;
        }
        if in_std_quad {
            if (t.contains("Traceless") || t.contains("Octopole") || t.is_empty())
                && qxx.is_some()
                && qyy.is_some()
                && qzz.is_some()
            {
                break;
            }
            if qxx.is_none() {
                if let Some(c) = re_xx.captures(t) {
                    qxx = c[1].parse::<f64>().ok();
                }
            }
            if qyy.is_none() {
                if let Some(c) = re_yy.captures(t) {
                    qyy = c[1].parse::<f64>().ok();
                }
            }
            if qzz.is_none() {
                if let Some(c) = re_zz.captures(t) {
                    qzz = c[1].parse::<f64>().ok();
                }
            }
        }
    }
    if let (Some(xx), Some(yy), Some(zz)) = (qxx, qyy, qzz) {
        res.quadrupole_xx_yy_zz = Some([xx, yy, zz]);
    }
    res
}

/// Parse the fragment summary printed by Multiwfn Menu 15 -> -5 -> 2 -> 1.
pub fn parse_fuzzy_fragment_multipole(stdout: &str) -> FuzzyFragmentDipole {
    let mut res = FuzzyFragmentDipole::default();
    let tail = stdout
        .find("Molecular dipole and multipole moments")
        .map(|i| &stdout[i..])
        .unwrap_or(stdout);

    if let Some(c) = cached_re!(r"(?i)Total number of electrons:\s*([-+\d.Ee]+)\s+Net charge:\s*([-+\d.Ee]+)")
    .captures(tail)
    {
        res.num_electrons = c[1].parse().ok();
        res.net_charge = c[2].parse().ok();
    }
    if let Some(c) = cached_re!(r"(?i)Molecular dipole moment \(a\.u\.\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)")
    .captures(tail)
    {
        if let (Ok(x), Ok(y), Ok(z)) = (c[1].parse(), c[2].parse(), c[3].parse()) {
            res.dipole_xyz_au = Some([x, y, z]);
        }
    }
    if let Some(c) = cached_re!(r"(?i)Molecular dipole moment \(Debye\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)")
    .captures(tail)
    {
        if let (Ok(x), Ok(y), Ok(z)) = (c[1].parse::<f64>(), c[2].parse::<f64>(), c[3].parse::<f64>()) {
            res.dipole_xyz_debye = Some([x, y, z]);
            res.dipole_debye = Some((x * x + y * y + z * z).sqrt());
        }
    }
    if let Some(c) = cached_re!(r"(?i)Magnitude of molecular dipole moment \(a\.u\.&Debye\):\s*[-+\d.Ee]+\s+([-+\d.Ee]+)")
    .captures(tail)
    {
        if let Ok(mag) = c[1].parse::<f64>() {
            res.dipole_debye = Some(mag);
        }
    }
    if let Some(c) =
        cached_re!(r"(?i)Molecular electronic spatial extent\s*<r\^2>:\s*([-+\d.Ee]+)")
            .captures(tail)
    {
        res.spatial_extent_r2 = c[1].parse().ok();
    }
    res
}

pub fn parse_cdft_fukui(output: &str) -> Vec<CdftAtomEntry> {
    let mut entries = Vec::new();
    let re = cached_re!(r"^\s*(\d+)\(([A-Za-z]+)\s*\)\s+([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)\s+([-+\d.]+)");
    for line in output.lines() {
        if let Some(caps) = re.captures(line) {
            if let Ok(idx) = caps[1].parse::<usize>() {
                entries.push(CdftAtomEntry {
                    index: idx,
                    element: caps[2].trim().to_string(),
                    f_minus: caps[3].parse::<f64>().ok(),
                    f_plus: caps[4].parse::<f64>().ok(),
                    f_zero: caps[5].parse::<f64>().ok(),
                    dual_descriptor: caps[6].parse::<f64>().ok(),
                });
            }
        }
    }
    entries
}

pub fn parse_orbitals(output: &str) -> Vec<OrbitalInfo> {
    // 1. Restricted format (Multiwfn 3.8):
    //    Orb:    13 Ene(au/eV):  -0.296447   -8.0667 Occ: 2.000000 Type:A+B
    let re_restricted = cached_re!(r"Orb:\s*(\d+)\s+Ene\(au/eV\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+Occ:\s*([-+\d.Ee]+)\s+Type:\s*(\S+)");

    // 2. Unrestricted format (Multiwfn 3.8):
    //    5          E(au/eV):    -0.11244      -3.0597 Occ: 1.000000 Typ: A
    //   25 (     4) E(au/eV):    -0.39259     -10.6828 Occ: 1.000000 Typ: B
    let re_unrestricted = cached_re!(r"(?m)^\s*(\d+)\s*(?:\(\s*\d+\s*\))?\s+E(?:ne)?\(au/eV\):\s*([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+Occ:\s*([-+\d.Ee]+)\s+Typ(?:e)?:\s*(\S+)");

    let normalize_spin = |raw_spin: &str| -> String {
        match raw_spin.trim().to_uppercase().as_str() {
            "A" | "ALPHA" => "Alpha".to_string(),
            "B" | "BETA" => "Beta".to_string(),
            "A+B" | "AB" | "ALPHA+BETA" => "A+B".to_string(),
            other => other.to_string(),
        }
    };

    let mut raw: Vec<OrbitalInfo> = Vec::new();
    for caps in re_restricted.captures_iter(output) {
        let index = caps[1].parse::<usize>().unwrap_or(0);
        let energy_hartree = caps[2].parse::<f64>().unwrap_or(0.0);
        let energy_ev = caps[3].parse::<f64>().unwrap_or(0.0);
        let occupancy = caps[4].parse::<f64>().unwrap_or(0.0);
        let spin_type = normalize_spin(&caps[5]);
        if index > 0 {
            raw.push(OrbitalInfo {
                index,
                energy_hartree,
                energy_ev,
                occupancy,
                spin_type,
                label: None,
            });
        }
    }

    if raw.is_empty() {
        for caps in re_unrestricted.captures_iter(output) {
            let index = caps[1].parse::<usize>().unwrap_or(0);
            let energy_hartree = caps[2].parse::<f64>().unwrap_or(0.0);
            let energy_ev = caps[3].parse::<f64>().unwrap_or(0.0);
            let occupancy = caps[4].parse::<f64>().unwrap_or(0.0);
            let spin_type = normalize_spin(&caps[5]);
            if index > 0 {
                raw.push(OrbitalInfo {
                    index,
                    energy_hartree,
                    energy_ev,
                    occupancy,
                    spin_type,
                    label: None,
                });
            }
        }
    }

    // Deduplicate by index + spin_type
    let mut dedup: Vec<OrbitalInfo> = Vec::new();
    for item in raw {
        if !dedup
            .iter()
            .any(|x| x.index == item.index && x.spin_type == item.spin_type)
        {
            dedup.push(item);
        }
    }

    assign_orbital_labels(&mut dedup);
    dedup
}

pub fn parse_charges(output: &str) -> Vec<ChargeEntry> {
    let patterns = [
        cached_re!(r"(?i)Atom\s+(\d+)\(([A-Za-z]+)\s*\).*?Net charge:\s*([-+\d.]+)"),
        cached_re!(r"(?i)Atom\s+(\d+)\(([A-Za-z]+)\s*\).*?Atomic charge:\s*([-+\d.]+)"),
        cached_re!(r"(?m)^\s*Atom\s+(\d+)\(([A-Za-z]+)\s*\):\s+([-+\d.]+)"),
        cached_re!(r"(?i)(?:Hirshfeld|ADCH|CM5|CHELPG|MK|RESP|MBIS|Becke|Gasteiger|AIM)\s+(?:atomic\s+)?charge\s+of\s+atom\s+(\d+)\(([A-Za-z]+)\s*\)\s+is\s+([-+\d.]+)"),
        cached_re!(r"(?m)^\s*(\d+)\(([A-Za-z]+)\s*\)\s+([-+\d.]+)\s*$"),
        // Multiwfn 2026.12+ AM1-BCC / ABCG2 summary table:
        //   1(C )   11   -0.153443   0.267900   0.114457
        cached_re!(r"(?m)^\s*(\d+)\(([A-Za-z]+)\s*\)\s+\d+\s+[-+\d.]+\s+[-+\d.]+\s+([-+\d.]+)\s*$"),
        cached_re!(r"(?m)^\s*(\d+)\s+([A-Za-z]{1,3})\s+([-+\d.]+)\s*$"),
    ];

    for pat in &patterns {
        let mut found: BTreeMap<usize, ChargeEntry> = BTreeMap::new();
        for caps in pat.captures_iter(output) {
            if let (Ok(idx), Ok(val)) = (caps[1].parse::<usize>(), caps[3].parse::<f64>()) {
                if val.abs() <= 50.0 {
                    found.insert(
                        idx,
                        ChargeEntry {
                            index: idx,
                            element: caps[2].trim().to_string(),
                            charge: val,
                        },
                    );
                }
            }
        }
        if !found.is_empty() {
            return found.into_values().collect();
        }
    }
    Vec::new()
}

pub fn parse_chg_file(content: &str) -> Vec<ChargeEntry> {
    let mut res = Vec::new();
    for (i, line) in content.lines().enumerate() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 5 {
            // Standard Multiwfn .chg format: Elem X Y Z Charge
            if let Ok(chg) = parts[4].parse::<f64>() {
                res.push(ChargeEntry {
                    index: i + 1,
                    element: parts[0].to_string(),
                    charge: chg,
                });
                continue;
            }
        }
        if parts.len() >= 3 {
            if let (Ok(idx), Ok(chg)) = (parts[0].parse::<usize>(), parts[2].parse::<f64>()) {
                res.push(ChargeEntry {
                    index: idx,
                    element: parts[1].to_string(),
                    charge: chg,
                });
            }
        }
    }
    res
}

pub fn parse_bond_orders(output: &str) -> Vec<BondOrderEntry> {
    let mut entries = Vec::new();

    // Multiwfn standard & Laplacian (LBO):
    //   #    1:         1(C )    2(H )    0.93327430
    //   #    1:    1(C )    2(H ):  0.826834
    let re1 = cached_re!(r"#\s*\d+:\s*(\d+)\(([A-Za-z]+)\s*\)\s+(\d+)\(([A-Za-z]+)\s*\):?\s+([-+\d.]+)");
    for caps in re1.captures_iter(output) {
        if let (Ok(a1), Ok(a2), Ok(bo)) = (
            caps[1].parse::<usize>(),
            caps[3].parse::<usize>(),
            caps[5].parse::<f64>(),
        ) {
            entries.push(BondOrderEntry {
                atom1_index: a1,
                atom2_index: a2,
                atom1: format!("{}({})", a1, caps[2].trim()),
                atom2: format!("{}({})", a2, caps[4].trim()),
                bond_order: bo,
            });
        }
    }

    if entries.is_empty() {
        // Multiwfn IBSI (Menu 9 -> 10):
        //    1(C )    2(H )  Dist:  1.0903   Int(dg_pair): 0.45052   IBSI: 0.66878
        let re_ibsi = cached_re!(r"(?m)^\s*(\d+)\(([A-Za-z]+)\s*\)\s+(\d+)\(([A-Za-z]+)\s*\)\s+Dist:\s*[-+\d.]+\s+Int\([^)]*\):\s*[-+\d.]+\s+IBSI:\s*([-+\d.]+)");
        for caps in re_ibsi.captures_iter(output) {
            if let (Ok(a1), Ok(a2), Ok(bo)) = (
                caps[1].parse::<usize>(),
                caps[3].parse::<usize>(),
                caps[5].parse::<f64>(),
            ) {
                entries.push(BondOrderEntry {
                    atom1_index: a1,
                    atom2_index: a2,
                    atom1: format!("{}({})", a1, caps[2].trim()),
                    atom2: format!("{}({})", a2, caps[4].trim()),
                    bond_order: bo,
                });
            }
        }
    }

    if entries.is_empty() {
        let re2 = cached_re!(r"(?i)bond order\s+between\s+atom\s+(\d+)\s+and\s+(\d+).*?:\s*([-+\d.]+)");
        for caps in re2.captures_iter(output) {
            if let (Ok(a1), Ok(a2), Ok(bo)) = (
                caps[1].parse::<usize>(),
                caps[2].parse::<usize>(),
                caps[3].parse::<f64>(),
            ) {
                entries.push(BondOrderEntry {
                    atom1_index: a1,
                    atom2_index: a2,
                    atom1: format!("Atom {a1}"),
                    atom2: format!("Atom {a2}"),
                    bond_order: bo,
                });
            }
        }
    }

    entries.sort_by(|a, b| {
        b.bond_order
            .partial_cmp(&a.bond_order)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    entries
}

pub fn parse_orbital_composition(output: &str) -> Vec<OrbitalCompositionEntry> {
    let mut items = Vec::new();
    // Matches lines like: " Atom     1(C ) :    52.34 %   s: 12.3%   p: 40.0%" or "   1(C ) :   52.34%"
    let re = cached_re!(r"(?m)^\s*(?:Atom\s+)?(\d+)\(([A-Za-z]+)\s*\)\s*[: ]\s*([\d.]+)\s*%");
    for caps in re.captures_iter(output) {
        if let (Ok(idx), Ok(pct)) = (caps[1].parse::<usize>(), caps[3].parse::<f64>()) {
            items.push(OrbitalCompositionEntry {
                atom_index: idx,
                element: caps[2].trim().to_string(),
                percentage: pct,
                s_pct: None,
                p_pct: None,
                d_pct: None,
            });
        }
    }
    items.sort_by(|a, b| {
        b.percentage
            .partial_cmp(&a.percentage)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    items
}

pub fn parse_critical_points(
    output: &str,
    cps_txt: Option<&str>,
    cpprop_txt: Option<&str>,
) -> Vec<CriticalPoint> {
    let mut cps = Vec::new();
    let label_for = |code: i32| -> &'static str {
        match code {
            1 => "(3,-3) 核临界点 NCP",
            2 => "(3,-1) 键临界点 BCP",
            3 => "(3,+1) 环临界点 RCP",
            4 => "(3,+3) 笼临界点 CCP",
            _ => "临界点 CP",
        }
    };

    if let Some(txt) = cps_txt {
        for line in txt.lines().skip(1) {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 5 {
                if let (Ok(idx), Ok(xb), Ok(yb), Ok(zb), Ok(code)) = (
                    parts[0].parse::<usize>(),
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                    parts[4].parse::<i32>(),
                ) {
                    cps.push(CriticalPoint {
                        index: idx,
                        cp_type_code: code,
                        cp_type_label: label_for(code).to_string(),
                        x: xb * BOHR_TO_ANGSTROM,
                        y: yb * BOHR_TO_ANGSTROM,
                        z: zb * BOHR_TO_ANGSTROM,
                        rho: None,
                        laplacian: None,
                        elf: None,
                    });
                }
            }
        }
    }

    if let Some(prop_txt) = cpprop_txt {
        // Parse density, Laplacian & ELF per CP from *CPprop.txt line-by-line.
        // Header format in Multiwfn 3.8: " ----------------   CP     1,     Type (3,-3)   ----------------"
        let re_cp_hdr = cached_re!(r"CP\s+(\d+)\s*,\s*Type\s*\(");
        let re_rho = cached_re!(r"Density of all electrons:\s*([-+\d.Ee]+)");
        let re_lap = cached_re!(r"Laplacian of electron density:\s*([-+\d.Ee]+)");
        let re_elf = cached_re!(r"Electron localization function \(ELF\):\s*([-+\d.Ee]+)");
        let mut current_idx: Option<usize> = None;
        for raw_line in prop_txt.lines() {
            let line = raw_line.trim_end_matches('\r');
            if let Some(caps) = re_cp_hdr.captures(line) {
                current_idx = caps[1].parse::<usize>().ok();
                continue;
            }
            let Some(idx) = current_idx else {
                continue;
            };
            if let Some(caps) = re_rho.captures(line) {
                if let (Ok(val), Some(cp)) =
                    (caps[1].parse::<f64>(), cps.iter_mut().find(|c| c.index == idx))
                {
                    cp.rho = Some(val);
                }
            } else if let Some(caps) = re_lap.captures(line) {
                if let (Ok(val), Some(cp)) =
                    (caps[1].parse::<f64>(), cps.iter_mut().find(|c| c.index == idx))
                {
                    cp.laplacian = Some(val);
                }
            } else if let Some(caps) = re_elf.captures(line) {
                if let (Ok(val), Some(cp)) =
                    (caps[1].parse::<f64>(), cps.iter_mut().find(|c| c.index == idx))
                {
                    cp.elf = Some(val);
                }
            }
        }
    }

    if cps.is_empty() {
        let re = cached_re!(r"(?i)CP\s*#?\s*(\d+).*?([-+\d.Ee]+)\s+([-+\d.Ee]+)\s+([-+\d.Ee]+)");
        for caps in re.captures_iter(output) {
            if let (Ok(idx), Ok(x), Ok(y), Ok(z)) = (
                caps[1].parse::<usize>(),
                caps[2].parse::<f64>(),
                caps[3].parse::<f64>(),
                caps[4].parse::<f64>(),
            ) {
                cps.push(CriticalPoint {
                    index: idx,
                    cp_type_code: 2,
                    cp_type_label: label_for(2).to_string(),
                    x: x * BOHR_TO_ANGSTROM,
                    y: y * BOHR_TO_ANGSTROM,
                    z: z * BOHR_TO_ANGSTROM,
                    rho: None,
                    laplacian: None,
                    elf: None,
                });
            }
        }
    }

    cps
}

fn downsample_2d_grid(
    mut pts: Vec<NciPoint>,
    max_points: usize,
    is_igm_format: bool,
) -> Vec<NciPoint> {
    if max_points == 0 || pts.len() <= max_points {
        return pts;
    }

    let x_min = -0.08_f64;
    let x_span = 0.16_f64;
    let y_max = pts
        .iter()
        .filter(|p| p.sign_lambda2_rho.abs() <= 0.05)
        .map(|p| p.rdg)
        .fold(0.0_f64, f64::max)
        .max(if is_igm_format { 0.02 } else { 0.50 });
    // Use linear vertical binning for normal plotting ranges so NCI/RDG/IRI/IGMH have 100% uniform
    // vertical density with zero horizontal banding; fall back to rational mapping only for extreme outliers.
    let use_linear_y = !is_igm_format || y_max <= 0.30;
    let y_linear_cap = if is_igm_format {
        y_max
    } else {
        pts.iter()
            .map(|p| p.rdg)
            .fold(y_max, f64::max)
            .clamp(0.50, 5.0)
    };
    let y_pivot = 0.08_f64;

    let target = max_points as f64;
    let mut nx = ((target * 8.0).sqrt() * 1.18).round().clamp(40.0, 520.0) as usize;
    let mut ny = ((target * 8.0).sqrt() * 0.85).round().clamp(30.0, 380.0) as usize;

    for _ in 0..6 {
        let mut seen = vec![false; nx * ny];
        let mut out = Vec::with_capacity(max_points.min(pts.len()));
        for p in &pts {
            let ux = ((p.sign_lambda2_rho - x_min) / x_span).clamp(0.0, 0.999_999);
            let y_pos = p.rdg.max(0.0);
            let uy = if use_linear_y {
                (y_pos / y_linear_cap).clamp(0.0, 0.999_999)
            } else {
                (y_pos / (y_pos + y_pivot)).clamp(0.0, 0.999_999)
            };
            let bx = (ux * nx as f64) as usize;
            let by = (uy * ny as f64) as usize;
            let idx = by * nx + bx;
            if !seen[idx] {
                seen[idx] = true;
                out.push(p.clone());
            }
        }
        if out.len() <= max_points {
            return out;
        }
        let scale = ((max_points as f64 / out.len() as f64).sqrt() * 0.94).min(0.88);
        let next_nx = ((nx as f64 * scale).floor() as usize).max(16);
        let next_ny = ((ny as f64 * scale).floor() as usize).max(12);
        if next_nx == nx && next_ny == ny {
            out.truncate(max_points);
            return out;
        }
        nx = next_nx;
        ny = next_ny;
        pts = out;
    }

    pts.truncate(max_points);
    pts
}

fn downsample_2d_grid_xy(
    mut pts: Vec<(f64, f64)>,
    max_points: usize,
    is_igm_format: bool,
) -> Vec<(f64, f64)> {
    if max_points == 0 || pts.len() <= max_points {
        return pts;
    }

    let x_min = -0.08_f64;
    let x_span = 0.16_f64;
    let y_max = pts
        .iter()
        .filter(|(x, _)| x.abs() <= 0.05)
        .map(|(_, y)| *y)
        .fold(0.0_f64, f64::max)
        .max(if is_igm_format { 0.02 } else { 0.50 });
    let use_linear_y = !is_igm_format || y_max <= 0.30;
    let y_linear_cap = if is_igm_format {
        y_max
    } else {
        pts.iter()
            .map(|(_, y)| *y)
            .fold(y_max, f64::max)
            .clamp(0.50, 5.0)
    };
    let y_pivot = 0.08_f64;

    let target = max_points as f64;
    let mut nx = ((target * 8.0).sqrt() * 1.18).round().clamp(40.0, 1000.0) as usize;
    let mut ny = ((target * 8.0).sqrt() * 0.85).round().clamp(30.0, 720.0) as usize;

    for _ in 0..6 {
        let mut seen = vec![false; nx * ny];
        let mut out = Vec::with_capacity(max_points.min(pts.len()));
        for &(x, y) in &pts {
            let ux = ((x - x_min) / x_span).clamp(0.0, 0.999_999);
            let y_pos = y.max(0.0);
            let uy = if use_linear_y {
                (y_pos / y_linear_cap).clamp(0.0, 0.999_999)
            } else {
                (y_pos / (y_pos + y_pivot)).clamp(0.0, 0.999_999)
            };
            let bx = (ux * nx as f64) as usize;
            let by = (uy * ny as f64) as usize;
            let idx = by * nx + bx;
            if !seen[idx] {
                seen[idx] = true;
                out.push((x, y));
            }
        }
        if out.len() <= max_points {
            return out;
        }
        let scale = ((max_points as f64 / out.len() as f64).sqrt() * 0.94).min(0.88);
        let next_nx = ((nx as f64 * scale).floor() as usize).max(16);
        let next_ny = ((ny as f64 * scale).floor() as usize).max(12);
        if next_nx == nx && next_ny == ny {
            out.truncate(max_points);
            return out;
        }
        nx = next_nx;
        ny = next_ny;
        pts = out;
    }

    pts.truncate(max_points);
    pts
}

pub struct PackedNciResult {
    pub points: Vec<NciPoint>,
    pub packed_xy: Vec<f32>,
    pub raw_count: usize,
    pub is_intra: bool,
}

/// High-density single-pass parser returning both JSON-friendly `NciPoint`s and an ultra-HD
/// interleaved `[x0, y0, x1, y1, ...]` `f32` buffer (up to `max_packed_points`, e.g. 120,000)
/// for publication-grade HiDPI Canvas/GPU scatter rendering with ~99.5-100% 2D silhouette recall.
pub fn parse_nci_points_packed(
    content: &str,
    max_json_points: usize,
    max_packed_points: usize,
) -> PackedNciResult {
    let mut pts = Vec::new();
    let mut igm_raw: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut has_inter = false;
    let mut is_igm_format = false;

    for line in content.lines() {
        let mut it = line.split_whitespace();
        let Some(s0) = it.next() else { continue };
        let Some(s1) = it.next() else { continue };
        let Some(s2) = it.next() else { continue };
        let Some(s3) = it.next() else { continue };
        if let Some(s4) = it.next() {
            if let (Ok(x), Ok(y), Ok(z), Ok(sign_rho), Ok(rdg)) = (
                s0.parse::<f64>(),
                s1.parse::<f64>(),
                s2.parse::<f64>(),
                s3.parse::<f64>(),
                s4.parse::<f64>(),
            ) {
                if rdg.is_finite()
                    && sign_rho.is_finite()
                    && sign_rho.abs() <= 0.08
                    && (0.0..=5.0).contains(&rdg)
                {
                    pts.push(NciPoint {
                        x: x * BOHR_TO_ANGSTROM,
                        y: y * BOHR_TO_ANGSTROM,
                        z: z * BOHR_TO_ANGSTROM,
                        sign_lambda2_rho: sign_rho,
                        rdg,
                        dg_intra: None,
                        dg_total: None,
                    });
                }
            }
        } else if let (Ok(dg_inter), Ok(dg_intra), Ok(dg_total), Ok(sign_rho)) = (
            s0.parse::<f64>(),
            s1.parse::<f64>(),
            s2.parse::<f64>(),
            s3.parse::<f64>(),
        ) {
            is_igm_format = true;
            if dg_inter.is_finite()
                && dg_intra.is_finite()
                && dg_total.is_finite()
                && sign_rho.is_finite()
                && sign_rho.abs() <= 0.08
            {
                if dg_inter > 1e-6 {
                    has_inter = true;
                    igm_raw.push((dg_inter, dg_intra, dg_total, sign_rho));
                } else if !has_inter && (dg_intra > 1e-6 || dg_total > 1e-6) {
                    igm_raw.push((dg_inter, dg_intra, dg_total, sign_rho));
                }
            }
        }
    }

    let is_intra = is_igm_format && !has_inter;
    if is_igm_format {
        pts.clear();
        pts.reserve(igm_raw.len());
        for (dg_inter, dg_intra, dg_total, sign_rho) in igm_raw {
            let y_val = if has_inter {
                if dg_inter <= 1e-6 {
                    continue;
                }
                dg_inter
            } else if dg_intra > 1e-6 {
                dg_intra
            } else if dg_total > 1e-6 {
                dg_total
            } else {
                continue;
            };
            pts.push(NciPoint {
                x: 0.0,
                y: 0.0,
                z: 0.0,
                sign_lambda2_rho: sign_rho,
                rdg: y_val,
                dg_intra: Some(dg_intra),
                dg_total: Some(dg_total),
            });
        }
    }

    let raw_count = pts.len();
    let packed_xy = if max_packed_points > 0 {
        let xy_all: Vec<(f64, f64)> = pts.iter().map(|p| (p.sign_lambda2_rho, p.rdg)).collect();
        let xy_packed = downsample_2d_grid_xy(xy_all, max_packed_points, is_igm_format);
        let mut buf = Vec::with_capacity(xy_packed.len() * 2);
        for (x, y) in xy_packed {
            buf.push(x as f32);
            buf.push(y as f32);
        }
        buf
    } else {
        Vec::new()
    };

    let points = if pts.len() > max_json_points && max_json_points > 0 {
        downsample_2d_grid(pts, max_json_points, is_igm_format)
    } else {
        pts
    };

    PackedNciResult {
        points,
        packed_xy,
        raw_count,
        is_intra,
    }
}

pub fn parse_nci_points(content: &str, max_points: usize) -> Vec<NciPoint> {
    parse_nci_points_packed(content, max_points, 0).points
}

/// Lossless 100% raw-point parser for on-demand full-fidelity scatter rendering (identical to gnuplot).
/// Returns interleaved little-endian `[x0, y0, x1, y1, ...]` `f32` pairs without any subsampling,
/// plus a flag indicating whether intramolecular (`dg_intra`) fallback was used.
pub fn parse_nci_points_raw_xy(content: &str) -> (Vec<f32>, bool) {
    let mut xy_5col: Vec<f32> = Vec::new();
    let mut igm_raw: Vec<(f32, f32, f32, f32)> = Vec::new();
    let mut has_inter = false;
    let mut is_igm_format = false;

    for line in content.lines() {
        let mut it = line.split_whitespace();
        let Some(s0) = it.next() else { continue };
        let Some(s1) = it.next() else { continue };
        let Some(s2) = it.next() else { continue };
        let Some(s3) = it.next() else { continue };
        if let Some(s4) = it.next() {
            if let (Ok(sign_rho), Ok(rdg)) = (s3.parse::<f64>(), s4.parse::<f64>()) {
                if rdg.is_finite()
                    && sign_rho.is_finite()
                    && sign_rho.abs() <= 0.08
                    && (0.0..=5.0).contains(&rdg)
                {
                    xy_5col.push(sign_rho as f32);
                    xy_5col.push(rdg as f32);
                }
            }
        } else if let (Ok(dg_inter), Ok(dg_intra), Ok(dg_total), Ok(sign_rho)) = (
            s0.parse::<f64>(),
            s1.parse::<f64>(),
            s2.parse::<f64>(),
            s3.parse::<f64>(),
        ) {
            is_igm_format = true;
            if dg_inter.is_finite()
                && dg_intra.is_finite()
                && dg_total.is_finite()
                && sign_rho.is_finite()
                && sign_rho.abs() <= 0.08
            {
                if dg_inter > 1e-6 {
                    has_inter = true;
                    igm_raw.push((
                        dg_inter as f32,
                        dg_intra as f32,
                        dg_total as f32,
                        sign_rho as f32,
                    ));
                } else if !has_inter && (dg_intra > 1e-6 || dg_total > 1e-6) {
                    igm_raw.push((
                        dg_inter as f32,
                        dg_intra as f32,
                        dg_total as f32,
                        sign_rho as f32,
                    ));
                }
            }
        }
    }

    if !is_igm_format {
        return (xy_5col, false);
    }

    let is_intra = !has_inter;
    let mut out = Vec::with_capacity(igm_raw.len() * 2);
    for (dg_inter, dg_intra, dg_total, sign_rho) in igm_raw {
        let y_val = if has_inter {
            if dg_inter <= 1e-6 {
                continue;
            }
            dg_inter
        } else if dg_intra > 1e-6 {
            dg_intra
        } else if dg_total > 1e-6 {
            dg_total
        } else {
            continue;
        };
        out.push(sign_rho);
        out.push(y_val);
    }
    (out, is_intra)
}

pub fn parse_aromaticity(output: &str) -> AromaticityResult {
    let mut res = AromaticityResult::default();
    let nics_re = cached_re!(r"(?i)NICS(?:\(\d+\))?(?:_ZZ)?\s*[:=]\s*([-+\d.]+)");
    for caps in nics_re.captures_iter(output) {
        if let Ok(v) = caps[1].parse::<f64>() {
            res.nics_values.push(v);
        }
    }
    let cap_one = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .parse::<f64>()
            .ok()
    };
    res.flu = cap_one(r"(?i)FLU(?:-pi)?\s*(?:value\s+is|[:=])\s*([-+\d.Ee]+)");
    res.homa = cap_one(r"(?i)HOMA[cr]?\s*(?:value\s+is|(?:value|index)?\s*[:=])\s*([-+\d.Ee]+)");
    res.bird = cap_one(r"(?i)Bird\s+(?:aromaticity\s+)?index\s*(?:is|[:=])\s*([-+\d.Ee]+)");
    res.mci = cap_one(r"(?i)(?:The\s+multicenter\s+bond\s+order|MCI)\s*(?:is|[:=])\s*([-+\d.Ee]+)");
    res.pdi = cap_one(r"(?i)PDI\s*(?:value\s+is|[:=])\s*([-+\d.Ee]+)");
    res.shannon_index =
        cap_one(r"(?i)Shannon\s+aromaticity\s+index\s*(?:is|[:=])\s*([-+\d.Ee]+)");
    res
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AtomDeviation {
    pub atom_index: usize,
    pub element: String,
    pub deviation_angstrom: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PlanarityResult {
    pub mpp_angstrom: Option<f64>,
    pub sdp_angstrom: Option<f64>,
    pub max_positive_angstrom: Option<f64>,
    pub max_negative_angstrom: Option<f64>,
    pub plane_equation: Option<[f64; 4]>,
    pub atom_deviations: Vec<AtomDeviation>,
}

pub fn parse_mpp_planarity(stdout: &str) -> PlanarityResult {
    let mut res = PlanarityResult::default();
    let re_mpp = cached_re!(r"Molecular planarity parameter \(MPP\) is\s+([-+\d.]+)");
    let re_sdp = cached_re!(r"Span of deviation from plane \(SDP\) is\s+([-+\d.]+)");
    let re_pos = cached_re!(r"Maximal positive deviation.*?:\s+([-+\d.]+)");
    let re_neg = cached_re!(r"Maximal negative deviation.*?:\s+([-+\d.]+)");
    let re_plane = cached_re!(r"Plane equation:\s*A=\s*([-+\d.Ee]+)\s+B=\s*([-+\d.Ee]+)\s+C=\s*([-+\d.Ee]+)\s+D=\s*([-+\d.Ee]+)");
    let re_atom = cached_re!(r"Deviation of atom\s+(\d+)\(\s*([A-Za-z]+)\s*\)\s+to the plane:\s+([-+\d.]+)");

    if let Some(c) = re_plane.captures(stdout) {
        if let (Ok(a), Ok(b), Ok(cc), Ok(d)) = (
            c[1].parse::<f64>(),
            c[2].parse::<f64>(),
            c[3].parse::<f64>(),
            c[4].parse::<f64>(),
        ) {
            res.plane_equation = Some([a, b, cc, d]);
        }
    }
    if let Some(c) = re_mpp.captures(stdout) {
        res.mpp_angstrom = c[1].parse().ok();
    }
    if let Some(c) = re_sdp.captures(stdout) {
        res.sdp_angstrom = c[1].parse().ok();
    }
    if let Some(c) = re_pos.captures(stdout) {
        res.max_positive_angstrom = c[1].parse().ok();
    }
    if let Some(c) = re_neg.captures(stdout) {
        res.max_negative_angstrom = c[1].parse().ok();
    }
    for cap in re_atom.captures_iter(stdout) {
        if let (Ok(idx), Ok(dev)) = (cap[1].parse::<usize>(), cap[3].parse::<f64>()) {
            res.atom_deviations.push(AtomDeviation {
                atom_index: idx,
                element: cap[2].trim().to_string(),
                deviation_angstrom: dev,
            });
        }
    }
    res
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct EspSurfaceResult {
    pub volume_angstrom3: Option<f64>,
    pub density_g_cm3: Option<f64>,
    pub vs_min_kcal: Option<f64>,
    pub vs_max_kcal: Option<f64>,
    pub overall_area_angstrom2: Option<f64>,
    pub positive_area_angstrom2: Option<f64>,
    pub negative_area_angstrom2: Option<f64>,
    #[serde(default)]
    pub overall_avg_kcal: Option<f64>,
    #[serde(default)]
    pub positive_avg_kcal: Option<f64>,
    #[serde(default)]
    pub negative_avg_kcal: Option<f64>,
    pub sigma2_tot_kcal2: Option<f64>,
    pub sigma2_pos_kcal2: Option<f64>,
    pub sigma2_neg_kcal2: Option<f64>,
    pub balance_nu: Option<f64>,
    #[serde(default)]
    pub sigma2_nu_product_kcal2: Option<f64>,
    pub internal_charge_sep_pi_kcal: Option<f64>,
    pub mpi_ev: Option<f64>,
    pub mpi_kcal: Option<f64>,
    #[serde(default)]
    pub nonpolar_area_angstrom2: Option<f64>,
    pub nonpolar_area_pct: Option<f64>,
    #[serde(default)]
    pub polar_area_angstrom2: Option<f64>,
    pub polar_area_pct: Option<f64>,
    #[serde(default)]
    pub overall_skewness: Option<f64>,
    #[serde(default)]
    pub positive_skewness: Option<f64>,
    #[serde(default)]
    pub negative_skewness: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EspHistogramBin {
    pub begin_kcal: f64,
    pub end_kcal: f64,
    pub center_kcal: f64,
    pub area_angstrom2: Option<f64>,
    pub count: usize,
    pub pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EspSurfaceExtremum {
    pub index: usize,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub value_kcal: f64,
}

fn cap_f64_re(re: &Regex, text: &str) -> Option<f64> {
    re.captures(text)?.get(1)?.as_str().parse::<f64>().ok()
}

pub fn parse_esp_surface(stdout: &str) -> EspSurfaceResult {
    EspSurfaceResult {
        volume_angstrom3: cap_f64_re(
            cached_re!(r"Volume:\s+[-+\d.]+\s+Bohr\^3\s+\(\s*([-+\d.]+)\s+Angstrom\^3\)"),
            stdout,
        ),
        density_g_cm3: cap_f64_re(
            cached_re!(r"Estimated density according to mass and volume.*?:\s+([-+\d.]+)"),
            stdout,
        ),
        vs_min_kcal: cap_f64_re(cached_re!(r"Minimal value:\s+([-+\d.]+)\s+kcal/mol"), stdout),
        vs_max_kcal: cap_f64_re(cached_re!(r"Maximal value:\s+([-+\d.]+)\s+kcal/mol"), stdout),
        overall_area_angstrom2: cap_f64_re(
            cached_re!(
                r"Overall surface area:\s+[-+\d.]+\s+Bohr\^2\s+\(\s*([-+\d.]+)\s+Angstrom\^2\)"
            ),
            stdout,
        ),
        positive_area_angstrom2: cap_f64_re(
            cached_re!(
                r"Positive surface area:\s+[-+\d.]+\s+Bohr\^2\s+\(\s*([-+\d.]+)\s+Angstrom\^2\)"
            ),
            stdout,
        ),
        negative_area_angstrom2: cap_f64_re(
            cached_re!(
                r"Negative surface area:\s+[-+\d.]+\s+Bohr\^2\s+\(\s*([-+\d.]+)\s+Angstrom\^2\)"
            ),
            stdout,
        ),
        overall_avg_kcal: cap_f64_re(
            cached_re!(r"Overall average value:\s+[-+\d.]+\s+a\.u\.\s+\(\s*([-+\d.]+)\s+kcal/mol\)"),
            stdout,
        ),
        positive_avg_kcal: cap_f64_re(
            cached_re!(
                r"Positive average value:\s+[-+\d.]+\s+a\.u\.\s+\(\s*([-+\d.]+)\s+kcal/mol\)"
            ),
            stdout,
        ),
        negative_avg_kcal: cap_f64_re(
            cached_re!(
                r"Negative average value:\s+[-+\d.]+\s+a\.u\.\s+\(\s*([-+\d.]+)\s+kcal/mol\)"
            ),
            stdout,
        ),
        sigma2_tot_kcal2: cap_f64_re(
            cached_re!(
                r"Overall variance \(sigma\^2_tot\):\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)"
            ),
            stdout,
        ),
        sigma2_pos_kcal2: cap_f64_re(
            cached_re!(
                r"Positive variance:\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)"
            ),
            stdout,
        ),
        sigma2_neg_kcal2: cap_f64_re(
            cached_re!(
                r"Negative variance:\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)"
            ),
            stdout,
        ),
        balance_nu: cap_f64_re(cached_re!(r"Balance of charges \(nu\):\s+([-+\d.]+)"), stdout),
        sigma2_nu_product_kcal2: cap_f64_re(
            cached_re!(
                r"Product of sigma\^2_tot and nu:\s+[-+\d.]+\s+a\.u\.\^2\s+\(\s*([-+\d.]+)\s+\(kcal/mol\)\^2\)"
            ),
            stdout,
        ),
        internal_charge_sep_pi_kcal: cap_f64_re(
            cached_re!(
                r"Internal charge separation \(Pi\):\s+[-+\d.]+\s+a\.u\.\s+\(\s*([-+\d.]+)\s+kcal/mol\)"
            ),
            stdout,
        ),
        mpi_ev: cap_f64_re(
            cached_re!(r"Molecular polarity index \(MPI\):\s+([-+\d.]+)\s+eV"),
            stdout,
        ),
        mpi_kcal: cap_f64_re(
            cached_re!(
                r"Molecular polarity index \(MPI\):\s+[-+\d.]+\s+eV\s+\(\s*([-+\d.]+)\s+kcal/mol\)"
            ),
            stdout,
        ),
        nonpolar_area_angstrom2: cap_f64_re(
            cached_re!(r"Nonpolar surface area.*?:\s+([-+\d.]+)\s+Angstrom\^2"),
            stdout,
        ),
        nonpolar_area_pct: cap_f64_re(
            cached_re!(r"Nonpolar surface area.*?Angstrom\^2\s+\(\s*([-+\d.]+)\s*%\)"),
            stdout,
        ),
        polar_area_angstrom2: cap_f64_re(
            cached_re!(r"Polar surface area.*?:\s+([-+\d.]+)\s+Angstrom\^2"),
            stdout,
        ),
        polar_area_pct: cap_f64_re(
            cached_re!(r"Polar surface area.*?Angstrom\^2\s+\(\s*([-+\d.]+)\s*%\)"),
            stdout,
        ),
        overall_skewness: cap_f64_re(cached_re!(r"Overall skewness:\s+([-+\d.Ee]+)"), stdout),
        positive_skewness: cap_f64_re(cached_re!(r"Positive skewness:\s+([-+\d.Ee]+)"), stdout),
        negative_skewness: cap_f64_re(cached_re!(r"Negative skewness:\s+([-+\d.Ee]+)"), stdout),
    }
}

/// Parse Multiwfn's `surfarea.txt` table (`Begin End Center Area %`).
pub fn parse_esp_surfarea_txt(text: &str) -> Vec<EspHistogramBin> {
    let mut bins = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() != 5 {
            continue;
        }
        let (Ok(begin), Ok(end), Ok(center), Ok(area), Ok(pct)) = (
            cols[0].parse::<f64>(),
            cols[1].parse::<f64>(),
            cols[2].parse::<f64>(),
            cols[3].parse::<f64>(),
            cols[4].parse::<f64>(),
        ) else {
            continue;
        };
        if begin.is_finite() && end.is_finite() && center.is_finite() && pct.is_finite() {
            bins.push(EspHistogramBin {
                begin_kcal: begin,
                end_kcal: end,
                center_kcal: center,
                area_angstrom2: if area.is_finite() { Some(area) } else { None },
                count: 0,
                pct,
            });
        }
    }
    bins
}

/// Stream a Multiwfn `vtx.pdb` file (hundreds of thousands of `HETATM` surface vertices,
/// B-factor column 61-66 = ESP in kcal/mol) into an area-% histogram in constant memory.
pub fn compute_esp_histogram_from_vtx_pdb<R: std::io::BufRead>(
    reader: R,
    bin_width: f64,
    x_min: f64,
    x_max: f64,
) -> (Vec<EspHistogramBin>, usize, f64, f64) {
    let bw = if bin_width.is_finite() && bin_width >= 0.5 {
        bin_width.min(25.0)
    } else {
        5.0
    };
    let (lo, hi) = if x_min.is_finite() && x_max.is_finite() && x_max > x_min {
        (x_min, x_max)
    } else {
        (-35.0, 35.0)
    };
    let n_bins = (((hi - lo) / bw).ceil() as usize).clamp(1, 200);
    let mut counts = vec![0usize; n_bins];
    let mut total = 0usize;
    let mut in_range = 0usize;
    let mut vmin = f64::INFINITY;
    let mut vmax = f64::NEG_INFINITY;

    for line in LossyLines::new(reader) {
        if !line.starts_with("HETATM") || line.len() < 66 {
            continue;
        }
        let Some(slice) = line.get(60..66) else {
            continue;
        };
        let Ok(val) = slice.trim().parse::<f64>() else {
            continue;
        };
        if !val.is_finite() {
            continue;
        }
        total += 1;
        if val < vmin {
            vmin = val;
        }
        if val > vmax {
            vmax = val;
        }
        if val >= lo && val <= hi {
            let idx = (((val - lo) / bw).floor() as usize).min(n_bins - 1);
            counts[idx] += 1;
            in_range += 1;
        }
    }

    let denom = if in_range > 0 { in_range as f64 } else { 1.0 };
    let bins = (0..n_bins)
        .map(|i| {
            let begin = lo + i as f64 * bw;
            let end = (begin + bw).min(hi);
            EspHistogramBin {
                begin_kcal: begin,
                end_kcal: end,
                center_kcal: 0.5 * (begin + end),
                area_angstrom2: None,
                count: counts[i],
                pct: (counts[i] as f64 / denom) * 100.0,
            }
        })
        .collect();

    if total == 0 {
        (bins, 0, 0.0, 0.0)
    } else {
        (bins, total, vmin, vmax)
    }
}

/// Parse local surface ESP extrema from Multiwfn `surfanalysis.pdb`
/// (`name C` = positive maxima, `name O` = negative minima, B-factor = kcal/mol).
pub fn parse_esp_extrema_from_pdb(text: &str) -> Vec<EspSurfaceExtremum> {
    let mut extrema = Vec::new();
    for line in text.lines() {
        if !(line.starts_with("HETATM") || line.starts_with("ATOM  ")) || line.len() < 54 {
            continue;
        }
        let atom_name = line.get(12..16).unwrap_or("").trim();
        let kind = match atom_name {
            "C" => "max",
            "O" => "min",
            _ => continue,
        };
        let (Ok(x), Ok(y), Ok(z)) = (
            line.get(30..38).unwrap_or("").trim().parse::<f64>(),
            line.get(38..46).unwrap_or("").trim().parse::<f64>(),
            line.get(46..54).unwrap_or("").trim().parse::<f64>(),
        ) else {
            continue;
        };
        let value_kcal = line
            .get(60..66)
            .and_then(|s| s.trim().parse::<f64>().ok())
            .unwrap_or(0.0);
        if x.is_finite() && y.is_finite() && z.is_finite() && value_kcal.is_finite() {
            extrema.push(EspSurfaceExtremum {
                index: extrema.len() + 1,
                kind: kind.to_string(),
                x,
                y,
                z,
                value_kcal,
            });
        }
    }
    extrema
}

/// Options for generating a portable, universal VMD ESP surface rendering script.
#[derive(Debug, Clone)]
pub struct VmdEspOptions<'a> {
    pub prefix: &'a str,
    pub isovalue: f64,
    pub color_low_au: f64,
    pub color_high_au: f64,
    pub color_method: &'a str,
    pub material: &'a str,
    pub opacity: f64,
    pub resolution: u32,
    pub show_extrema: bool,
    pub mol_pdb: Option<&'a str>,
    pub density_cub: Option<&'a str>,
    pub totesp_cub: Option<&'a str>,
    pub surfanalysis_pdb: Option<&'a str>,
}

/// Generate a portable, relative-path VMD BWR EdgyGlass ESP rendering script (zero hardcoded paths).
pub fn generate_vmd_esp_tcl(
    prefix: &str,
    isovalue: f64,
    color_low_au: f64,
    color_high_au: f64,
) -> String {
    generate_vmd_esp_tcl_with_files(prefix, isovalue, color_low_au, color_high_au, None, None, None, None)
}

fn sanitize_tcl_filename(name: &str) -> String {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name);
    base.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Generate a portable, relative-path VMD BWR EdgyGlass ESP rendering script using actual discovered basenames.
#[allow(clippy::too_many_arguments)]
pub fn generate_vmd_esp_tcl_with_files(
    prefix: &str,
    isovalue: f64,
    color_low_au: f64,
    color_high_au: f64,
    mol_pdb: Option<&str>,
    density_cub: Option<&str>,
    totesp_cub: Option<&str>,
    surfanalysis_pdb: Option<&str>,
) -> String {
    generate_vmd_esp_tcl_with_options(&VmdEspOptions {
        prefix,
        isovalue,
        color_low_au,
        color_high_au,
        color_method: "BWR",
        material: "EdgyGlass",
        opacity: 0.70,
        resolution: 1600,
        show_extrema: true,
        mol_pdb,
        density_cub,
        totesp_cub,
        surfanalysis_pdb,
    })
}

/// Generate a portable, universal VMD ESP rendering script with customizable color scale, material,
/// opacity, resolution, and extrema toggle (zero hardcoded machine paths).
pub fn generate_vmd_esp_tcl_with_options(opts: &VmdEspOptions<'_>) -> String {
    let safe_prefix = sanitize_tcl_filename(opts.prefix);
    let p = if safe_prefix.is_empty() { "mol" } else { &safe_prefix };
    let mol_file = opts
        .mol_pdb
        .map(sanitize_tcl_filename)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{p}_mol.pdb"));
    let dens_file = opts
        .density_cub
        .map(sanitize_tcl_filename)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{p}_density.cub"));
    let esp_file = opts
        .totesp_cub
        .map(sanitize_tcl_filename)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{p}_totesp.cub"));
    let ext_file = opts
        .surfanalysis_pdb
        .map(sanitize_tcl_filename)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{p}_surfanalysis.pdb"));

    let color_method = match opts.color_method.trim().to_ascii_uppercase().as_str() {
        "BWR" => "BWR",
        "BGR" => "BGR",
        "RWB" => "RWB",
        "RGB" => "RGB",
        "BLW" | "BLK" | "BLKW" => "BlkW",
        "VIRIDIS" => "Viridis",
        _ => "BWR",
    };
    let material = match opts.material.trim() {
        "EdgyGlass" | "Glossy" | "Transparent" | "AOShiny" | "Diffuse" | "Glass1" => {
            opts.material.trim()
        }
        _ => "EdgyGlass",
    };
    let opacity = opts.opacity.clamp(0.10, 1.00);
    let res = opts.resolution.clamp(800, 3840);
    let iso = opts.isovalue.clamp(0.0001, 1.0);
    let (lo, hi) = if opts.color_low_au.is_finite()
        && opts.color_high_au.is_finite()
        && opts.color_high_au > opts.color_low_au
    {
        (opts.color_low_au, opts.color_high_au)
    } else {
        (-0.042, 0.028)
    };

    let extrema_block = if opts.show_extrema {
        format!(
            r#"
mol new {ext_file}
set exid [molinfo top]
mol modstyle 0 $exid VDW 0.07 20
mol modselect 0 $exid {{name C}}
mol modcolor 0 $exid colorid 32
mol addrep $exid
mol modstyle 1 $exid VDW 0.07 20
mol modselect 1 $exid {{name O}}
mol modcolor 1 $exid colorid 21
"#
        )
    } else {
        String::new()
    };

    let material_block = if material == "EdgyGlass" {
        format!(
            r#"material change transparency EdgyGlass 1.0
material change specular EdgyGlass 0.15
material change shininess EdgyGlass 0.95
material change opacity EdgyGlass {opacity:.2}
material change outlinewidth EdgyGlass 0.9
material change outline EdgyGlass 0
"#
        )
    } else {
        format!("material change opacity {material} {opacity:.2}\n")
    };

    format!(
        r#"# WaveCraft Universal Portable VMD ESP Surface Script (Relative Paths Only)
# Usage: vmd -dispdev win -e {p}_draw_ESP.tcl
color scale method {color_method}
color Display Background white
axes location Off
display depthcue off
display rendermode GLSL
light 2 on
light 3 on

{material_block}mol new {mol_file}
mol modstyle 0 top CPK 1.0 0.3 22 0

mol new {dens_file}
mol addfile {esp_file}
set cubid [molinfo top]
mol addrep $cubid
mol modstyle 0 $cubid Isosurface {iso:.4} 0 0 0 1 1
mol modmaterial 0 $cubid {material}
mol modcolor 0 $cubid Volume 1
mol scaleminmax $cubid 0 {lo:.4} {hi:.4}
{extrema_block}
display projection Orthographic
display resetview
scale by 1.25
display resize {res} {res}
# Optional Tachyon offline render (requires tachyon on PATH):
# render Tachyon {p}_esp.bmp "tachyon" -aasamples 12 %s -format BMP -o {p}_esp.bmp
"#
    )
}
