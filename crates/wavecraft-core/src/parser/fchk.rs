use std::io::BufRead;

use super::*;

pub(super) fn parse_fchk_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atomic_numbers: Vec<u8> = Vec::new();
    let mut nuclear_charges: Vec<f64> = Vec::new();
    let mut coords_bohr: Vec<f64> = Vec::new();
    let mut alpha_energies: Vec<f64> = Vec::new();
    let mut beta_energies: Vec<f64> = Vec::new();

    let mut lines = LossyLines::new(reader);
    if let Some(first) = lines.next() {
        let t = first.trim();
        if !t.is_empty() {
            summary.title = Some(t.to_string());
        }
    }

    while let Some(line) = lines.next() {
        if line.starts_with("Number of atoms") {
            summary.num_atoms = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Charge ") {
            summary.net_charge = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Multiplicity ") {
            summary.multiplicity = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of electrons ") {
            summary.num_electrons = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of alpha electrons ") {
            summary.alpha_electrons = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of beta electrons ") {
            summary.beta_electrons = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Number of basis functions ") {
            summary.num_basis_functions = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Total Energy ") {
            summary.total_energy_hartree = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Virial Ratio ") {
            summary.virial_ratio = line.split_whitespace().last().and_then(|s| s.parse().ok());
        } else if line.starts_with("Atomic numbers ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while atomic_numbers.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = atomic_numbers.len();
                    for tok in l.split_whitespace() {
                        if let Ok(z) = tok.parse::<u8>() {
                            atomic_numbers.push(z);
                        }
                    }
                    if atomic_numbers.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Nuclear charges ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while nuclear_charges.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = nuclear_charges.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            if v.is_finite() {
                                nuclear_charges.push(v);
                            }
                        }
                    }
                    if nuclear_charges.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Current cartesian coordinates ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while coords_bohr.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = coords_bohr.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            coords_bohr.push(if v.is_finite() { v } else { 0.0 });
                        }
                    }
                    if coords_bohr.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Alpha Orbital Energies ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while alpha_energies.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = alpha_energies.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            if v.is_finite() {
                                alpha_energies.push(v);
                            }
                        }
                    }
                    if alpha_energies.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Beta Orbital Energies ") {
            let count: usize = line
                .split_whitespace()
                .last()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0)
                .min(MAX_STREAM_ARRAY_ITEMS);
            while beta_energies.len() < count {
                if let Some(l) = lines.next() {
                    let prev_len = beta_energies.len();
                    for tok in l.split_whitespace() {
                        if let Ok(v) = tok.parse::<f64>() {
                            if v.is_finite() {
                                beta_energies.push(v);
                            }
                        }
                    }
                    if beta_energies.len() == prev_len {
                        break;
                    }
                } else {
                    break;
                }
            }
        } else if line.starts_with("Alpha MO coefficients")
            || line.starts_with("Beta MO coefficients")
            || line.starts_with("Total SCF Density")
        {
            // Fast early-exit right before the multi-GB MO coefficient / density matrices!
            // In Gaussian .fchk, both Alpha and Beta Orbital Energies precede Alpha MO coefficients.
            if !atomic_numbers.is_empty() && coords_bohr.len() >= atomic_numbers.len() * 3 {
                break;
            }
        }
    }

    let mut atoms = Vec::new();
    let num = atomic_numbers.len().min(coords_bohr.len() / 3);
    for i in 0..num {
        let z = atomic_numbers[i];
        let sym = atomic_symbol(z);
        let x = coords_bohr[i * 3] * BOHR_TO_ANGSTROM;
        let y = coords_bohr[i * 3 + 1] * BOHR_TO_ANGSTROM;
        let z_coord = coords_bohr[i * 3 + 2] * BOHR_TO_ANGSTROM;
        atoms.push(make_atom(i + 1, sym, x, y, z_coord));
    }

    // Detect ECP inner-core electrons when Nuclear charges < Atomic numbers
    if atomic_numbers.len() == nuclear_charges.len() && !atomic_numbers.is_empty() {
        let sum_z: f64 = atomic_numbers.iter().map(|&z| z as f64).sum();
        let sum_q: f64 = nuclear_charges.iter().sum();
        let diff = (sum_z - sum_q).round();
        if diff >= 1.0 {
            summary.core_electrons = Some(diff as usize);
        }
    }

    let n_alpha = summary.alpha_electrons.unwrap_or(0.0).round() as usize;
    let n_beta = summary.beta_electrons.unwrap_or(n_alpha as f64).round() as usize;
    let is_unrestricted = !beta_energies.is_empty()
        || n_alpha != n_beta
        || summary.multiplicity.unwrap_or(1) > 1;
    summary.is_unrestricted = Some(is_unrestricted);
    if summary.wavefunction_type.is_none() && !alpha_energies.is_empty() {
        summary.wavefunction_type = Some(if is_unrestricted {
            "UHF/UKS".to_string()
        } else {
            "RHF/RKS".to_string()
        });
    }

    let mut orbitals = Vec::new();
    if !alpha_energies.is_empty() {
        if is_unrestricted {
            for (idx, &eh) in alpha_energies.iter().enumerate() {
                let orb_num = idx + 1;
                let e_ev = eh * HARTREE_TO_EV;
                let occ = if orb_num <= n_alpha { 1.0 } else { 0.0 };
                let label = tag_spin_orbital_label(orb_num, n_alpha, "α");
                orbitals.push(OrbitalInfo {
                    index: orb_num,
                    energy_hartree: eh,
                    energy_ev: e_ev,
                    occupancy: occ,
                    spin_type: "Alpha".to_string(),
                    label,
                });
            }
            let beta_src = if !beta_energies.is_empty() {
                &beta_energies
            } else {
                &alpha_energies
            };
            let offset = alpha_energies.len();
            for (idx, &eh) in beta_src.iter().enumerate() {
                let local_num = idx + 1;
                let global_num = offset + local_num;
                let e_ev = eh * HARTREE_TO_EV;
                let occ = if local_num <= n_beta { 1.0 } else { 0.0 };
                let label = tag_spin_orbital_label(local_num, n_beta, "β");
                orbitals.push(OrbitalInfo {
                    index: global_num,
                    energy_hartree: eh,
                    energy_ev: e_ev,
                    occupancy: occ,
                    spin_type: "Beta".to_string(),
                    label,
                });
            }
        } else {
            for (idx, &eh) in alpha_energies.iter().enumerate() {
                let orb_num = idx + 1;
                let e_ev = eh * HARTREE_TO_EV;
                let occ = if orb_num <= n_alpha { 2.0 } else { 0.0 };
                let label = tag_orbital_label(orb_num, n_alpha);
                orbitals.push(OrbitalInfo {
                    index: orb_num,
                    energy_hartree: eh,
                    energy_ev: e_ev,
                    occupancy: occ,
                    spin_type: "A+B".to_string(),
                    label,
                });
            }
        }
        enrich_homo_lumo(&mut summary, &orbitals);
    }
    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, orbitals)
}

