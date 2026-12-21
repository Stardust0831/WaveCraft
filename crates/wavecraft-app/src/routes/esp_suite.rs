use axum::{extract::State, http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use wavecraft_core::parser::{
    compute_esp_histogram_from_vtx_pdb, generate_vmd_esp_tcl_with_options,
    parse_esp_extrema_from_pdb, parse_esp_surfarea_txt, parse_esp_surface, EspHistogramBin,
    EspSurfaceExtremum, EspSurfaceResult, VmdEspOptions,
};

use crate::security::strip_matching_outer_quotes;
use crate::state::{err_resp, resolve_multiwfn_timeout, ApiError, AppState};
use crate::require_wavefunction_file;

#[derive(Deserialize)]
pub(crate) struct EspSuiteLoadReq {
    dir_path: String,
    bin_width: Option<f64>,
    x_min: Option<f64>,
    x_max: Option<f64>,
    isovalue: Option<f64>,
    color_low_au: Option<f64>,
    color_high_au: Option<f64>,
}

#[derive(Deserialize)]
pub(crate) struct EspSuiteRebinReq {
    vtx_pdb_path: String,
    bin_width: Option<f64>,
    x_min: Option<f64>,
    x_max: Option<f64>,
}

#[derive(Deserialize)]
pub(crate) struct EspSuiteTclReq {
    prefix: String,
    isovalue: Option<f64>,
    color_low_au: Option<f64>,
    color_high_au: Option<f64>,
    color_method: Option<String>,
    material: Option<String>,
    opacity: Option<f64>,
    resolution: Option<u32>,
    show_extrema: Option<bool>,
    mol_pdb: Option<String>,
    density_cub: Option<String>,
    totesp_cub: Option<String>,
    surfanalysis_pdb: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct EspSuiteRunMenu12Req {
    file_path: String,
    isovalue: Option<f64>,
    grid_spacing: Option<f64>,
    fragment: Option<String>,
    range_min_kcal: Option<f64>,
    range_max_kcal: Option<f64>,
    n_bins: Option<usize>,
    export_cubes: Option<bool>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
pub(crate) struct EspSuiteParseTextReq {
    label: Option<String>,
    sum_text: Option<String>,
    surfarea_text: Option<String>,
}

fn find_matching_file(dir: &Path, suffixes: &[&str], exact_names: &[&str]) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut matches = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let lower = name.to_ascii_lowercase();
        if exact_names.iter().any(|ex| lower == *ex)
            || suffixes.iter().any(|sf| lower.ends_with(sf))
        {
            matches.push(p);
        }
    }
    matches.sort();
    matches.into_iter().next()
}

fn infer_prefix(dir: &Path, found_files: &[Option<&PathBuf>]) -> String {
    for p in found_files.iter().flatten() {
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        for suf in [
            "_sum.txt",
            "_surfarea.txt",
            "_vtx.pdb",
            "_surfanalysis.pdb",
            "_density.cub",
            "_totesp.cub",
            "_mol.pdb",
        ] {
            if let Some(stem) = name.strip_suffix(suf) {
                if !stem.is_empty() {
                    return stem.to_string();
                }
            }
        }
    }
    dir.parent()
        .and_then(|pp| pp.file_name())
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("esp"))
        .or_else(|| dir.file_name().and_then(|n| n.to_str()))
        .unwrap_or("molecule")
        .to_string()
}

fn sanitize_label(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.trim_matches('_').is_empty() {
        "molecule".to_string()
    } else {
        s
    }
}

fn sanitize_fragment_expr(raw: Option<&str>) -> String {
    let s = raw.unwrap_or("all").trim();
    if s.is_empty() || s.eq_ignore_ascii_case("all") {
        return "all".to_string();
    }
    let clean: String = s
        .chars()
        .filter(|c| c.is_ascii_digit() || matches!(c, ',' | '-' | ' '))
        .collect();
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        "all".to_string()
    } else {
        trimmed.to_string()
    }
}

