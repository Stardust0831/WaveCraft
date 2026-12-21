use std::io::BufRead;

use super::*;

pub(super) fn parse_wfn_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();
    let mut orbitals = Vec::new();

    let re_atom = cached_re!(r"^\s*([A-Za-z]{1,2})\s+\d+\s+\(CENTRE\s+\d+\)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+CHARGE\s*=\s*([-+]?\d+\.?\d*)");

    let re_mo = cached_re!(r"^\s*MO\s+(\d+)\s+(?:MO\s+[\d.]+\s+)?OCC\s+NO\s*=\s*([-+]?\d+\.?\d*)\s+ORB\.\s*ENERGY\s*=\s*([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)");

    let re_energy = cached_re!(r"TOTAL\s+ENERGY\s*=\s*([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)");

    for line in LossyLines::new(reader) {
        if line.contains("MOL ORBITALS") && line.contains("NUCLEI") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            for i in 0..parts.len() {
                if parts[i] == "NUCLEI" && i > 0 {
                    summary.num_atoms = parts[i - 1].parse().ok();
                } else if parts[i] == "PRIMITIVES" && i > 0 {
                    summary.num_gtfs = parts[i - 1].parse().ok();
                }
            }
        } else if let Some(caps) = re_atom.captures(&line) {
            let sym = &caps[1];
            let x_bohr = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let y_bohr = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let z_bohr = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let x = x_bohr * BOHR_TO_ANGSTROM;
            let y = y_bohr * BOHR_TO_ANGSTROM;
            let z = z_bohr * BOHR_TO_ANGSTROM;
            let mut atom = make_atom(atoms.len() + 1, sym, x, y, z);
            if let Ok(chg) = caps[5].parse::<f64>() {
                atom.charge = Some(chg);
            }
            atoms.push(atom);
        } else if let Some(caps) = re_mo.captures(&line) {
            let idx = caps[1].parse::<usize>().unwrap_or(orbitals.len() + 1);
            let occ = caps[2].parse::<f64>().unwrap_or(0.0);
            let energy_au = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let energy_ev = energy_au * HARTREE_TO_EV;
            let spin_type = if occ > 1.5 { "A+B" } else { "Alpha" };
            orbitals.push(OrbitalInfo {
                index: idx,
                energy_hartree: energy_au,
                energy_ev,
                occupancy: occ,
                spin_type: spin_type.to_string(),
                label: None,
            });
        } else if let Some(caps) = re_energy.captures(&line) {
            summary.total_energy_hartree = caps[1].replace(['d', 'D'], "e").parse::<f64>().ok();
        }
    }

    // Detect UHF split in .wfn (when orbitals drop back in energy from Alpha to Beta)
    if orbitals.iter().all(|o| o.occupancy <= 1.05) && orbitals.len() >= 2 {
        let mut split_idx: Option<usize> = None;
        for i in 1..orbitals.len() {
            if orbitals[i].energy_hartree + 0.5 < orbitals[i - 1].energy_hartree {
                split_idx = Some(i);
                break;
            }
        }
        if let Some(sp) = split_idx {
            for (i, orb) in orbitals.iter_mut().enumerate() {
                orb.spin_type = if i < sp {
                    "Alpha".to_string()
                } else {
                    "Beta".to_string()
                };
            }
            summary.is_unrestricted = Some(true);
            summary.wavefunction_type = Some("UHF/UKS".to_string());
        }
    }

    if !orbitals.is_empty() {
        let total_ele: f64 = orbitals.iter().map(|o| o.occupancy).sum();
        if total_ele > 0.0 {
            summary.num_electrons = Some(total_ele);
        }
        assign_orbital_labels(&mut orbitals);
        enrich_homo_lumo(&mut summary, &orbitals);
    }
    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, orbitals)
}