pub(super) fn parse_cube_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut lines = LossyLines::new(reader);

    let title = lines.next().unwrap_or_default();
    let _sub_title = lines.next();
    summary.title = Some(title.trim().to_string());

    let line3 = lines.next().unwrap_or_default();
    let parts3: Vec<&str> = line3.split_whitespace().collect();
    if parts3.is_empty() {
        return (Vec::new(), summary, Vec::new());
    }

    let n_atoms: usize = parts3[0]
        .parse::<i64>()
        .map(|n| (n.unsigned_abs() as usize).min(200_000))
        .unwrap_or(0);
    let line4 = lines.next().unwrap_or_default();
    let nx_raw: i64 = line4
        .split_whitespace()
        .next()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let scale = if nx_raw < 0 { 1.0 } else { BOHR_TO_ANGSTROM };
    let _ = lines.next();
    let _ = lines.next();

    let mut atoms = Vec::new();
    for i in 0..n_atoms {
        if let Some(l) = lines.next() {
            let p: Vec<&str> = l.split_whitespace().collect();
            if p.len() >= 5 {
                let zn = p[0].parse::<u8>().unwrap_or(6);
                let x = p[2].replace(['D', 'd'], "e").parse::<f64>().unwrap_or(0.0) * scale;
                let y = p[3].replace(['D', 'd'], "e").parse::<f64>().unwrap_or(0.0) * scale;
                let z = p[4].replace(['D', 'd'], "e").parse::<f64>().unwrap_or(0.0) * scale;
                let sym = atomic_symbol(zn);
                atoms.push(make_atom(i + 1, sym, x, y, z));
            }
        } else {
            break;
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));

    (atoms, summary, Vec::new())
}