fn extract_summary_block(stdout: &str) -> String {
    if let Some(start) = stdout.find("Summary of surface analysis") {
        let slice = &stdout[start.saturating_sub(24)..];
        if let Some(end) = slice.find("Post-processing menu") {
            return slice[..end.saturating_sub(24)].trim().to_string();
        }
        return slice.chars().take(4096).collect();
    }
    String::new()
}

fn extract_surfarea_block(stdout: &str) -> String {
    if let Some(start) = stdout.find("Note: Area unit is in Angstrom^2") {
        let slice = &stdout[start..];
        if let Some(end) = slice.find("Post-processing menu") {
            return slice[..end.saturating_sub(24)].trim().to_string();
        }
        return slice.chars().take(4096).collect();
    }
    String::new()
}

struct EspDatasetFiles {
    sum_file: Option<PathBuf>,
    surfarea_file: Option<PathBuf>,
    vtx_file: Option<PathBuf>,
    extrema_file: Option<PathBuf>,
    mol_pdb: Option<PathBuf>,
    density_cub: Option<PathBuf>,
    totesp_cub: Option<PathBuf>,
    fchk_file: Option<PathBuf>,
}

struct EspDatasetParts<'a> {
    label: String,
    dir_path: &'a Path,
    files: EspDatasetFiles,
    descriptors: EspSurfaceResult,
    surfarea_bins: Vec<EspHistogramBin>,
    vtx_bins: Vec<EspHistogramBin>,
    vtx_count: usize,
    vtx_min_kcal: f64,
    vtx_max_kcal: f64,
    all_extrema: Vec<EspSurfaceExtremum>,
    iso: f64,
    color_low_au: f64,
    color_high_au: f64,
    duration_ms: Option<u128>,
    source_mode: &'a str,
}

fn build_dataset_json(parts: EspDatasetParts<'_>) -> serde_json::Value {
    let extrema_total = parts.all_extrema.len();
    let max_count = parts.all_extrema.iter().filter(|e| e.kind == "max").count();
    let min_count = parts.all_extrema.iter().filter(|e| e.kind == "min").count();
    let extrema: Vec<EspSurfaceExtremum> = parts.all_extrema.into_iter().take(300).collect();

    let base_name = |opt: &Option<PathBuf>| -> Option<String> {
        opt.as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
    };
    let mol_base = base_name(&parts.files.mol_pdb);
    let dens_base = base_name(&parts.files.density_cub);
    let esp_base = base_name(&parts.files.totesp_cub);
    let ext_base = base_name(&parts.files.extrema_file);
    let vmd_tcl = generate_vmd_esp_tcl_with_options(&VmdEspOptions {
        prefix: &parts.label,
        isovalue: parts.iso,
        color_low_au: parts.color_low_au,
        color_high_au: parts.color_high_au,
        color_method: "BWR",
        material: "EdgyGlass",
        opacity: 0.70,
        resolution: 1600,
        show_extrema: true,
        mol_pdb: mol_base.as_deref(),
        density_cub: dens_base.as_deref(),
        totesp_cub: esp_base.as_deref(),
        surfanalysis_pdb: ext_base.as_deref(),
    });

    let histogram = if !parts.vtx_bins.is_empty() && parts.vtx_count > 0 {
        parts.vtx_bins
    } else {
        parts.surfarea_bins.clone()
    };

    serde_json::json!({
        "ok": true,
        "source_mode": parts.source_mode,
        "duration_ms": parts.duration_ms,
        "label": parts.label,
        "dir_path": parts.dir_path.to_string_lossy(),
        "files": {
            "sum_txt": parts.files.sum_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "surfarea_txt": parts.files.surfarea_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "vtx_pdb": parts.files.vtx_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "surfanalysis_pdb": parts.files.extrema_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "mol_pdb": parts.files.mol_pdb.as_ref().map(|p| p.to_string_lossy().to_string()),
            "density_cub": parts.files.density_cub.as_ref().map(|p| p.to_string_lossy().to_string()),
            "totesp_cub": parts.files.totesp_cub.as_ref().map(|p| p.to_string_lossy().to_string()),
            "fchk": parts.files.fchk_file.as_ref().map(|p| p.to_string_lossy().to_string()),
        },
        "descriptors": parts.descriptors,
        "histogram": histogram,
        "surfarea_bins": parts.surfarea_bins,
        "vtx_count": parts.vtx_count,
        "vtx_min_kcal": if parts.vtx_count > 0 { Some(parts.vtx_min_kcal) } else { None },
        "vtx_max_kcal": if parts.vtx_count > 0 { Some(parts.vtx_max_kcal) } else { None },
        "extrema": extrema,
        "extrema_stats": {
            "total": extrema_total,
            "max_count": max_count,
            "min_count": min_count,
        },
        "vmd_tcl": vmd_tcl,
    })
}