fn parse_wfx_direct(content: &str) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();

    let extract_tag = |tag: &str| -> Option<String> {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        if let Some(start) = content.find(&open) {
            if let Some(end) = content[start..].find(&close) {
                return Some(content[start + open.len()..start + end].trim().to_string());
            }
        }
        None
    };

    if let Some(t) = extract_tag("Title") {
        summary.title = Some(t);
    }
    if let Some(s) = extract_tag("Number of Nuclei").and_then(|s| s.parse().ok()) {
        summary.num_atoms = Some(s);
    }
    if let Some(s) = extract_tag("Number of Electrons").and_then(|s| s.parse().ok()) {
        summary.num_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Number of Alpha Electrons").and_then(|s| s.parse().ok()) {
        summary.alpha_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Number of Beta Electrons").and_then(|s| s.parse().ok()) {
        summary.beta_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Number of Core Electrons").and_then(|s| s.parse().ok()) {
        summary.core_electrons = Some(s);
    }
    if let Some(s) = extract_tag("Energy = T + Vne + Vee + Vnn").and_then(|s| s.parse().ok()) {
        summary.total_energy_hartree = Some(s);
    } else if let Some(s) = extract_tag("Total Energy").and_then(|s| s.parse().ok()) {
        summary.total_energy_hartree = Some(s);
    }

    let mut names = Vec::new();
    if let Some(n_text) = extract_tag("Nuclear Names") {
        for tok in n_text.split_whitespace() {
            let sym = tok.trim_end_matches(|c: char| c.is_ascii_digit());
            names.push(sym.to_string());
        }
    }

    let mut coords_bohr = Vec::new();
    if let Some(c_text) = extract_tag("Nuclear Cartesian Coordinates") {
        for tok in c_text.split_whitespace() {
            if let Ok(v) = tok.replace(['D', 'd'], "e").parse::<f64>() {
                coords_bohr.push(v);
            }
        }
    }

    let mut atoms = Vec::new();
    let num = names.len().min(coords_bohr.len() / 3);
    for i in 0..num {
        let sym = &names[i];
        let x = coords_bohr[i * 3] * BOHR_TO_ANGSTROM;
        let y = coords_bohr[i * 3 + 1] * BOHR_TO_ANGSTROM;
        let z = coords_bohr[i * 3 + 2] * BOHR_TO_ANGSTROM;
        atoms.push(make_atom(i + 1, sym, x, y, z));
    }

    let mut energies: Vec<f64> = Vec::new();
    if let Some(e_text) = extract_tag("Molecular Orbital Energies") {
        for tok in e_text.split_whitespace() {
            if let Ok(v) = tok.replace(['D', 'd'], "e").parse::<f64>() {
                energies.push(v);
            }
        }
    }
    let mut occs: Vec<f64> = Vec::new();
    if let Some(o_text) = extract_tag("Molecular Orbital Occupation Numbers") {
        for tok in o_text.split_whitespace() {
            if let Ok(v) = tok.replace(['D', 'd'], "e").parse::<f64>() {
                occs.push(v);
            }
        }
    }
    let mut spins: Vec<String> = Vec::new();
    if let Some(s_text) = extract_tag("Molecular Orbital Spin Types") {
        for line in s_text.lines() {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            let lower = t.to_lowercase();
            if lower.contains("alpha") && lower.contains("beta") {
                spins.push("A+B".to_string());
            } else if lower.contains("beta") {
                spins.push("Beta".to_string());
            } else {
                spins.push("Alpha".to_string());
            }
        }
    }

    let mut orbitals = Vec::new();
    for (idx, &eh) in energies.iter().enumerate() {
        let occ = occs.get(idx).copied().unwrap_or(0.0);
        let spin = spins
            .get(idx)
            .cloned()
            .unwrap_or_else(|| if occ > 1.5 { "A+B".to_string() } else { "Alpha".to_string() });
        orbitals.push(OrbitalInfo {
            index: idx + 1,
            energy_hartree: eh,
            energy_ev: eh * HARTREE_TO_EV,
            occupancy: occ,
            spin_type: spin,
            label: None,
        });
    }

    if !orbitals.is_empty() {
        let unrestricted = orbitals.iter().any(|o| o.spin_type == "Beta");
        summary.is_unrestricted = Some(unrestricted);
        summary.wavefunction_type = Some(if unrestricted {
            "UHF/UKS".to_string()
        } else {
            "RHF/RKS".to_string()
        });
        assign_orbital_labels(&mut orbitals);
        enrich_homo_lumo(&mut summary, &orbitals);
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, orbitals)
}

pub(super) fn parse_wfx_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut content = String::new();
    for (line_count, l) in LossyLines::new(reader).enumerate() {
        if l.contains("<Molecular Orbital Primitive Coefficients>") || line_count > 12000 {
            break;
        }
        content.push_str(&l);
        content.push('\n');
    }
    parse_wfx_direct(&content)
}

pub(super) fn parse_molden_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut in_atoms = false;
    let mut is_au = true;
    let mut atoms = Vec::new();

    for line in LossyLines::new(reader) {
        let trimmed = line.trim();
        if trimmed.starts_with("[Atoms]") || trimmed.starts_with("[ATOMS]") {
            in_atoms = true;
            is_au = trimmed.to_uppercase().contains("AU");
            continue;
        }
        if in_atoms {
            if trimmed.starts_with('[') {
                break;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() >= 6 {
                let sym = parts[0];
                let scale = if is_au { BOHR_TO_ANGSTROM } else { 1.0 };
                if let (Ok(x), Ok(y), Ok(z)) = (
                    parts[3].parse::<f64>(),
                    parts[4].parse::<f64>(),
                    parts[5].parse::<f64>(),
                ) {
                    atoms.push(make_atom(atoms.len() + 1, sym, x * scale, y * scale, z * scale));
                }
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}