pub(super) fn parse_gaussian_log_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut current_frame: Vec<Atom3D> = Vec::new();
    let mut in_orientation = false;
    let mut dash_count = 0;
    let mut in_orca_coords = false;
    let mut orca_coord_header_done = false;
    let mut alpha_occ: Vec<f64> = Vec::new();
    let mut alpha_virt: Vec<f64> = Vec::new();
    let mut beta_occ: Vec<f64> = Vec::new();
    let mut beta_virt: Vec<f64> = Vec::new();

    for line in LossyLines::new(reader) {
        // Gaussian prints orbital eigenvalues as "Alpha  occ. eigenvalues -- ..." /
        // "Alpha virt. eigenvalues -- ..." (and Beta equivalents for unrestricted jobs).
        // Extract them so text-only frequency/optimization logs can still show HOMO-LUMO
        // and DOS/PDOS levels even without a separate .fchk wavefunction file.
        if let Some(after) = line
            .split_once("Alpha  occ. eigenvalues --")
            .or_else(|| line.split_once("Alpha occ. eigenvalues --"))
            .map(|(_, r)| r)
        {
            if !alpha_virt.is_empty() || !beta_occ.is_empty() || !beta_virt.is_empty() {
                alpha_occ.clear();
                alpha_virt.clear();
                beta_occ.clear();
                beta_virt.clear();
            }
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        alpha_occ.push(v);
                    }
                }
            }
        } else if let Some(after) = line
            .split_once("Alpha virt. eigenvalues --")
            .map(|(_, r)| r)
        {
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        alpha_virt.push(v);
                    }
                }
            }
        } else if let Some(after) = line
            .split_once("Beta  occ. eigenvalues --")
            .or_else(|| line.split_once("Beta occ. eigenvalues --"))
            .map(|(_, r)| r)
        {
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        beta_occ.push(v);
                    }
                }
            }
        } else if let Some(after) = line
            .split_once("Beta virt. eigenvalues --")
            .map(|(_, r)| r)
        {
            for tok in after.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        beta_virt.push(v);
                    }
                }
            }
        }
        if line.contains("Standard orientation:") || line.contains("Input orientation:") {
            in_orientation = true;
            in_orca_coords = false;
            dash_count = 0;
            current_frame.clear();
            continue;
        }
        if line.trim() == "CARTESIAN COORDINATES (ANGSTROEM)" {
            in_orca_coords = true;
            orca_coord_header_done = false;
            in_orientation = false;
            current_frame.clear();
            continue;
        }
        if in_orca_coords {
            let trimmed = line.trim();
            if trimmed.starts_with("---") {
                if !orca_coord_header_done {
                    orca_coord_header_done = true;
                    continue;
                } else {
                    in_orca_coords = false;
                    continue;
                }
            }
            if !orca_coord_header_done {
                continue;
            }
            if trimmed.is_empty() {
                if !current_frame.is_empty() {
                    in_orca_coords = false;
                }
                continue;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() >= 4 {
                if let (Ok(x), Ok(y), Ok(z)) = (
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                ) {
                    if x.is_finite() && y.is_finite() && z.is_finite() {
                        current_frame.push(make_atom(current_frame.len() + 1, parts[0], x, y, z));
                    }
                }
            }
            continue;
        }
        if let Some(rest) = line.trim().strip_prefix("FINAL SINGLE POINT ENERGY") {
            if let Some(tok) = rest.split_whitespace().next() {
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() {
                        summary.total_energy_hartree = Some(v);
                    }
                }
            }
        }
        if in_orientation {
            let trimmed = line.trim();
            if trimmed.starts_with("---") {
                dash_count += 1;
                if dash_count == 3 {
                    in_orientation = false;
                }
                continue;
            }
            if dash_count == 2 {
                let parts: Vec<&str> = trimmed.split_whitespace().collect();
                if parts.len() >= 6 {
                    if let (Ok(zn), Ok(x), Ok(y), Ok(z)) = (
                        parts[1].parse::<u8>(),
                        parts[3].parse::<f64>(),
                        parts[4].parse::<f64>(),
                        parts[5].parse::<f64>(),
                    ) {
                        let sym = atomic_symbol(zn);
                        current_frame.push(make_atom(current_frame.len() + 1, sym, x, y, z));
                    }
                }
            }
        }
        if line.contains("SCF Done:") {
            if let Some(idx_eq) = line.find('=') {
                let rest = line[idx_eq + 1..].trim();
                if let Some(val_str) = rest.split_whitespace().next() {
                    if let Ok(v) = val_str.parse::<f64>() {
                        summary.total_energy_hartree = Some(v);
                    }
                }
            }
        }
        if line.contains("alpha electrons") && line.contains("beta electrons") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            for i in 0..parts.len() {
                if parts[i] == "alpha" && i > 0 {
                    summary.alpha_electrons = parts[i - 1].parse().ok();
                } else if parts[i] == "beta" && i > 0 {
                    summary.beta_electrons = parts[i - 1].parse().ok();
                }
            }
            if let (Some(a), Some(b)) = (summary.alpha_electrons, summary.beta_electrons) {
                summary.num_electrons = Some(a + b);
            }
        }
    }

    summary.num_atoms = Some(current_frame.len());
    summary.formula = Some(compute_formula(&current_frame));

    let mut orbitals: Vec<OrbitalInfo> = Vec::new();
    let has_beta_table = !beta_occ.is_empty() || !beta_virt.is_empty();
    if !alpha_occ.is_empty() || !alpha_virt.is_empty() || has_beta_table {
        if has_beta_table {
            let push_spin = |orbitals: &mut Vec<OrbitalInfo>,
                             occ_list: &[f64],
                             virt_list: &[f64],
                             spin: &str,
                             offset: usize,
                             tag: &str| {
                let n_occ = occ_list.len();
                for (i, &eh) in occ_list.iter().chain(virt_list.iter()).enumerate() {
                    let local_idx = i + 1;
                    orbitals.push(OrbitalInfo {
                        index: offset + local_idx,
                        energy_hartree: eh,
                        energy_ev: eh * HARTREE_TO_EV,
                        occupancy: if i < n_occ { 1.0 } else { 0.0 },
                        spin_type: spin.to_string(),
                        label: tag_spin_orbital_label(local_idx, n_occ, tag),
                    });
                }
            };
            push_spin(&mut orbitals, &alpha_occ, &alpha_virt, "Alpha", 0, "α");
            let offset = alpha_occ.len() + alpha_virt.len();
            let beta_occ_use = if beta_occ.is_empty() {
                &alpha_occ
            } else {
                &beta_occ
            };
            let beta_virt_use = if beta_virt.is_empty() {
                &alpha_virt
            } else {
                &beta_virt
            };
            push_spin(&mut orbitals, beta_occ_use, beta_virt_use, "Beta", offset, "β");
            summary.is_unrestricted = Some(true);
        } else {
            let n_occ = alpha_occ.len();
            for (i, &eh) in alpha_occ.iter().chain(alpha_virt.iter()).enumerate() {
                let idx = i + 1;
                orbitals.push(OrbitalInfo {
                    index: idx,
                    energy_hartree: eh,
                    energy_ev: eh * HARTREE_TO_EV,
                    occupancy: if i < n_occ { 2.0 } else { 0.0 },
                    spin_type: "A+B".to_string(),
                    label: tag_orbital_label(idx, n_occ),
                });
            }
            summary.is_unrestricted = Some(false);
        }
        if summary.wavefunction_type.is_none() {
            summary.wavefunction_type = Some("Gaussian 日志轨道能级（非波函数文件）".to_string());
        }
        enrich_homo_lumo(&mut summary, &orbitals);
    }
    (current_frame, summary, orbitals)
}