/// Universal one-click Multiwfn Menu 12 quantitative ESP surface workflow:
/// computes surface descriptors, native `12 -> 0 -> 9` area histogram (arbitrary `n_bins` & range),
/// `surfanalysis.pdb` extrema, `mol.pdb`, `vtx.pdb` (for instant re-binning), optional cubes,
/// and saves `sum.txt`, `surfarea.txt`, and portable `draw_ESP.tcl` cleanly in the run directory.
pub(crate) async fn esp_suite_run_menu12_handler(
    State(state): State<AppState>,
    Json(req): Json<EspSuiteRunMenu12Req>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let clean_path = strip_matching_outer_quotes(req.file_path.trim());
    require_wavefunction_file(clean_path, "ESP 出版级定量工作流 (Menu 12)")?;

    let iso = req.isovalue.unwrap_or(0.001).clamp(0.0001, 0.1);
    let spacing = req.grid_spacing.unwrap_or(0.25).clamp(0.10, 0.50);
    let fragment = sanitize_fragment_expr(req.fragment.as_deref());
    let (mut lo, mut hi) = (
        req.range_min_kcal.unwrap_or(-45.0),
        req.range_max_kcal.unwrap_or(45.0),
    );
    if !lo.is_finite() || !hi.is_finite() || hi <= lo {
        lo = -45.0;
        hi = 45.0;
    }
    let n_bins = req.n_bins.unwrap_or(10).clamp(2, 100);
    let export_cubes = req.export_cubes.unwrap_or(false);

    let stem = Path::new(&clean_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("molecule");
    let label = sanitize_label(stem);
    let mol_pdb_name = format!("{label}_mol.pdb");

    // Verified verbatim against Multiwfn 2026.12.11:
    // 12 -> 1 -> 1 -> iso -> 3 -> spacing -> 0 -> 2 (surfanalysis.pdb) -> 5 (mol.pdb)
    //    -> 6 (vtx.pdb) -> 9 -> fragment -> lo,hi -> n_bins -> 3 (kcal/mol)
    //    -> [optional -2 (surf.cub), 13 (mapfunc.cub)] -> -1 -> -1 -> q
    let mut cmds: Vec<String> = vec![
        "12".into(),
        "1".into(),
        "1".into(),
        format!("{iso:.5}"),
        "3".into(),
        format!("{spacing:.3}"),
        "0".into(),
        "2".into(),
        "5".into(),
        mol_pdb_name.clone(),
        "6".into(),
        "9".into(),
        fragment,
        format!("{lo:.2},{hi:.2}"),
        n_bins.to_string(),
        "3".into(), // unit 3 = kcal/mol (1: a.u., 2: eV, 3: kcal/mol)
    ];
    if export_cubes {
        cmds.push("-2".into()); // surf.cub
        cmds.push("13".into()); // mapfunc.cub
    }
    cmds.push("-1".into());
    cmds.push("-1".into());
    cmds.push("q".into());

    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(clean_path, &cmds, "ESP 出版级定量工作流 (Menu 12)", timeout_secs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let run_dir = PathBuf::from(&res.run_dir);
    let descriptors = parse_esp_surface(&res.stdout);
    let summary_text = extract_summary_block(&res.stdout);
    let surfarea_text = extract_surfarea_block(&res.stdout);
    let surfarea_bins = parse_esp_surfarea_txt(&surfarea_text);

    let sum_file = if !summary_text.is_empty() {
        let p = run_dir.join(format!("{label}_sum.txt"));
        let _ = fs::write(&p, &summary_text);
        Some(p)
    } else {
        None
    };
    let surfarea_file = if !surfarea_text.is_empty() {
        let p = run_dir.join(format!("{label}_surfarea.txt"));
        let _ = fs::write(&p, &surfarea_text);
        Some(p)
    } else {
        None
    };

    let vtx_file = find_matching_file(&run_dir, &["_vtx.pdb"], &["vtx.pdb"]);
    let extrema_file =
        find_matching_file(&run_dir, &["_surfanalysis.pdb"], &["surfanalysis.pdb"]);
    let mol_pdb = {
        let exact = run_dir.join(&mol_pdb_name);
        if exact.is_file() {
            Some(exact)
        } else {
            find_matching_file(&run_dir, &["_mol.pdb"], &["mol.pdb"])
        }
    };
    let density_cub = find_matching_file(&run_dir, &["_density.cub", "_surf.cub"], &["density.cub", "surf.cub"]);
    let totesp_cub = find_matching_file(
        &run_dir,
        &["_totesp.cub", "_esp.cub", "_mapfunc.cub"],
        &["totesp.cub", "esp.cub", "mapfunc.cub"],
    );

    let bin_width = ((hi - lo) / n_bins as f64).clamp(0.5, 25.0);
    let (vtx_bins, vtx_count, vtx_min_kcal, vtx_max_kcal) = if let Some(ref p) = vtx_file {
        match File::open(p) {
            Ok(f) => compute_esp_histogram_from_vtx_pdb(
                BufReader::with_capacity(256 * 1024, f),
                bin_width,
                lo,
                hi,
            ),
            Err(_) => (Vec::new(), 0, 0.0, 0.0),
        }
    } else {
        (Vec::new(), 0, 0.0, 0.0)
    };

    let all_extrema = if let Some(ref p) = extrema_file {
        let text = fs::read_to_string(p).unwrap_or_default();
        parse_esp_extrema_from_pdb(&text)
    } else {
        Vec::new()
    };

    let color_low_au = descriptors
        .vs_min_kcal
        .map(|v| (v / 627.509474).max(-0.08))
        .unwrap_or(-0.042);
    let color_high_au = descriptors
        .vs_max_kcal
        .map(|v| (v / 627.509474).min(0.08))
        .unwrap_or(0.028);

    let payload = build_dataset_json(EspDatasetParts {
        label: label.clone(),
        dir_path: &run_dir,
        files: EspDatasetFiles {
            sum_file,
            surfarea_file,
            vtx_file,
            extrema_file,
            mol_pdb,
            density_cub,
            totesp_cub,
            fchk_file: Some(PathBuf::from(clean_path)),
        },
        descriptors,
        surfarea_bins,
        vtx_bins,
        vtx_count,
        vtx_min_kcal,
        vtx_max_kcal,
        all_extrema,
        iso,
        color_low_au,
        color_high_au,
        duration_ms: Some(res.duration_ms as u128),
        source_mode: "menu12-live",
    });

    if let Some(tcl) = payload.get("vmd_tcl").and_then(|v| v.as_str()) {
        let _ = fs::write(run_dir.join(format!("{label}_draw_ESP.tcl")), tcl);
    }

    Ok(Json(payload))
}

/// Auto-discover and parse an existing Multiwfn ESP output folder with zero recompute.
pub(crate) async fn esp_suite_load_folder_handler(
    Json(req): Json<EspSuiteLoadReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let clean = strip_matching_outer_quotes(req.dir_path.trim());
    let mut target = PathBuf::from(&clean);
    if target.is_file() {
        if let Some(parent) = target.parent() {
            target = parent.to_path_buf();
        }
    }
    if !target.is_dir() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("目录不存在: {}", target.display()),
        ));
    }

    let sum_file = find_matching_file(&target, &["_sum.txt"], &["sum.txt"]);
    let surfarea_file = find_matching_file(&target, &["_surfarea.txt"], &["surfarea.txt"]);
    let vtx_file = find_matching_file(&target, &["_vtx.pdb"], &["vtx.pdb"]);
    let extrema_file =
        find_matching_file(&target, &["_surfanalysis.pdb"], &["surfanalysis.pdb"]);
    let mol_pdb = find_matching_file(&target, &["_mol.pdb"], &["mol.pdb"]);
    let density_cub = find_matching_file(
        &target,
        &["_density.cub", "_surf.cub"],
        &["density.cub", "surf.cub"],
    );
    let totesp_cub = find_matching_file(
        &target,
        &["_totesp.cub", "_esp.cub", "_mapfunc.cub"],
        &["totesp.cub", "esp.cub", "mapfunc.cub"],
    );
    let fchk_file = find_matching_file(&target, &[".fchk", ".fch", ".wfn", ".wfx"], &[]);

    if sum_file.is_none() && surfarea_file.is_none() && vtx_file.is_none() && extrema_file.is_none()
    {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "未在该目录检测到 Multiwfn ESP 输出文件（sum.txt / surfarea.txt / vtx.pdb / surfanalysis.pdb）",
        ));
    }

    let label = infer_prefix(
        &target,
        &[
            sum_file.as_ref(),
            surfarea_file.as_ref(),
            vtx_file.as_ref(),
            extrema_file.as_ref(),
        ],
    );

    let descriptors = if let Some(ref p) = sum_file {
        let text = fs::read_to_string(p).unwrap_or_default();
        parse_esp_surface(&text)
    } else {
        EspSurfaceResult::default()
    };

    let surfarea_bins = if let Some(ref p) = surfarea_file {
        let text = fs::read_to_string(p).unwrap_or_default();
        parse_esp_surfarea_txt(&text)
    } else {
        Vec::new()
    };

    let bin_width = req.bin_width.unwrap_or(5.0);
    let x_min = req.x_min.unwrap_or(-35.0);
    let x_max = req.x_max.unwrap_or(35.0);

    let (vtx_bins, vtx_count, vtx_min_kcal, vtx_max_kcal) = if let Some(ref p) = vtx_file {
        match File::open(p) {
            Ok(f) => compute_esp_histogram_from_vtx_pdb(
                BufReader::with_capacity(256 * 1024, f),
                bin_width,
                x_min,
                x_max,
            ),
            Err(_) => (Vec::new(), 0, 0.0, 0.0),
        }
    } else {
        (Vec::new(), 0, 0.0, 0.0)
    };

    let all_extrema = if let Some(ref p) = extrema_file {
        let text = fs::read_to_string(p).unwrap_or_default();
        parse_esp_extrema_from_pdb(&text)
    } else {
        Vec::new()
    };

    let iso = req.isovalue.unwrap_or(0.001);
    let color_low_au = req.color_low_au.unwrap_or(-0.042);
    let color_high_au = req.color_high_au.unwrap_or(0.028);

    Ok(Json(build_dataset_json(EspDatasetParts {
        label,
        dir_path: &target,
        files: EspDatasetFiles {
            sum_file,
            surfarea_file,
            vtx_file,
            extrema_file,
            mol_pdb,
            density_cub,
            totesp_cub,
            fchk_file,
        },
        descriptors,
        surfarea_bins,
        vtx_bins,
        vtx_count,
        vtx_min_kcal,
        vtx_max_kcal,
        all_extrema,
        iso,
        color_low_au,
        color_high_au,
        duration_ms: None,
        source_mode: "folder",
    })))
}

