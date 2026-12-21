use regex::Regex;

use super::*;

fn parse_orca_ir_peaks(text: &str) -> Vec<SpectrumPeak> {
    let lines: Vec<&str> = text.lines().collect();
    // Use the LAST "IR SPECTRUM" section (final converged geometry in compound jobs).
    let Some(header_pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("IR SPECTRUM"))
    else {
        return Vec::new();
    };

    // Detect column layout from the table header line:
    // - ORCA 4.2 / 5.x / 6.x: "Mode   freq   eps   Int   T**2   TX   TY   TZ" -> int_col = 3 (km/mol)
    // - ORCA 4.2 alt:         "Mode   freq   Int   T**2  TX     TY   TZ"       -> int_col = 2 (km/mol)
    // - ORCA 4.0 / 4.1:       "Mode   freq (cm**-1)   T**2  TX  TY  TZ"         -> int_col = 2 (T**2)
    let mut int_col: Option<usize> = None;
    let mut is_t2_only = false;
    let mut data_start = header_pos + 1;

    for (idx, line) in lines.iter().enumerate().skip(header_pos + 1).take(12) {
        let t = line.trim();
        if t.contains("Mode") && t.to_ascii_lowercase().contains("freq") {
            let low = t.to_ascii_lowercase();
            let has_eps = low.split_whitespace().any(|tok| tok == "eps");
            let has_int = low.split_whitespace().any(|tok| tok == "int");
            if has_eps && has_int {
                int_col = Some(3);
            } else if has_int {
                int_col = Some(2);
            } else if low.contains("t**2") || low.contains("t2") {
                int_col = Some(2);
                is_t2_only = true;
            }
        }
        if t.starts_with("-----") && idx > header_pos + 1 {
            data_start = idx + 1;
            // Break only on the separator line right before data rows (after column headers).
            if int_col.is_some() {
                break;
            }
        }
    }

    let mut peaks = Vec::new();
    let mut saw_row = false;
    for line in lines.iter().skip(data_start) {
        let t = line.trim();
        if t.is_empty() {
            if saw_row {
                break;
            }
            continue;
        }
        if t.starts_with('*')
            || t.starts_with("The first frequency")
            || t.starts_with("The total number")
            || (saw_row && t.starts_with("----"))
        {
            break;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if cols.len() < 3 {
            if saw_row {
                break;
            }
            continue;
        }
        // ORCA mode index is formatted like "6:", "7:", "14:"
        let Some(mode_str) = cols[0].strip_suffix(':') else {
            if saw_row {
                break;
            }
            continue;
        };
        let Ok(mode_idx) = mode_str.parse::<usize>() else {
            continue;
        };
        let Ok(freq) = cols[1].parse::<f64>() else {
            continue;
        };
        let target_col = int_col.unwrap_or(if cols.len() >= 5 { 3 } else { 2 });
        if target_col >= cols.len() {
            continue;
        }
        let Ok(inten) = cols[target_col].parse::<f64>() else {
            continue;
        };
        if !freq.is_finite() || !inten.is_finite() {
            continue;
        }
        saw_row = true;
        let lbl = if is_t2_only {
            format!("Mode {mode_idx} ({freq:.1} cm⁻¹, T²={inten:.4})")
        } else {
            format!("Mode {mode_idx} ({freq:.1} cm⁻¹)")
        };
        peaks.push(SpectrumPeak {
            index: mode_idx,
            x_value: freq,
            energy_ev: None,
            wavelength_nm: None,
            intensity: inten,
            label: lbl,
        });
    }
    peaks
}

fn parse_orca_raman_peaks(text: &str) -> Vec<SpectrumPeak> {
    let lines: Vec<&str> = text.lines().collect();
    let Some(header_pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("RAMAN SPECTRUM"))
    else {
        return Vec::new();
    };
    let mut data_start = header_pos + 1;
    let mut saw_col_hdr = false;
    for (idx, line) in lines.iter().enumerate().skip(header_pos + 1).take(12) {
        let t = line.trim();
        if t.contains("Mode") && t.to_ascii_lowercase().contains("freq") {
            saw_col_hdr = true;
        }
        if t.starts_with("-----") && saw_col_hdr {
            data_start = idx + 1;
            break;
        }
    }
    let mut peaks = Vec::new();
    let mut saw_row = false;
    for line in lines.iter().skip(data_start) {
        let t = line.trim();
        if t.is_empty() {
            if saw_row {
                break;
            }
            continue;
        }
        if t.starts_with('*') || t.starts_with("The ") || (saw_row && t.starts_with("----")) {
            break;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if cols.len() < 3 {
            if saw_row {
                break;
            }
            continue;
        }
        let Some(mode_str) = cols[0].strip_suffix(':') else {
            if saw_row {
                break;
            }
            continue;
        };
        if let (Ok(mode_idx), Ok(freq), Ok(activity)) = (
            mode_str.parse::<usize>(),
            cols[1].parse::<f64>(),
            cols[2].parse::<f64>(),
        ) {
            if freq.is_finite() && activity.is_finite() {
                saw_row = true;
                peaks.push(SpectrumPeak {
                    index: mode_idx,
                    x_value: freq,
                    energy_ev: None,
                    wavelength_nm: None,
                    intensity: activity,
                    label: format!("Mode {mode_idx} ({freq:.1} cm⁻¹)"),
                });
            }
        }
    }
    peaks
}

fn parse_orca_electronic_peaks(text: &str, is_ecd: bool) -> Vec<SpectrumPeak> {
    let lines: Vec<&str> = text.lines().collect();
    let header_pos = if is_ecd {
        lines
            .iter()
            .rposition(|l| l.trim().eq_ignore_ascii_case("CD SPECTRUM"))
    } else {
        lines.iter().rposition(|l| {
            l.contains("ABSORPTION SPECTRUM VIA TRANSITION ELECTRIC DIPOLE MOMENTS")
        })
    };
    let Some(header_pos) = header_pos else {
        return Vec::new();
    };

    // Detect ORCA 5/6 ("Transition  Energy(eV)  Energy(cm-1)  Wavelength(nm)  fosc/R ...")
    // vs ORCA 4 ("State  Energy(cm-1)  Wavelength(nm)  fosc/R ...")
    let mut is_transition_format = false;
    let mut data_start = header_pos + 1;
    let mut dash_seen = 0;
    for (idx, line) in lines.iter().enumerate().skip(header_pos + 1).take(10) {
        let t = line.trim();
        if t.contains("Transition") {
            is_transition_format = true;
        }
        if t.starts_with("-----") {
            dash_seen += 1;
            data_start = idx + 1;
            if dash_seen >= 2 {
                break;
            }
        }
    }

    let mut peaks = Vec::new();
    let mut saw_row = false;
    for line in lines.iter().skip(data_start) {
        let t = line.trim();
        if t.is_empty() {
            if saw_row {
                break;
            }
            continue;
        }
        if t.starts_with("----") || t.starts_with("====") || t.starts_with('*') {
            if saw_row {
                break;
            }
            continue;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if is_transition_format {
            // e.g. "0-1A  ->  1-1A   4.123456   33257.9   300.7   0.123456789 ..."
            if let Some(arrow_pos) = cols.iter().position(|&c| c == "->") {
                if arrow_pos + 5 < cols.len() {
                    if let (Ok(ev), Ok(nm), Ok(inten)) = (
                        cols[arrow_pos + 2].parse::<f64>(),
                        cols[arrow_pos + 4].parse::<f64>(),
                        cols[arrow_pos + 5].parse::<f64>(),
                    ) {
                        if ev.is_finite() && nm.is_finite() && inten.is_finite() {
                            let idx = peaks.len() + 1;
                            saw_row = true;
                            let lbl = if is_ecd {
                                format!("S{idx} ({nm:.1} nm, R={inten:.2})")
                            } else {
                                format!("S{idx} ({nm:.1} nm, f={inten:.4})")
                            };
                            peaks.push(SpectrumPeak {
                                index: idx,
                                x_value: nm,
                                energy_ev: Some(ev),
                                wavelength_nm: Some(nm),
                                intensity: inten,
                                label: lbl,
                            });
                        }
                    }
                }
            }
        } else if cols.len() >= 4 {
            // e.g. "1   33257.9   300.7   0.123456789 ..."
            if let (Ok(idx), Ok(cm1), Ok(nm), Ok(inten)) = (
                cols[0].parse::<usize>(),
                cols[1].parse::<f64>(),
                cols[2].parse::<f64>(),
                cols[3].parse::<f64>(),
            ) {
                if cm1.is_finite() && nm.is_finite() && inten.is_finite() {
                    saw_row = true;
                    let ev = cm1 / 8065.54429;
                    let lbl = if is_ecd {
                        format!("S{idx} ({nm:.1} nm, R={inten:.2})")
                    } else {
                        format!("S{idx} ({nm:.1} nm, f={inten:.4})")
                    };
                    peaks.push(SpectrumPeak {
                        index: idx,
                        x_value: nm,
                        energy_ev: Some(ev),
                        wavelength_nm: Some(nm),
                        intensity: inten,
                        label: lbl,
                    });
                }
            }
        }
    }
    peaks
}

pub fn parse_spectrum_peaks(text: &str, spec_type: &str) -> Vec<SpectrumPeak> {
    let mut peaks = Vec::new();
    let st_upper = spec_type.to_uppercase();

    // 1. Gaussian TDDFT excited states (UV-Vis uses oscillator strength f; ECD uses R(length) / R(velocity))
    let exc_re = cached_re!(r"(?i)Excited\s+State\s+(\d+)\s*:.*?([-+\d.Ee]+)\s+eV\s+([-+\d.Ee]+)\s+nm\s+f=([-+\d.Ee]+)");
    let is_ecd = st_upper.contains("ECD");
    if st_upper.contains("UV") || is_ecd || exc_re.is_match(text) {
        let mut rot_length: std::collections::HashMap<usize, f64> = std::collections::HashMap::new();
        let mut rot_vel: std::collections::HashMap<usize, f64> = std::collections::HashMap::new();
        if is_ecd {
            let mut mode = 0u8; // 1 = velocity, 2 = length
            for line in text.lines() {
                let t = line.trim();
                if t.contains("R(velocity)") {
                    mode = 1;
                    continue;
                } else if t.contains("R(length)") {
                    mode = 2;
                    continue;
                } else if t.starts_with("1/2[") || t.contains("Dip. S.") || t.contains("Excited State") {
                    mode = 0;
                    continue;
                }
                if mode != 0 {
                    let cols: Vec<&str> = t.split_whitespace().collect();
                    if cols.len() == 5 {
                        if let (Ok(st_idx), Ok(r_val)) = (cols[0].parse::<usize>(), cols[4].parse::<f64>()) {
                            if mode == 2 {
                                rot_length.insert(st_idx, r_val);
                            } else {
                                rot_vel.insert(st_idx, r_val);
                            }
                        }
                    }
                }
            }
        }

        for caps in exc_re.captures_iter(text) {
            if let (Ok(idx), Ok(ev), Ok(nm), Ok(f)) = (
                caps[1].parse::<usize>(),
                caps[2].parse::<f64>(),
                caps[3].parse::<f64>(),
                caps[4].parse::<f64>(),
            ) {
                let inten = if is_ecd {
                    rot_length
                        .get(&idx)
                        .copied()
                        .or_else(|| rot_vel.get(&idx).copied())
                        .unwrap_or(f)
                } else {
                    f
                };
                let lbl = if is_ecd {
                    format!("S{idx} ({nm:.1} nm, R={inten:.2})")
                } else {
                    format!("S{idx} ({nm:.1} nm, f={f:.4})")
                };
                peaks.push(SpectrumPeak {
                    index: idx,
                    x_value: nm,
                    energy_ev: Some(ev),
                    wavelength_nm: Some(nm),
                    intensity: inten,
                    label: lbl,
                });
            }
        }
        if !peaks.is_empty() {
            return peaks;
        }
        // 1b. ORCA TD-DFT / sTDA UV-Vis / ECD electronic spectra
        let orca_el = parse_orca_electronic_peaks(text, is_ecd);
        if !orca_el.is_empty() {
            return orca_el;
        }
    }

    // 2. Gaussian Frequency / IR / Raman / VCD blocks
    if st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD") {
        let mut freqs = Vec::new();
        let mut ir_ints = Vec::new();
        let mut raman_acts = Vec::new();
        let mut vcd_rots = Vec::new();
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("Frequencies --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        freqs.push(v);
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("IR Inten    --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        ir_ints.push(v);
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("Raman Activ --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        raman_acts.push(v);
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("Rot. str.   --") {
                for tok in rest.split_whitespace() {
                    if let Ok(v) = tok.parse::<f64>() {
                        vcd_rots.push(v);
                    }
                }
            }
        }
        for (idx, &freq) in freqs.iter().enumerate() {
            let inten = if st_upper.contains("VCD") {
                vcd_rots
                    .get(idx)
                    .copied()
                    .or_else(|| ir_ints.get(idx).copied())
                    .unwrap_or(0.0)
            } else if st_upper.contains("RAMAN") {
                raman_acts
                    .get(idx)
                    .copied()
                    .or_else(|| ir_ints.get(idx).copied())
                    .unwrap_or(1.0)
            } else {
                ir_ints.get(idx).copied().unwrap_or(1.0)
            };
            peaks.push(SpectrumPeak {
                index: idx + 1,
                x_value: freq,
                energy_ev: None,
                wavelength_nm: None,
                intensity: inten,
                label: format!("Mode {} ({freq:.1} cm⁻¹)", idx + 1),
            });
        }
        if !peaks.is_empty() {
            return peaks;
        }

        // 2b. ORCA IR / Raman Frequency blocks
        let orca_peaks = if st_upper.contains("RAMAN") {
            parse_orca_raman_peaks(text)
        } else if st_upper.contains("IR") {
            parse_orca_ir_peaks(text)
        } else {
            Vec::new()
        };
        if !orca_peaks.is_empty() {
            return orca_peaks;
        }
    }

    // 3. Generic 2-column or 4-column Multiwfn table (skip raw Gaussian / ORCA logs)
    let is_gaussian_log = text.contains("Entering Link 1") || text.contains("Gaussian, Inc.");
    let is_orca_log = text.contains("* O   R   C   A *")
        || text.contains("O   R   C   A")
        || (text.contains("Program Version") && text.contains("VIBRATIONAL FREQUENCIES"))
        || (text.contains("ORBITAL ENERGIES") && text.contains("FINAL SINGLE POINT ENERGY"))
        || text.contains("IR SPECTRUM")
        || text.contains("RAMAN SPECTRUM");
    let is_vib_spec =
        st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD");
    if !is_gaussian_log && !is_orca_log {
        for line in text.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') || t.starts_with('!') {
                continue;
            }
            let parts: Vec<&str> = t.split_whitespace().collect();
            if parts.len() == 2 {
                if let (Ok(x), Ok(y)) = (parts[0].parse::<f64>(), parts[1].parse::<f64>()) {
                    if x >= 0.0 && x.is_finite() && y.is_finite() {
                        let idx = peaks.len() + 1;
                        peaks.push(SpectrumPeak {
                            index: idx,
                            x_value: x,
                            energy_ev: None,
                            wavelength_nm: None,
                            intensity: y,
                            label: format!("Peak {idx}"),
                        });
                    }
                }
            } else if !is_vib_spec && parts.len() >= 4 {
                if let (Ok(idx), Ok(ev), Ok(nm), Ok(inten)) = (
                    parts[0].parse::<usize>(),
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                ) {
                    if ev.is_finite() && nm.is_finite() && inten.is_finite() {
                        peaks.push(SpectrumPeak {
                            index: idx,
                            x_value: nm,
                            energy_ev: Some(ev),
                            wavelength_nm: Some(nm),
                            intensity: inten,
                            label: format!("State {idx}"),
                        });
                    }
                }
            }
        }
    }

    peaks
}

pub fn build_dos_curve(
    orbitals: &[OrbitalInfo],
    fwhm_ev: f64,
    broadening: &str,
    num_points: usize,
) -> DosCurve {
    let fwhm = fwhm_ev.max(0.05);
    let sigma = fwhm / 2.354_820_045;
    let gamma = fwhm * 0.5;
    let is_lorentz = broadening.eq_ignore_ascii_case("lorentzian");

    let mut min_e = -28.0f64;
    let mut max_e = 15.0f64;
    if !orbitals.is_empty() {
        let window: Vec<f64> = orbitals
            .iter()
            .map(|o| o.energy_ev)
            .filter(|&e| e > -45.0 && e < 35.0)
            .collect();
        if let (Some(&lo), Some(&hi)) = (
            window.iter().min_by(|a, b| a.total_cmp(b)),
            window.iter().max_by(|a, b| a.total_cmp(b)),
        ) {
            min_e = (lo - 4.0).max(-45.0);
            max_e = (hi + 4.0).min(35.0);
        }
    }

    let n = num_points.clamp(120, 1200);
    let step = (max_e - min_e) / (n - 1) as f64;
    let mut points = Vec::with_capacity(n);

    for k in 0..n {
        let e = min_e + k as f64 * step;
        let mut occ_sum = 0.0;
        let mut vir_sum = 0.0;
        for orb in orbitals {
            if orb.energy_ev < min_e - 8.0 || orb.energy_ev > max_e + 8.0 {
                continue;
            }
            let de = e - orb.energy_ev;
            let val = if is_lorentz {
                (gamma / std::f64::consts::PI) / (de * de + gamma * gamma)
            } else {
                let norm = 1.0 / (sigma * (2.0 * std::f64::consts::PI).sqrt());
                norm * (-0.5 * (de / sigma).powi(2)).exp()
            };
            if orb.occupancy > 0.01 {
                occ_sum += val;
            } else {
                vir_sum += val;
            }
        }
        points.push(DosPoint {
            energy_ev: (e * 1000.0).round() / 1000.0,
            tdos: occ_sum + vir_sum,
            occupied_dos: occ_sum,
            virtual_dos: vir_sum,
        });
    }

    let mut summary = WavefunctionSummary::default();
    enrich_homo_lumo(&mut summary, orbitals);

    DosCurve {
        points,
        homo_energy_ev: summary.homo_energy_ev,
        lumo_energy_ev: summary.lumo_energy_ev,
        gap_ev: summary.homo_lumo_gap_ev,
        fwhm_ev: fwhm,
        broadening: if is_lorentz {
            "Lorentzian".to_string()
        } else {
            "Gaussian".to_string()
        },
    }
}

pub fn build_spectrum_curve(
    peaks: &[SpectrumPeak],
    spec_type: &str,
    fwhm: f64,
    broadening: &str,
    num_points: usize,
) -> SpectrumCurve {
    let st_upper = spec_type.to_uppercase();
    let is_ir_like = st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD");
    let default_fwhm = if is_ir_like { 25.0 } else { 18.0 };
    let w = if fwhm > 0.0 { fwhm } else { default_fwhm };
    let sigma = w / 2.354_820_045;
    let gamma = w * 0.5;
    let is_lorentz = broadening.eq_ignore_ascii_case("lorentzian");

    let (x_min, x_max) = if peaks.is_empty() {
        if is_ir_like {
            (400.0, 4000.0)
        } else {
            (180.0, 750.0)
        }
    } else {
        let min_p = peaks
            .iter()
            .map(|p| p.x_value)
            .fold(f64::INFINITY, f64::min);
        let max_p = peaks
            .iter()
            .map(|p| p.x_value)
            .fold(f64::NEG_INFINITY, f64::max);
        let pad = ((max_p - min_p) * 0.15).max(w * 4.0);
        let lo = if min_p < 0.0 {
            min_p - pad
        } else {
            (min_p - pad).max(0.0)
        };
        (lo, max_p + pad)
    };

    let n = num_points.clamp(120, 1200);
    let step = (x_max - x_min).max(1.0) / (n - 1) as f64;
    let mut x_values = Vec::with_capacity(n);
    let mut y_values = Vec::with_capacity(n);

    for k in 0..n {
        let x = x_min + k as f64 * step;
        let mut y = 0.0;
        for peak in peaks {
            let dx = x - peak.x_value;
            let kernel = if is_lorentz {
                (gamma * gamma) / (dx * dx + gamma * gamma)
            } else {
                (-0.5 * (dx / sigma).powi(2)).exp()
            };
            y += peak.intensity * kernel;
        }
        x_values.push((x * 100.0).round() / 100.0);
        y_values.push(y);
    }

    let (x_label, y_label) = if st_upper.contains("VCD") {
        ("Wavenumber (cm⁻¹)".to_string(), "Rotatory Strength R (10⁻⁴⁴ esu² cm²)".to_string())
    } else if st_upper.contains("RAMAN") {
        ("Wavenumber (cm⁻¹)".to_string(), "Raman Activity (Å⁴/amu)".to_string())
    } else if st_upper.contains("IR") {
        ("Wavenumber (cm⁻¹)".to_string(), "IR Intensity (km/mol)".to_string())
    } else if st_upper.contains("ECD") {
        ("Wavelength (nm)".to_string(), "Rotatory Strength R (10⁻⁴⁰ cgs)".to_string())
    } else if st_upper.contains("NMR") {
        ("Chemical Shift (ppm)".to_string(), "Intensity".to_string())
    } else {
        ("Wavelength (nm)".to_string(), "ε / Intensity".to_string())
    };

    SpectrumCurve {
        x_values,
        y_values,
        peaks: peaks.to_vec(),
        x_label,
        y_label,
        spectrum_type: spec_type.to_string(),
    }
}

pub fn parse_thermochemistry(output: &str) -> ThermochemistryInfo {
    let mut info = ThermochemistryInfo::default();
    let cap_f = |pat: &str| -> Option<f64> {
        Regex::new(pat)
            .ok()?
            .captures(output)?
            .get(1)?
            .as_str()
            .parse::<f64>()
            .ok()
    };
    info.zero_point_energy = cap_f(r"(?i)Zero-point correction=\s*([-+\d.Ee]+)")
        .or_else(|| cap_f(r"(?i)Zero point energy\s*\.+\s*([-+\d.Ee]+)\s*Eh"));
    info.thermal_energy = cap_f(r"(?i)Thermal correction to Energy=\s*([-+\d.Ee]+)")
        .or_else(|| cap_f(r"(?i)Total correction\s+([-+\d.Ee]+)\s*Eh"));
    info.enthalpy = cap_f(r"(?i)Thermal correction to Enthalpy=\s*([-+\d.Ee]+)").or_else(|| {
        let h_tot = cap_f(r"(?i)Total Enthalpy\s*\.+\s*([-+\d.Ee]+)\s*Eh")?;
        let e_el = cap_f(r"(?i)Electronic energy\s*\.+\s*([-+\d.Ee]+)\s*Eh")?;
        Some(h_tot - e_el)
    });
    info.gibbs_free_energy = cap_f(r"(?i)Thermal correction to Gibbs Free Energy=\s*([-+\d.Ee]+)")
        .or_else(|| cap_f(r"(?i)G-E\(el\)\s*\.+\s*([-+\d.Ee]+)\s*Eh"));
    for line in output.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Frequencies --") {
            for tok in rest.split_whitespace() {
                if let Ok(v) = tok.parse::<f64>() {
                    info.frequencies.push(v);
                }
            }
        }
    }
    if info.frequencies.is_empty() && output.contains("VIBRATIONAL FREQUENCIES") {
        let lines: Vec<&str> = output.lines().collect();
        if let Some(pos) = lines
            .iter()
            .rposition(|l| l.trim().eq_ignore_ascii_case("VIBRATIONAL FREQUENCIES"))
        {
            let mut saw_freq = false;
            for line in lines.iter().skip(pos + 1) {
                let t = line.trim();
                if t.is_empty() {
                    if saw_freq {
                        break;
                    }
                    continue;
                }
                if t.starts_with("----") && saw_freq {
                    break;
                }
                let cols: Vec<&str> = t.split_whitespace().collect();
                if cols.len() >= 3 && cols[0].ends_with(':') && cols[2].starts_with("cm**") {
                    if let Ok(v) = cols[1].parse::<f64>() {
                        saw_freq = true;
                        if v.abs() > 1e-3 {
                            info.frequencies.push(v);
                        }
                    }
                }
            }
        }
    }
    info
}

