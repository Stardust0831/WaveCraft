use std::io::BufRead;

use super::*;

pub fn parse_xyz_text(text: &str) -> Vec<Atom3D> {
    let mut atoms = Vec::new();
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() >= 3 {
        if let Ok(natoms) = lines[0].trim().parse::<usize>() {
            for (idx, line) in lines.iter().skip(2).take(natoms).enumerate() {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 4 {
                    if let (Ok(x), Ok(y), Ok(z)) = (
                        parts[1].parse::<f64>(),
                        parts[2].parse::<f64>(),
                        parts[3].parse::<f64>(),
                    ) {
                        atoms.push(make_atom(idx + 1, parts[0], x, y, z));
                    }
                }
            }
            if !atoms.is_empty() {
                return atoms;
            }
        }
    }

    // Fallback generic "Elem X Y Z" line match
    let re = cached_re!(r"^\s*([A-Za-z]{1,3})\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s*$");
    for line in lines {
        if let Some(caps) = re.captures(line) {
            let sym = &caps[1];
            let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
        }
    }
    atoms
}

pub(super) fn parse_xyz_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut lines = LossyLines::new(reader);
    let mut atoms = Vec::new();

    let first_line = lines.next().unwrap_or_default();
    if let Ok(natoms) = first_line.trim().parse::<usize>() {
        let comment = lines.next().unwrap_or_default();
        if !comment.trim().is_empty() {
            summary.title = Some(comment.trim().to_string());
        }
        for (idx, line) in lines.take(natoms).enumerate() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                if let (Ok(x), Ok(y), Ok(z)) = (
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                ) {
                    atoms.push(make_atom(idx + 1, parts[0], x, y, z));
                }
            }
        }
    } else {
        let re = cached_re!(r"^\s*([A-Za-z]{1,3})\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)\s*$");
        if let Some(caps) = re.captures(&first_line) {
            let sym = &caps[1];
            let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
            atoms.push(make_atom(1, sym, x, y, z));
        }
        for line in lines {
            if let Some(caps) = re.captures(&line) {
                let sym = &caps[1];
                let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

pub(super) fn parse_pdb_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();

    for line in LossyLines::new(reader) {
        if line.starts_with("CRYST1") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 7 {
                if let (Ok(a), Ok(b), Ok(c), Ok(al), Ok(be), Ok(ga)) = (
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                    parts[3].parse::<f64>(),
                    parts[4].parse::<f64>(),
                    parts[5].parse::<f64>(),
                    parts[6].parse::<f64>(),
                ) {
                    if a > 0.1 && b > 0.1 && c > 0.1 {
                        let sg = line
                            .get(55..66)
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                        summary.unit_cell = Some(UnitCell {
                            a,
                            b,
                            c,
                            alpha: al,
                            beta: be,
                            gamma: ga,
                            vectors: unit_cell_vectors(a, b, c, al, be, ga),
                            space_group: sg,
                            source: "PDB CRYST1".to_string(),
                        });
                    }
                }
            }
        } else if line.starts_with("ATOM  ") || line.starts_with("HETATM") {
            if let (Some(xs), Some(ys), Some(zs)) =
                (line.get(30..38), line.get(38..46), line.get(46..54))
            {
                let x = xs.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
                let y = ys.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
                let z = zs.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
                let elem = if let Some(es) = line.get(76..78).filter(|s| !s.trim().is_empty()) {
                    es.trim()
                } else if let Some(an) = line.get(12..16) {
                    an.trim().trim_start_matches(|c: char| c.is_ascii_digit())
                } else {
                    "C"
                };
                let sym = elem.chars().take(2).collect::<String>();
                atoms.push(make_atom(atoms.len() + 1, &sym, x, y, z));
            } else {
                // Non-ASCII / non-standard column fallback without UTF-8 byte-boundary panic
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 8 {
                    if let (Ok(x), Ok(y), Ok(z)) = (
                        parts[5].parse::<f64>(),
                        parts[6].parse::<f64>(),
                        parts[7].parse::<f64>(),
                    ) {
                        if x.is_finite() && y.is_finite() && z.is_finite() {
                            let raw_sym = parts.last().copied().unwrap_or(parts[2]);
                            let clean_sym = raw_sym
                                .trim_start_matches(|c: char| c.is_ascii_digit())
                                .chars()
                                .take(2)
                                .collect::<String>();
                            atoms.push(make_atom(atoms.len() + 1, &clean_sym, x, y, z));
                        }
                    }
                }
            }
        } else if (line.starts_with("ENDMDL") || line.starts_with("END   ")) && !atoms.is_empty() {
            break;
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

fn parse_cif_number(tok: &str) -> Option<f64> {
    // Strip CIF uncertainty parentheses like "0.1234(5)" -> "0.1234"
    let clean = tok.split('(').next()?.trim();
    clean.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn clean_cif_element(raw: &str) -> String {
    let mut s = String::new();
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphabetic() {
            s.push(ch);
            if s.len() >= 2 {
                break;
            }
        } else {
            break;
        }
    }
    if s.is_empty() { "C".to_string() } else { s }
}

fn split_cif_tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() || chars[i] == '#' {
            break;
        }
        if chars[i] == '\'' || chars[i] == '"' {
            let q = chars[i];
            i += 1;
            let mut tok = String::new();
            while i < chars.len() && chars[i] != q {
                tok.push(chars[i]);
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
            out.push(tok);
        } else {
            let mut tok = String::new();
            while i < chars.len() && !chars[i].is_whitespace() {
                tok.push(chars[i]);
                i += 1;
            }
            out.push(tok);
        }
    }
    out
}

pub(super) fn parse_cif_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();
    let (mut a, mut b, mut c) = (None, None, None);
    let (mut alpha, mut beta, mut gamma) = (Some(90.0), Some(90.0), Some(90.0));
    let mut space_group: Option<String> = None;

    let mut in_loop = false;
    let mut loop_cols: Vec<String> = Vec::new();
    let mut atom_loop_active = false;
    let mut reading_atom_rows = false;
    let mut frac_atoms: Vec<(String, f64, f64, f64)> = Vec::new();

    for line in LossyLines::new(reader) {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if t.eq_ignore_ascii_case("loop_") {
            in_loop = true;
            loop_cols.clear();
            atom_loop_active = false;
            reading_atom_rows = false;
            continue;
        }
        if t.starts_with('_') {
            if in_loop && !reading_atom_rows {
                let col = t.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
                if col == "_atom_site_fract_x" {
                    atom_loop_active = true;
                }
                loop_cols.push(col);
                continue;
            }
            in_loop = false;
            atom_loop_active = false;
            reading_atom_rows = false;
            loop_cols.clear();
            let toks = split_cif_tokens(t);
            if toks.len() >= 2 {
                let key = toks[0].to_ascii_lowercase();
                let val = &toks[1];
                match key.as_str() {
                    "_cell_length_a" => a = parse_cif_number(val),
                    "_cell_length_b" => b = parse_cif_number(val),
                    "_cell_length_c" => c = parse_cif_number(val),
                    "_cell_angle_alpha" => alpha = parse_cif_number(val),
                    "_cell_angle_beta" => beta = parse_cif_number(val),
                    "_cell_angle_gamma" => gamma = parse_cif_number(val),
                    "_symmetry_space_group_name_h-m" | "_space_group_name_h-m_alt" => {
                        let sg = val.trim();
                        if !sg.is_empty() && sg != "?" {
                            space_group = Some(sg.to_string());
                        }
                    }
                    _ => {}
                }
            }
            continue;
        }
        if t.starts_with("data_") {
            summary.title = Some(t.trim_start_matches("data_").to_string());
            in_loop = false;
            atom_loop_active = false;
            reading_atom_rows = false;
            continue;
        }
        if atom_loop_active && !loop_cols.is_empty() {
            reading_atom_rows = true;
            let toks = split_cif_tokens(t);
            if toks.len() >= loop_cols.len() {
                let idx_sym = loop_cols
                    .iter()
                    .position(|k| k == "_atom_site_type_symbol")
                    .or_else(|| loop_cols.iter().position(|k| k == "_atom_site_label"));
                let idx_x = loop_cols.iter().position(|k| k == "_atom_site_fract_x");
                let idx_y = loop_cols.iter().position(|k| k == "_atom_site_fract_y");
                let idx_z = loop_cols.iter().position(|k| k == "_atom_site_fract_z");
                if let (Some(is), Some(ix), Some(iy), Some(iz)) = (idx_sym, idx_x, idx_y, idx_z) {
                    if let (Some(fx), Some(fy), Some(fz)) = (
                        parse_cif_number(&toks[ix]),
                        parse_cif_number(&toks[iy]),
                        parse_cif_number(&toks[iz]),
                    ) {
                        frac_atoms.push((clean_cif_element(&toks[is]), fx, fy, fz));
                    }
                }
            }
        } else if in_loop {
            // Non-atom loop data row (e.g. _symmetry_equiv_pos_as_xyz): mark header ended
            // so subsequent single-value tags like _cell_length_a exit the loop properly.
            reading_atom_rows = true;
        }
    }

    if let (Some(la), Some(lb), Some(lc)) = (a, b, c) {
        let al = alpha.unwrap_or(90.0);
        let be = beta.unwrap_or(90.0);
        let ga = gamma.unwrap_or(90.0);
        let vecs = unit_cell_vectors(la, lb, lc, al, be, ga);
        summary.unit_cell = Some(UnitCell {
            a: la,
            b: lb,
            c: lc,
            alpha: al,
            beta: be,
            gamma: ga,
            vectors: vecs,
            space_group,
            source: "CIF".to_string(),
        });
        for (sym, fx, fy, fz) in frac_atoms {
            let x = fx * vecs[0][0] + fy * vecs[1][0] + fz * vecs[2][0];
            let y = fx * vecs[0][1] + fy * vecs[1][1] + fz * vecs[2][1];
            let z = fx * vecs[0][2] + fy * vecs[1][2] + fz * vecs[2][2];
            atoms.push(make_atom(atoms.len() + 1, &sym, x, y, z));
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

pub(super) fn parse_poscar_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let mut atoms = Vec::new();
    let lines: Vec<String> = LossyLines::new(reader).take(50_000).collect();
    if lines.len() < 8 {
        return (atoms, summary, Vec::new());
    }
    let title = lines[0].trim();
    if !title.is_empty() {
        summary.title = Some(title.to_string());
    }
    let Ok(raw_scale) = lines[1].trim().parse::<f64>() else {
        return (atoms, summary, Vec::new());
    };
    let mut vecs = [[0.0f64; 3]; 3];
    for i in 0..3 {
        let parts: Vec<f64> = lines[2 + i]
            .split_whitespace()
            .filter_map(|s| s.parse::<f64>().ok())
            .collect();
        if parts.len() < 3 {
            return (atoms, summary, Vec::new());
        }
        vecs[i] = [parts[0], parts[1], parts[2]];
    }
    let scale = if raw_scale < 0.0 {
        let det = vecs[0][0] * (vecs[1][1] * vecs[2][2] - vecs[1][2] * vecs[2][1])
            - vecs[0][1] * (vecs[1][0] * vecs[2][2] - vecs[1][2] * vecs[2][0])
            + vecs[0][2] * (vecs[1][0] * vecs[2][1] - vecs[1][1] * vecs[2][0]);
        if det.abs() > 1e-12 {
            ((-raw_scale) / det.abs()).cbrt()
        } else {
            1.0
        }
    } else {
        raw_scale
    };
    for v in &mut vecs {
        v[0] *= scale;
        v[1] *= scale;
        v[2] *= scale;
    }

    let mut cur = 5usize;
    let first_tok = lines[cur].split_whitespace().next().unwrap_or("");
    let (species, counts): (Vec<String>, Vec<usize>) = if first_tok.parse::<usize>().is_ok() {
        let cs: Vec<usize> = lines[cur]
            .split_whitespace()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        cur += 1;
        let sp: Vec<String> = (0..cs.len()).map(|_| "C".to_string()).collect();
        (sp, cs)
    } else {
        let sp: Vec<String> = lines[cur]
            .split_whitespace()
            .map(clean_cif_element)
            .collect();
        cur += 1;
        if cur >= lines.len() {
            return (atoms, summary, Vec::new());
        }
        let cs: Vec<usize> = lines[cur]
            .split_whitespace()
            .filter_map(|s| s.parse::<usize>().ok())
            .collect();
        cur += 1;
        (sp, cs)
    };
    if species.len() != counts.len() || cur >= lines.len() {
        return (atoms, summary, Vec::new());
    }

    if lines[cur].trim().to_ascii_lowercase().starts_with('s') {
        cur += 1;
        if cur >= lines.len() {
            return (atoms, summary, Vec::new());
        }
    }
    let coord_mode = lines[cur].trim().to_ascii_lowercase();
    let is_direct = coord_mode.starts_with('d');
    cur += 1;

    let (a, b, c, alpha, beta, gamma) = vectors_to_cell_params(vecs);
    summary.unit_cell = Some(UnitCell {
        a,
        b,
        c,
        alpha,
        beta,
        gamma,
        vectors: vecs,
        space_group: None,
        source: "POSCAR".to_string(),
    });

    for (sym, &cnt) in species.iter().zip(counts.iter()) {
        for _ in 0..cnt {
            if cur >= lines.len() {
                break;
            }
            let parts: Vec<f64> = lines[cur]
                .split_whitespace()
                .take(3)
                .filter_map(|s| s.parse::<f64>().ok())
                .collect();
            cur += 1;
            if parts.len() == 3 {
                let (x, y, z) = if is_direct {
                    (
                        parts[0] * vecs[0][0] + parts[1] * vecs[1][0] + parts[2] * vecs[2][0],
                        parts[0] * vecs[0][1] + parts[1] * vecs[1][1] + parts[2] * vecs[2][1],
                        parts[0] * vecs[0][2] + parts[1] * vecs[1][2] + parts[2] * vecs[2][2],
                    )
                } else {
                    (parts[0] * scale, parts[1] * scale, parts[2] * scale)
                };
                atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}

pub(super) fn parse_gjf_stream<R: BufRead>(reader: R) -> (Vec<Atom3D>, WavefunctionSummary, Vec<OrbitalInfo>) {
    let mut summary = WavefunctionSummary::default();
    let re_charge_mult = cached_re!(r"^\s*([-+]?\d+)\s+(\d+)\s*$");
    let re_geom = cached_re!(r"^\s*([A-Za-z]{1,2})\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s+([-+]?\d+\.?\d*(?:[eEdD][-+]?\d+)?)\s*$");

    let mut found_cm = false;
    let mut atoms = Vec::new();

    for line in LossyLines::new(reader) {
        let trimmed = line.trim();
        if !found_cm {
            if let Some(caps) = re_charge_mult.captures(trimmed) {
                summary.net_charge = caps[1].parse().ok();
                summary.multiplicity = caps[2].parse().ok();
                found_cm = true;
            }
        } else {
            if trimmed.is_empty() {
                if !atoms.is_empty() {
                    break;
                }
                continue;
            }
            if let Some(caps) = re_geom.captures(trimmed) {
                let sym = &caps[1];
                let x = caps[2].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let y = caps[3].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                let z = caps[4].replace(['d', 'D'], "e").parse::<f64>().unwrap_or(0.0);
                atoms.push(make_atom(atoms.len() + 1, sym, x, y, z));
            } else if !atoms.is_empty() {
                break;
            }
        }
    }

    summary.num_atoms = Some(atoms.len());
    summary.formula = Some(compute_formula(&atoms));
    (atoms, summary, Vec::new())
}