/// Parse user-pasted Multiwfn Menu 12 summary / `surfarea.txt` text without needing files on disk.
pub(crate) async fn esp_suite_parse_text_handler(
    Json(req): Json<EspSuiteParseTextReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let sum_text = req.sum_text.unwrap_or_default();
    let surfarea_text = req.surfarea_text.unwrap_or_default();
    if sum_text.trim().is_empty() && surfarea_text.trim().is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "请至少粘贴一段 Multiwfn Summary 或 surfarea.txt 区间表文本",
        ));
    }
    let descriptors = parse_esp_surface(&sum_text);
    // Allow pasting the full Multiwfn stdout into either box
    let mut surfarea_bins = parse_esp_surfarea_txt(&surfarea_text);
    if surfarea_bins.is_empty() && !sum_text.is_empty() {
        surfarea_bins = parse_esp_surfarea_txt(&sum_text);
    }
    if surfarea_bins.is_empty()
        && descriptors.vs_min_kcal.is_none()
        && descriptors.overall_area_angstrom2.is_none()
    {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "未能从粘贴文本中识别出有效的 ESP 描述符或 Begin/End/Center/Area/% 区间行",
        ));
    }
    let label = sanitize_label(req.label.as_deref().unwrap_or("pasted_mol"));
    Ok(Json(build_dataset_json(EspDatasetParts {
        label,
        dir_path: Path::new("."),
        files: EspDatasetFiles {
            sum_file: None,
            surfarea_file: None,
            vtx_file: None,
            extrema_file: None,
            mol_pdb: None,
            density_cub: None,
            totesp_cub: None,
            fchk_file: None,
        },
        descriptors,
        surfarea_bins,
        vtx_bins: Vec::new(),
        vtx_count: 0,
        vtx_min_kcal: 0.0,
        vtx_max_kcal: 0.0,
        all_extrema: Vec::new(),
        iso: 0.001,
        color_low_au: -0.042,
        color_high_au: 0.028,
        duration_ms: None,
        source_mode: "pasted-text",
    })))
}

