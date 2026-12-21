use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::security::{sanitize_report_filename, strip_matching_outer_quotes, validate_export_target_dir};
use crate::state::{err_resp, ApiError, AppState};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ArchiveBackupEntry {
    pub(crate) dest_path: String,
    pub(crate) backup_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ArchiveExportRecord {
    pub(crate) snapshot_id: String,
    pub(crate) timestamp: String,
    pub(crate) molecule_name: String,
    pub(crate) target_dir: String,
    pub(crate) files_written: Vec<String>,
    pub(crate) overwritten_backups: Vec<ArchiveBackupEntry>,
    pub(crate) rolled_back: bool,
    pub(crate) rolled_back_at: Option<String>,
}

fn archive_history_path(work_dir_root: &str) -> PathBuf {
    PathBuf::from(work_dir_root).join("archive_history.json")
}

fn load_archive_history(work_dir_root: &str) -> Vec<ArchiveExportRecord> {
    let p = archive_history_path(work_dir_root);
    let Ok(text) = fs::read_to_string(p) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

pub(crate) fn save_archive_history(work_dir_root: &str, records: &[ArchiveExportRecord]) -> Result<(), String> {
    let p = archive_history_path(work_dir_root);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建归档历史目录: {e}"))?;
    }
    let json = serde_json::to_string_pretty(records)
        .map_err(|e| format!("序列化归档历史失败: {e}"))?;
    fs::write(p, json).map_err(|e| format!("保存归档历史失败: {e}"))
}

fn backup_existing_file_before_write(
    dest: &Path,
    backup_dir: &Path,
    backups: &mut Vec<ArchiveBackupEntry>,
) {
    if !dest.is_file() {
        return;
    }
    if backups.iter().any(|b| Path::new(&b.dest_path) == dest) {
        return;
    }
    if fs::create_dir_all(backup_dir).is_err() {
        return;
    }
    let fname = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\0'], "_");
    let bak = backup_dir.join(format!("{:03}_{fname}", backups.len()));
    if fs::copy(dest, &bak).is_ok() {
        backups.push(ArchiveBackupEntry {
            dest_path: dest.to_string_lossy().to_string(),
            backup_path: bak.to_string_lossy().to_string(),
        });
    }
}

pub(crate) fn write_export_file_with_backup(
    dest: &Path,
    content: impl AsRef<[u8]>,
    backup_dir: &Path,
    backups: &mut Vec<ArchiveBackupEntry>,
    written: &mut Vec<String>,
) {
    backup_existing_file_before_write(dest, backup_dir, backups);
    if fs::write(dest, content).is_ok() {
        written.push(dest.to_string_lossy().to_string());
    }
}

fn copy_export_file_with_backup(
    src: &Path,
    dest: &Path,
    backup_dir: &Path,
    backups: &mut Vec<ArchiveBackupEntry>,
    written: &mut Vec<String>,
) {
    backup_existing_file_before_write(dest, backup_dir, backups);
    if fs::copy(src, dest).is_ok() {
        written.push(dest.to_string_lossy().to_string());
    }
}

pub(crate) fn execute_archive_rollback(
    work_dir_root: &str,
    snapshot_id: &str,
) -> Result<(usize, usize, String), (StatusCode, String)> {
    let mut history = load_archive_history(work_dir_root);
    let Some(idx) = history.iter().position(|r| r.snapshot_id == snapshot_id) else {
        return Err((
            StatusCode::NOT_FOUND,
            format!("未找到归档快照 {snapshot_id}"),
        ));
    };
    if history[idx].rolled_back {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("归档快照 {snapshot_id} 已经回滚过"),
        ));
    }

    let rec = history[idx].clone();
    let target_dir = PathBuf::from(&rec.target_dir);
    validate_export_target_dir(&target_dir)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let target_canon = fs::canonicalize(&target_dir)
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("归档目标目录不存在或无法访问: {e}")))?;
    let backup_root = PathBuf::from(work_dir_root).join("archive_backups");
    let backup_root_canon = fs::canonicalize(&backup_root).ok();

    let mut restored_dests = std::collections::HashSet::new();
    let mut restored_count = 0usize;
    let mut removed_count = 0usize;

    // 1. Restore overwritten files from backups (fail-closed path checks)
    for b in &rec.overwritten_backups {
        let dest = Path::new(&b.dest_path);
        let bak = Path::new(&b.backup_path);
        let Some(ref broot) = backup_root_canon else {
            continue;
        };
        let Ok(bak_canon) = fs::canonicalize(bak) else {
            continue;
        };
        if !bak_canon.starts_with(broot) || !bak_canon.is_file() {
            continue;
        }
        if let Some(parent) = dest.parent() {
            if let Ok(p_canon) = fs::canonicalize(parent) {
                if p_canon.starts_with(&target_canon) && fs::copy(&bak_canon, dest).is_ok() {
                    restored_dests.insert(b.dest_path.clone());
                    restored_count += 1;
                }
            }
        }
    }

    // 2. Remove newly created files from this snapshot (only within validated target_dir)
    for f in &rec.files_written {
        if restored_dests.contains(f) {
            continue;
        }
        let p = Path::new(f);
        if let Ok(p_canon) = fs::canonicalize(p) {
            if p_canon.starts_with(&target_canon) && p_canon.is_file() && fs::remove_file(&p_canon).is_ok() {
                removed_count += 1;
            }
        }
    }

    history[idx].rolled_back = true;
    history[idx].rolled_back_at = Some(chrono::Utc::now().to_rfc3339());
    save_archive_history(work_dir_root, &history)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let msg = format!(
        "已回滚归档批次 {snapshot_id}：恢复 {restored_count} 个被覆盖原文件，清理 {removed_count} 个本次新建文件"
    );
    Ok((restored_count, removed_count, msg))
}

