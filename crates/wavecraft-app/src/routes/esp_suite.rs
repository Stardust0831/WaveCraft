use axum::{http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use wavecraft_core::parser::{
    compute_esp_histogram_from_vtx_pdb, generate_vmd_esp_tcl_with_files,
    parse_esp_extrema_from_pdb, parse_esp_surfarea_txt, parse_esp_surface, EspHistogramBin,
    EspSurfaceExtremum, EspSurfaceResult,
};

use crate::security::strip_matching_outer_quotes;
use crate::state::{err_resp, ApiError};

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
    mol_pdb: Option<String>,
    density_cub: Option<String>,
    totesp_cub: Option<String>,
    surfanalysis_pdb: Option<String>,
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

/// Auto-discover and parse an existing Multiwfn ESP output folder (`*_sum.txt`, `*_surfarea.txt`,
/// `*_vtx.pdb`, `*_surfanalysis.pdb`, `*_density.cub`, `*_totesp.cub`, `*.fchk`) with zero recompute.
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
    let extrema_file = find_matching_file(
        &target,
        &["_surfanalysis.pdb"],
        &["surfanalysis.pdb"],
    );
    let mol_pdb = find_matching_file(&target, &["_mol.pdb"], &["mol.pdb"]);
    let density_cub = find_matching_file(&target, &["_density.cub"], &["density.cub"]);
    let totesp_cub = find_matching_file(
        &target,
        &["_totesp.cub", "_esp.cub"],
        &["totesp.cub", "esp.cub"],
    );
    let fchk_file = find_matching_file(&target, &[".fchk", ".fch", ".wfn", ".wfx"], &[]);

    if sum_file.is_none() && surfarea_file.is_none() && vtx_file.is_none() && extrema_file.is_none() {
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

    let descriptors: EspSurfaceResult = if let Some(ref p) = sum_file {
        let text = fs::read_to_string(p).unwrap_or_default();
        parse_esp_surface(&text)
    } else {
        EspSurfaceResult::default()
    };

    let surfarea_bins: Vec<EspHistogramBin> = if let Some(ref p) = surfarea_file {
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
            Ok(f) => {
                let reader = BufReader::with_capacity(256 * 1024, f);
                compute_esp_histogram_from_vtx_pdb(reader, bin_width, x_min, x_max)
            }
            Err(_) => (Vec::new(), 0, 0.0, 0.0),
        }
    } else {
        (Vec::new(), 0, 0.0, 0.0)
    };

    let all_extrema: Vec<EspSurfaceExtremum> = if let Some(ref p) = extrema_file {
        let text = fs::read_to_string(p).unwrap_or_default();
        parse_esp_extrema_from_pdb(&text)
    } else {
        Vec::new()
    };
    let extrema_total = all_extrema.len();
    let max_count = all_extrema.iter().filter(|e| e.kind == "max").count();
    let min_count = all_extrema.iter().filter(|e| e.kind == "min").count();
    let extrema: Vec<EspSurfaceExtremum> = all_extrema.into_iter().take(300).collect();

    let iso = req.isovalue.unwrap_or(0.001);
    let color_low_au = req.color_low_au.unwrap_or(-0.042);
    let color_high_au = req.color_high_au.unwrap_or(0.028);
    let base_name = |opt: &Option<PathBuf>| -> Option<String> {
        opt.as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
    };
    let mol_base = base_name(&mol_pdb);
    let dens_base = base_name(&density_cub);
    let esp_base = base_name(&totesp_cub);
    let ext_base = base_name(&extrema_file);
    let vmd_tcl = generate_vmd_esp_tcl_with_files(
        &label,
        iso,
        color_low_au,
        color_high_au,
        mol_base.as_deref(),
        dens_base.as_deref(),
        esp_base.as_deref(),
        ext_base.as_deref(),
    );

    let histogram = if !vtx_bins.is_empty() && vtx_count > 0 {
        vtx_bins
    } else {
        surfarea_bins.clone()
    };

    Ok(Json(serde_json::json!({
        "ok": true,
        "label": label,
        "dir_path": target.to_string_lossy(),
        "files": {
            "sum_txt": sum_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "surfarea_txt": surfarea_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "vtx_pdb": vtx_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "surfanalysis_pdb": extrema_file.as_ref().map(|p| p.to_string_lossy().to_string()),
            "mol_pdb": mol_pdb.as_ref().map(|p| p.to_string_lossy().to_string()),
            "density_cub": density_cub.as_ref().map(|p| p.to_string_lossy().to_string()),
            "totesp_cub": totesp_cub.as_ref().map(|p| p.to_string_lossy().to_string()),
            "fchk": fchk_file.as_ref().map(|p| p.to_string_lossy().to_string()),
        },
        "descriptors": descriptors,
        "histogram": histogram,
        "surfarea_bins": surfarea_bins,
        "vtx_count": vtx_count,
        "vtx_min_kcal": if vtx_count > 0 { Some(vtx_min_kcal) } else { None },
        "vtx_max_kcal": if vtx_count > 0 { Some(vtx_max_kcal) } else { None },
        "extrema": extrema,
        "extrema_stats": {
            "total": extrema_total,
            "max_count": max_count,
            "min_count": min_count,
        },
        "vmd_tcl": vmd_tcl,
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
    let f = File::open(&p).map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("打开失败: {e}")))?;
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

/// Generate a portable relative-path VMD BWR EdgyGlass rendering script.
pub(crate) async fn esp_suite_vmd_tcl_handler(
    Json(req): Json<EspSuiteTclReq>,
) -> impl IntoResponse {
    let tcl = generate_vmd_esp_tcl_with_files(
        &req.prefix,
        req.isovalue.unwrap_or(0.001),
        req.color_low_au.unwrap_or(-0.042),
        req.color_high_au.unwrap_or(0.028),
        req.mol_pdb.as_deref(),
        req.density_cub.as_deref(),
        req.totesp_cub.as_deref(),
        req.surfanalysis_pdb.as_deref(),
    );
    Json(serde_json::json!({
        "ok": true,
        "filename": format!("{}_draw_ESP.tcl", req.prefix.trim()),
        "vmd_tcl": tcl,
    }))
}