/// Instant re-binning of a Multiwfn `vtx.pdb` ESP surface vertex file.
pub(crate) async fn esp_suite_rebin_handler(
    Json(req): Json<EspSuiteRebinReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let clean = strip_matching_outer_quotes(req.vtx_pdb_path.trim());
    let p = PathBuf::from(&clean);
    if !p.is_file() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("未找到 vtx.pdb: {}", p.display()),
        ));
    }
    let f =
        File::open(&p).map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("打开失败: {e}")))?;
    let reader = BufReader::with_capacity(256 * 1024, f);
    let (bins, count, vmin, vmax) = compute_esp_histogram_from_vtx_pdb(
        reader,
        req.bin_width.unwrap_or(5.0),
        req.x_min.unwrap_or(-35.0),
        req.x_max.unwrap_or(35.0),
    );
    Ok(Json(serde_json::json!({
        "ok": true,
        "histogram": bins,
        "vtx_count": count,
        "vtx_min_kcal": if count > 0 { Some(vmin) } else { None },
        "vtx_max_kcal": if count > 0 { Some(vmax) } else { None },
    })))
}

/// Generate a universal, portable relative-path VMD ESP rendering script.
pub(crate) async fn esp_suite_vmd_tcl_handler(
    Json(req): Json<EspSuiteTclReq>,
) -> impl IntoResponse {
    let tcl = generate_vmd_esp_tcl_with_options(&VmdEspOptions {
        prefix: &req.prefix,
        isovalue: req.isovalue.unwrap_or(0.001),
        color_low_au: req.color_low_au.unwrap_or(-0.042),
        color_high_au: req.color_high_au.unwrap_or(0.028),
        color_method: req.color_method.as_deref().unwrap_or("BWR"),
        material: req.material.as_deref().unwrap_or("EdgyGlass"),
        opacity: req.opacity.unwrap_or(0.70),
        resolution: req.resolution.unwrap_or(1600),
        show_extrema: req.show_extrema.unwrap_or(true),
        mol_pdb: req.mol_pdb.as_deref(),
        density_cub: req.density_cub.as_deref(),
        totesp_cub: req.totesp_cub.as_deref(),
        surfanalysis_pdb: req.surfanalysis_pdb.as_deref(),
    });
    Json(serde_json::json!({
        "ok": true,
        "filename": format!("{}_draw_ESP.tcl", sanitize_label(&req.prefix)),
        "vmd_tcl": tcl,
    }))
}