const MAX_VIB_ATOMS: usize = 2_000;

/// Parse vibrational normal-mode displacement vectors from Gaussian or ORCA frequency logs.
/// Bounded to `<= 2000` atoms and `<= 3N` modes with finite-float checks so untrusted/huge logs
/// cannot trigger excessive memory allocation.
pub fn parse_normal_modes(output: &str) -> Vec<VibrationalMode> {
    let gaussian = parse_gaussian_normal_modes(output);
    if !gaussian.is_empty() {
        return gaussian;
    }
    parse_orca_normal_modes(output)
}

fn parse_gaussian_normal_modes(output: &str) -> Vec<VibrationalMode> {
    let mut modes = Vec::new();
    let lines: Vec<&str> = output.lines().collect();
    let mut i = 0usize;
    while i < lines.len() {
        let t = lines[i].trim();
        let Some(freq_rest) = t.strip_prefix("Frequencies --") else {
            i += 1;
            continue;
        };
        let freqs: Vec<f64> = freq_rest
            .split_whitespace()
            .filter_map(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .collect();
        if freqs.is_empty() || freqs.len() > 3 {
            i += 1;
            continue;
        }
        let n_cols = freqs.len();
        let mut ir_ints: Vec<Option<f64>> = vec![None; n_cols];
        let mut raman_acts: Vec<Option<f64>> = vec![None; n_cols];
        let mut j = i + 1;
        let mut found_atom_header = false;
        while j < lines.len() && j <= i + 40 {
            let lt = lines[j].trim();
            if let Some(rest) = lt.strip_prefix("IR Inten    --") {
                for (k, tok) in rest.split_whitespace().take(n_cols).enumerate() {
                    ir_ints[k] = tok.parse::<f64>().ok().filter(|v| v.is_finite());
                }
            } else if let Some(rest) = lt.strip_prefix("Raman Activ --") {
                for (k, tok) in rest.split_whitespace().take(n_cols).enumerate() {
                    raman_acts[k] = tok.parse::<f64>().ok().filter(|v| v.is_finite());
                }
            } else if lt.starts_with("Atom") && lt.contains("AN") && lt.contains('X') && lt.contains('Z') {
                found_atom_header = true;
                j += 1;
                break;
            } else if lt.starts_with("Frequencies --") {
                break;
            }
            j += 1;
        }
        if !found_atom_header {
            i = j;
            continue;
        }

        let mut disps: Vec<Vec<[f64; 3]>> = vec![Vec::new(); n_cols];
        let need_cols = 2 + 3 * n_cols;
        let mut atom_count = 0usize;
        while j < lines.len() && atom_count < MAX_VIB_ATOMS {
            let cols: Vec<&str> = lines[j].split_whitespace().collect();
            if cols.len() < need_cols {
                break;
            }
            let Ok(_atom_idx) = cols[0].parse::<usize>() else {
                break;
            };
            let Ok(_an) = cols[1].parse::<u32>() else {
                break;
            };
            let mut parsed_row: Vec<[f64; 3]> = Vec::with_capacity(n_cols);
            let mut ok = true;
            for c in 0..n_cols {
                let base = 2 + c * 3;
                match (
                    cols[base].parse::<f64>(),
                    cols[base + 1].parse::<f64>(),
                    cols[base + 2].parse::<f64>(),
                ) {
                    (Ok(x), Ok(y), Ok(z)) if x.is_finite() && y.is_finite() && z.is_finite() => {
                        parsed_row.push([x, y, z]);
                    }
                    _ => {
                        ok = false;
                        break;
                    }
                }
            }
            if !ok {
                break;
            }
            for (c, v) in parsed_row.into_iter().enumerate() {
                disps[c].push(v);
            }
            atom_count += 1;
            j += 1;
        }

        if atom_count > 0 {
            let max_modes = atom_count.saturating_mul(3);
            for c in 0..n_cols {
                if modes.len() >= max_modes {
                    break;
                }
                let idx = modes.len() + 1;
                let freq = freqs[c];
                let is_imag = freq < 0.0;
                modes.push(VibrationalMode {
                    index: idx,
                    frequency_cm1: freq,
                    ir_intensity: ir_ints[c],
                    raman_activity: raman_acts[c],
                    is_imaginary: is_imag,
                    label: if is_imag {
                        format!("Mode {idx} ({freq:.1} cm⁻¹ 虚频)")
                    } else {
                        format!("Mode {idx} ({freq:.1} cm⁻¹)")
                    },
                    displacements: std::mem::take(&mut disps[c]),
                });
            }
        }
        i = j;
    }
    modes
}

fn parse_orca_normal_modes(output: &str) -> Vec<VibrationalMode> {
    if !output.contains("NORMAL MODES") || !output.contains("VIBRATIONAL FREQUENCIES") {
        return Vec::new();
    }
    let lines: Vec<&str> = output.lines().collect();

    // 1. Parse raw mode_id -> frequency_cm1 from the last VIBRATIONAL FREQUENCIES block.
    let mut freq_map: BTreeMap<usize, f64> = BTreeMap::new();
    if let Some(pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("VIBRATIONAL FREQUENCIES"))
    {
        let mut saw_freq = false;
        for line in lines.iter().skip(pos + 1) {
            let t = line.trim();
            if t.is_empty() {
                if saw_freq {
                    break;
                }
                continue;
            }
            if t.starts_with("----") && saw_freq {
                break;
            }
            let cols: Vec<&str> = t.split_whitespace().collect();
            if cols.len() >= 3 && cols[0].ends_with(':') && cols[2].starts_with("cm**") {
                if let (Ok(id), Ok(val)) = (
                    cols[0].trim_end_matches(':').parse::<usize>(),
                    cols[1].parse::<f64>(),
                ) {
                    if val.is_finite() {
                        saw_freq = true;
                        freq_map.insert(id, val);
                    }
                }
            }
        }
    }
    if freq_map.is_empty() {
        return Vec::new();
    }

    // 2. Parse the last NORMAL MODES matrix: mode_id -> Vec<f64> (length 3N).
    let Some(nm_pos) = lines
        .iter()
        .rposition(|l| l.trim().eq_ignore_ascii_case("NORMAL MODES"))
    else {
        return Vec::new();
    };

    let mut matrix: BTreeMap<usize, Vec<f64>> = BTreeMap::new();
    let mut max_coord = 0usize;
    let mut i = nm_pos + 1;
    let mut saw_matrix = false;
    while i < lines.len() {
        let t = lines[i].trim();
        if t.is_empty() {
            i += 1;
            continue;
        }
        if t.starts_with("----") {
            if saw_matrix {
                break;
            }
            i += 1;
            continue;
        }
        if t.starts_with("IR SPECTRUM")
            || t.starts_with("RAMAN SPECTRUM")
            || t.starts_with("THERMOCHEMISTRY")
            || t.starts_with("TIMINGS")
        {
            break;
        }
        // Header row of integer column indices: "0   1   2   3   4   5"
        let hdr_cols: Vec<&str> = t.split_whitespace().collect();
        let col_ids: Vec<usize> = hdr_cols
            .iter()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        if !col_ids.is_empty() && col_ids.len() == hdr_cols.len() {
            if i + 1 < lines.len() {
                let next_cols: Vec<&str> = lines[i + 1].split_whitespace().collect();
                if next_cols.len() == 1 + col_ids.len()
                    && next_cols[0].parse::<usize>().ok() == Some(0)
                {
                    saw_matrix = true;
                    i += 1;
                    while i < lines.len() {
                        let rc: Vec<&str> = lines[i].split_whitespace().collect();
                        if rc.len() != 1 + col_ids.len() {
                            break;
                        }
                        let Ok(coord_idx) = rc[0].parse::<usize>() else {
                            break;
                        };
                        if coord_idx >= MAX_VIB_ATOMS * 3 {
                            return Vec::new();
                        }
                        let mut vals_ok = true;
                        let mut parsed = Vec::with_capacity(col_ids.len());
                        for v in &rc[1..] {
                            match v.parse::<f64>() {
                                Ok(f) if f.is_finite() => parsed.push(f),
                                _ => {
                                    vals_ok = false;
                                    break;
                                }
                            }
                        }
                        if !vals_ok {
                            break;
                        }
                        for (c_pos, &mode_id) in col_ids.iter().enumerate() {
                            let vec_ref = matrix.entry(mode_id).or_default();
                            if vec_ref.len() <= coord_idx {
                                vec_ref.resize(coord_idx + 1, 0.0);
                            }
                            vec_ref[coord_idx] = parsed[c_pos];
                        }
                        if coord_idx + 1 > max_coord {
                            max_coord = coord_idx + 1;
                        }
                        i += 1;
                    }
                    continue;
                }
            }
        } else if saw_matrix {
            break;
        }
        i += 1;
    }

    if max_coord == 0 || !max_coord.is_multiple_of(3) {
        return Vec::new();
    }
    let n_atoms = max_coord / 3;
    if n_atoms == 0 || n_atoms > MAX_VIB_ATOMS {
        return Vec::new();
    }

    let ir_peaks = parse_orca_ir_peaks(output);
    let raman_peaks = parse_orca_raman_peaks(output);
    let match_int = |peaks: &[SpectrumPeak], f: f64| -> Option<f64> {
        peaks
            .iter()
            .min_by(|a, b| (a.x_value - f).abs().total_cmp(&(b.x_value - f).abs()))
            .filter(|p| (p.x_value - f).abs() <= 1.0)
            .map(|p| p.intensity)
    };

    let mut modes = Vec::new();
    for (mode_id, freq) in freq_map {
        // Skip pure translational/rotational zero modes
        if freq.abs() <= 1e-3 {
            continue;
        }
        let Some(raw) = matrix.get(&mode_id) else {
            continue;
        };
        if raw.len() < n_atoms * 3 {
            continue;
        }
        let mut displacements = Vec::with_capacity(n_atoms);
        for a in 0..n_atoms {
            displacements.push([raw[a * 3], raw[a * 3 + 1], raw[a * 3 + 2]]);
        }
        let idx = modes.len() + 1;
        let is_imag = freq < 0.0;
        modes.push(VibrationalMode {
            index: idx,
            frequency_cm1: freq,
            ir_intensity: match_int(&ir_peaks, freq),
            raman_activity: match_int(&raman_peaks, freq),
            is_imaginary: is_imag,
            label: if is_imag {
                format!("Mode {idx} ({freq:.1} cm⁻¹ 虚频)")
            } else {
                format!("Mode {idx} ({freq:.1} cm⁻¹)")
            },
            displacements,
        });
    }
    modes
}