#[derive(Deserialize)]
pub(crate) struct ExportSaveReq {
    file_path: String,
    pub(crate) target_dir: Option<String>,
    custom_filename: Option<String>,
    task_id: Option<String>,
    points: Option<Vec<wavecraft_core::parser::NciPoint>>,
    mesh: Option<wavecraft_core::cube::IsosurfaceMesh>,
    report_markdown: Option<String>,
    export_csv: Option<bool>,
    export_obj: Option<bool>,
    export_cubes: Option<bool>,
    export_report: Option<bool>,
    export_log: Option<bool>,
    export_xyz: Option<bool>,
    xyz_content: Option<String>,
    artifact_paths: Option<Vec<String>>,
    log_content: Option<String>,
}

pub(crate) async fn export_save_handler(
    State(state): State<AppState>,
    Json(req): Json<ExportSaveReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let source_path = PathBuf::from(&req.file_path);
    let target_dir = if let Some(td) = req.target_dir.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(td.trim())
    } else {
        source_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("wavecraft_exports"))
    };

    validate_export_target_dir(&target_dir)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    if let Err(e) = std::fs::create_dir_all(&target_dir) {
        return Err(err_resp(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("创建目标保存目录失败: {e}"),
        ));
    }

    let raw_stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("wavecraft_export");
    let base_stem: String = raw_stem
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let base_stem = if base_stem.trim().is_empty() || base_stem == "." || base_stem == ".." {
        "wavecraft_export"
    } else {
        base_stem.as_str()
    };

    let cfg = state.engine.get_config().await;
    let snapshot_id = format!("exp_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let backup_dir = PathBuf::from(&cfg.work_dir_root)
        .join("archive_backups")
        .join(&snapshot_id);
    let mut backups: Vec<ArchiveBackupEntry> = Vec::new();
    let mut written = Vec::new();

    // 1. Export CSV
    if req.export_csv.unwrap_or(true) {
        if let Some(pts) = &req.points {
            let csv_path = target_dir.join(format!("{base_stem}_igmh_scatter.csv"));
            let mut csv = String::from("sign_lambda2_rho,dg_inter,dg_intra,dg_total\n");
            for p in pts {
                csv.push_str(&format!(
                    "{:.6},{:.6},{:.6},{:.6}\n",
                    p.sign_lambda2_rho,
                    p.rdg,
                    p.dg_intra.unwrap_or(0.0),
                    p.dg_total.unwrap_or(0.0)
                ));
            }
            write_export_file_with_backup(&csv_path, csv, &backup_dir, &mut backups, &mut written);
        }
    }

    // 2. Export 3D OBJ Mesh with Vertex Colors (compatible with Blender, VMD, MeshLab, 3D printing)
    if req.export_obj.unwrap_or(true) {
        if let Some(m) = &req.mesh {
            let obj_path = target_dir.join(format!("{base_stem}_isosurface.obj"));
            let mut obj = format!("# WaveCraft 3D Isosurface Model for {}\n", base_stem);
            obj.push_str(&format!("# Triangles: {}\n", m.triangle_count));
            let has_colors = m
                .colors
                .as_ref()
                .map(|c| c.len() == m.positions.len())
                .unwrap_or(false);
            let vert_count = m.positions.len() / 3;
            for i in 0..vert_count {
                let x = m.positions[i * 3];
                let y = m.positions[i * 3 + 1];
                let z = m.positions[i * 3 + 2];
                if has_colors {
                    let r = m.colors.as_ref().unwrap()[i * 3];
                    let g = m.colors.as_ref().unwrap()[i * 3 + 1];
                    let b = m.colors.as_ref().unwrap()[i * 3 + 2];
                    obj.push_str(&format!(
                        "v {:.4} {:.4} {:.4} {:.4} {:.4} {:.4}\n",
                        x, y, z, r, g, b
                    ));
                } else {
                    obj.push_str(&format!("v {:.4} {:.4} {:.4}\n", x, y, z));
                }
            }
            let face_count = m.indices.len() / 3;
            for i in 0..face_count {
                let i1 = m.indices[i * 3] + 1;
                let i2 = m.indices[i * 3 + 1] + 1;
                let i3 = m.indices[i * 3 + 2] + 1;
                obj.push_str(&format!("f {} {} {}\n", i1, i2, i3));
            }
            write_export_file_with_backup(&obj_path, obj, &backup_dir, &mut backups, &mut written);
        }
    }

    // 3. Export Academic Markdown Report
    if req.export_report.unwrap_or(true) {
        if let Some(rpt) = &req.report_markdown {
            let filename = if let Some(custom) = req.custom_filename.as_deref().filter(|s| !s.trim().is_empty()) {
                sanitize_report_filename(custom)
                    .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?
            } else {
                format!("{base_stem}_analysis_report.md")
            };
            let rpt_path = target_dir.join(&filename);
            write_export_file_with_backup(&rpt_path, rpt, &backup_dir, &mut backups, &mut written);
        }
    }

    // 4. Export Multiwfn Log
    if req.export_log.unwrap_or(true) {
        if let Some(log) = &req.log_content {
            let log_path = target_dir.join(format!("{base_stem}_multiwfn.log"));
            write_export_file_with_backup(&log_path, log, &backup_dir, &mut backups, &mut written);
        }
    }

    // 5. Export Cubes
    if req.export_cubes.unwrap_or(true) {
        if let Some(tid) = &req.task_id {
            let primary_key = format!("cube_{tid}");
            if let Some(cube) = state.engine.get_cached_cube(&primary_key).await {
                let p = target_dir.join(format!("{base_stem}_dg_inter.cub"));
                write_export_file_with_backup(
                    &p,
                    cube.to_cube_format(),
                    &backup_dir,
                    &mut backups,
                    &mut written,
                );
            }
            let color_key = format!("color_{tid}");
            if let Some(color_cube) = state.engine.get_cached_cube(&color_key).await {
                let p = target_dir.join(format!("{base_stem}_sl2r.cub"));
                write_export_file_with_backup(
                    &p,
                    color_cube.to_cube_format(),
                    &backup_dir,
                    &mut backups,
                    &mut written,
                );
            }
        }
    }

    // 6. Export Cartesian Coordinates (.xyz)
    if req.export_xyz.unwrap_or(false) {
        if let Some(xyz) = &req.xyz_content {
            if !xyz.trim().is_empty() {
                let xyz_path = target_dir.join(format!("{base_stem}_coords.xyz"));
                write_export_file_with_backup(&xyz_path, xyz, &backup_dir, &mut backups, &mut written);
            }
        }
    }

    // 7. Copy any generated Multiwfn artifact files (within work_dir_root only, fail-closed!)
    if let Some(artifacts) = &req.artifact_paths {
        if let Ok(work_root_canon) = fs::canonicalize(&cfg.work_dir_root) {
            for art in artifacts {
                let src = Path::new(art);
                if let Ok(src_canon) = fs::canonicalize(src) {
                    if src_canon.starts_with(&work_root_canon) && src_canon.is_file() {
                        if let Some(fname) = src_canon.file_name().and_then(|n| n.to_str()) {
                            let dest = target_dir.join(fname);
                            copy_export_file_with_backup(
                                &src_canon,
                                &dest,
                                &backup_dir,
                                &mut backups,
                                &mut written,
                            );
                        }
                    }
                }
            }
        }
    }

    if !written.is_empty() {
        let mut history = load_archive_history(&cfg.work_dir_root);
        let mol_name = source_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(base_stem)
            .to_string();
        history.insert(
            0,
            ArchiveExportRecord {
                snapshot_id: snapshot_id.clone(),
                timestamp: chrono::Utc::now().to_rfc3339(),
                molecule_name: mol_name,
                target_dir: target_dir.to_string_lossy().to_string(),
                files_written: written.clone(),
                overwritten_backups: backups,
                rolled_back: false,
                rolled_back_at: None,
            },
        );
        if history.len() > 100 {
            history.truncate(100);
        }
        let _ = save_archive_history(&cfg.work_dir_root, &history);
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "snapshot_id": snapshot_id,
        "target_dir": target_dir.to_string_lossy(),
        "files_written": written,
        "count": written.len(),
        "message": format!("成功导出 {} 个分析文件至目录: {}", written.len(), target_dir.to_string_lossy()),
    })))
}

pub(crate) async fn archive_history_handler(State(state): State<AppState>) -> impl IntoResponse {
    let cfg = state.engine.get_config().await;
    let history = load_archive_history(&cfg.work_dir_root);
    Json(serde_json::json!({
        "history": history,
        "count": history.len(),
    }))
}

pub(crate) async fn archive_rollback_handler(
    State(state): State<AppState>,
    AxumPath(snapshot_id): AxumPath<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let cfg = state.engine.get_config().await;
    let (restored_count, removed_count, message) =
        execute_archive_rollback(&cfg.work_dir_root, &snapshot_id)
            .map_err(|(code, msg)| err_resp(code, msg))?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "snapshot_id": snapshot_id,
        "restored_count": restored_count,
        "removed_count": removed_count,
        "message": message,
    })))
}

#[derive(Deserialize)]
pub(crate) struct ArchiveScanReq {
    dir_path: String,
}

pub(crate) fn scan_existing_analysis_files(dir: &Path) -> Vec<serde_json::Value> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let lower = name.to_ascii_lowercase();
        let kind = if lower.contains("mpp_planarity") && lower.ends_with(".json") {
            "planarity_json"
        } else if lower.contains("fragment_dipole") && lower.ends_with(".json") {
            "fragment_dipole_json"
        } else if lower.contains("multipole") && lower.ends_with(".json") {
            "multipole_json"
        } else if lower.contains("esp_surface") && lower.ends_with(".json") {
            "esp_surface_json"
        } else if lower.contains("aim") && lower.ends_with(".json") {
            "aim_json"
        } else if lower.ends_with(".cub") || lower.ends_with(".cube") {
            "cube"
        } else if lower.ends_with("_report.md") || lower.ends_with(".report.md") {
            "report_md"
        } else if lower.ends_with(".csv")
            && (lower.contains("mpp")
                || lower.contains("multipole")
                || lower.contains("dipole")
                || lower.contains("charge")
                || lower.contains("bond")
                || lower.contains("esp")
                || lower.contains("aim")
                || lower.contains("igmh")
                || lower.contains("nci"))
        {
            "table_csv"
        } else if lower.ends_with(".xyz") || lower.ends_with(".pqr") {
            "structure"
        } else {
            continue;
        };

        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let size_bytes = meta.len();
        let modified_at = meta
            .modified()
            .ok()
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
        let reusable_json = if kind.ends_with("_json") && size_bytes <= 2 * 1024 * 1024 {
            fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        } else {
            None
        };
        items.push(serde_json::json!({
            "name": name,
            "path": path.to_string_lossy(),
            "kind": kind,
            "size_bytes": size_bytes,
            "modified_at": modified_at,
            "reusable_json": reusable_json,
        }));
    }
    items.sort_by(|a, b| {
        b["modified_at"]
            .as_str()
            .unwrap_or("")
            .cmp(a["modified_at"].as_str().unwrap_or(""))
    });
    items.truncate(200);
    items
}

pub(crate) async fn archive_scan_existing_handler(
    Json(req): Json<ArchiveScanReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let clean = strip_matching_outer_quotes(&req.dir_path);
    let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
    let dir = Path::new(clean);
    if !dir.exists() || !dir.is_dir() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("目录不存在或无法访问: {clean}"),
        ));
    }
    let items = scan_existing_analysis_files(dir);
    Ok(Json(serde_json::json!({
        "dir_path": clean,
        "count": items.len(),
        "items": items,
    })))
}

