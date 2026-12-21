use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use uuid::Uuid;
use wavecraft_core::commands::CommandGenerator;
use wavecraft_core::engine::MultiwfnEngine;
use wavecraft_core::parser::{
    enrich_homo_lumo, parse_esp_surface, parse_mpp_planarity, parse_multipole,
    quick_inspect_file, WavefunctionSummary,
};

use crate::security::strip_matching_outer_quotes;
use crate::state::{
    err_resp, persist_batch_jobs_to_disk, resolve_multiwfn_timeout, ApiError, AppState,
    BatchJobSnapshot, BatchJobState, BatchRowResult,
};

#[derive(Deserialize)]
pub(crate) struct BatchWorkflowReq {
    file_paths: Vec<String>,
    include_mpp: Option<bool>,
    include_esp: Option<bool>,
    esp_grid_spacing: Option<f64>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
pub(crate) struct BatchScanDirReq {
    dir_path: String,
    recursive: Option<bool>,
    extensions: Option<Vec<String>>,
}

#[derive(Deserialize)]
pub(crate) struct BatchJobCreateReq {
    file_paths: Vec<String>,
    include_dipole: Option<bool>,
    include_mpp: Option<bool>,
    include_esp: Option<bool>,
    esp_grid_spacing: Option<f64>,
    custom_commands: Option<Vec<String>>,
    concurrency: Option<usize>,
    skip_paths: Option<Vec<String>>,
    timeout_secs: Option<u64>,
}

fn collect_wavefunction_files(
    dir: &Path,
    recursive: bool,
    exts: &[String],
    out: &mut Vec<String>,
    limit: usize,
) {
    if out.len() >= limit {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if recursive {
                dirs.push(p);
            }
        } else if p.is_file() {
            if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                let lower = ext.to_ascii_lowercase();
                if exts.iter().any(|allowed| allowed == &lower) {
                    files.push(p.to_string_lossy().to_string());
                }
            }
        }
    }
    files.sort();
    for f in files {
        if out.len() >= limit {
            return;
        }
        out.push(f);
    }
    dirs.sort();
    for d in dirs {
        collect_wavefunction_files(&d, true, exts, out, limit);
    }
}

pub(crate) async fn batch_scan_dir_handler(
    Json(req): Json<BatchScanDirReq>,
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
    let exts: Vec<String> = req
        .extensions
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            vec![
                "fchk".into(),
                "fch".into(),
                "wfn".into(),
                "wfx".into(),
                "mwfn".into(),
                "molden".into(),
                "gbw".into(),
                "chk".into(),
            ]
        })
        .into_iter()
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .collect();
    let recursive = req.recursive.unwrap_or(false);
    let mut files = Vec::new();
    collect_wavefunction_files(dir, recursive, &exts, &mut files, 500);
    Ok(Json(serde_json::json!({
        "dir_path": clean,
        "count": files.len(),
        "truncated": files.len() >= 500,
        "file_paths": files,
    })))
}

pub(crate) async fn batch_job_create_handler(
    State(state): State<AppState>,
    Json(req): Json<BatchJobCreateReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if req.file_paths.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "请提供至少一个分子波函数文件路径",
        ));
    }
    if req.file_paths.len() > 500 {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!(
                "单次异步批量任务最多支持 500 个分子（当前 {} 个），请分批提交。",
                req.file_paths.len()
            ),
        ));
    }
    if let Some(ref cmds) = req.custom_commands {
        if !cmds.is_empty() {
            MultiwfnEngine::validate_raw_commands(cmds)
                .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
        }
    }

    let skip_set: std::collections::HashSet<String> = req
        .skip_paths
        .unwrap_or_default()
        .into_iter()
        .collect();
    let include_dipole = req.include_dipole.unwrap_or(true);
    let include_mpp = req.include_mpp.unwrap_or(true);
    let include_esp = req.include_esp.unwrap_or(false);
    let esp_spacing = req.esp_grid_spacing.unwrap_or(0.35).clamp(0.15, 0.8);
    let custom_cmds = req.custom_commands.filter(|v| !v.is_empty());
    let concurrency = req.concurrency.unwrap_or(2).clamp(1, 4);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;

    let job_id = format!("batch_{}", &Uuid::new_v4().to_string()[..8]);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let mut initial_rows = Vec::with_capacity(req.file_paths.len());
    for fp in &req.file_paths {
        let name = Path::new(fp)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(fp)
            .to_string();
        let skipped = skip_set.contains(fp);
        initial_rows.push(BatchRowResult {
            name,
            file_path: fp.clone(),
            status: if skipped { "skipped".into() } else { "pending".into() },
            error: None,
            duration_ms: 0,
            atom_count: 0,
            homo_ev: None,
            lumo_ev: None,
            gap_ev: None,
            dipole_debye: None,
            mpp_angstrom: None,
            sdp_angstrom: None,
            esp: None,
            custom_stdout_tail: None,
        });
    }
    let total = initial_rows.len();
    let initial_skipped = initial_rows.iter().filter(|r| r.status == "skipped").count();

    let job_state = BatchJobState {
        job_id: job_id.clone(),
        status: "running".to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
        completed_at: None,
        total,
        done: initial_skipped,
        succeeded: initial_skipped,
        failed: 0,
        concurrency,
        include_dipole,
        include_mpp,
        include_esp,
        custom_commands: custom_cmds.clone(),
        snapshots: vec![BatchJobSnapshot {
            timestamp: chrono::Utc::now().to_rfc3339(),
            label: "任务初始快照".to_string(),
            status: "pending".to_string(),
            done: initial_skipped,
            succeeded: initial_skipped,
            failed: 0,
            rows: initial_rows.clone(),
        }],
        rows: initial_rows,
        cancel_flag: cancel_flag.clone(),
    };

    {
        let mut jobs = state.batch_jobs.write().await;
        if jobs.len() >= 20 {
            if let Some(oldest_key) = jobs
                .iter()
                .filter(|(_, j)| j.status != "running")
                .min_by_key(|(_, j)| j.created_at.clone())
                .map(|(k, _)| k.clone())
            {
                jobs.remove(&oldest_key);
            }
        }
        jobs.insert(job_id.clone(), job_state);
    }
    persist_batch_jobs_to_disk(&state).await;

    let bg_state = state.clone();
    let bg_job_id = job_id.clone();
    let file_paths = req.file_paths;
    tokio::spawn(async move {
        let sem = Arc::new(tokio::sync::Semaphore::new(concurrency));
        let mut handles = Vec::new();
        for (idx, path) in file_paths.into_iter().enumerate() {
            if skip_set.contains(&path) {
                continue;
            }
            let sem_clone = sem.clone();
            let st = bg_state.clone();
            let jid = bg_job_id.clone();
            let cflag = cancel_flag.clone();
            let ccmds = custom_cmds.clone();
            let job_timeout_secs = timeout_secs;

            let h = tokio::spawn(async move {
                let Ok(_permit) = sem_clone.acquire().await else {
                    return;
                };
                if cflag.load(Ordering::Relaxed) {
                    let mut jobs = st.batch_jobs.write().await;
                    if let Some(job) = jobs.get_mut(&jid) {
                        if let Some(row) = job.rows.get_mut(idx) {
                            row.status = "skipped".into();
                            row.error = Some("任务已由用户取消".into());
                        }
                        job.done += 1;
                    }
                    return;
                }

                {
                    let mut jobs = st.batch_jobs.write().await;
                    if let Some(job) = jobs.get_mut(&jid) {
                        if let Some(row) = job.rows.get_mut(idx) {
                            row.status = "running".into();
                        }
                    }
                }

                let t0 = std::time::Instant::now();
                let p = Path::new(&path);
                let name = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&path)
                    .to_string();

                let mut errs: Vec<String> = Vec::new();
                let (mut atom_count, mut homo_ev, mut lumo_ev, mut gap_ev) = (0usize, None, None, None);
                let mut dipole_debye = None;
                let mut mpp_angstrom = None;
                let mut sdp_angstrom = None;
                let mut esp = None;
                let mut custom_stdout_tail = None;

                let mut run_path = path.clone();
                if !p.exists() || !p.is_file() {
                    errs.push(format!("文件不存在: {path}"));
                } else {
                    let (atoms, _, orbs) = quick_inspect_file(p);
                    if !atoms.is_empty() {
                        atom_count = atoms.len();
                        let mut summary = WavefunctionSummary::default();
                        enrich_homo_lumo(&mut summary, &orbs);
                        homo_ev = summary.homo_energy_ev;
                        lumo_ev = summary.lumo_energy_ev;
                        gap_ev = summary.homo_lumo_gap_ev;
                    } else {
                        match st.engine.inspect_molecule(&path).await {
                            Ok(insp) => {
                                run_path = insp.file_path;
                                atom_count = insp.atoms.len();
                                homo_ev = insp.summary.homo_energy_ev;
                                lumo_ev = insp.summary.lumo_energy_ev;
                                gap_ev = insp.summary.homo_lumo_gap_ev;
                            }
                            Err(e) => {
                                errs.push(format!("波函数解析失败: {}", e.lines().next().unwrap_or(&e)));
                            }
                        }
                    }

                    if errs.is_empty() && include_dipole && !cflag.load(Ordering::Relaxed) {
                        let m_cmds = CommandGenerator::multipole_commands();
                        match st
                            .engine
                            .run_multiwfn(
                                &run_path,
                                &m_cmds,
                                &format!("批量偶极矩 {name}"),
                                job_timeout_secs,
                            )
                            .await
                        {
                            Ok(r) => dipole_debye = parse_multipole(&r.stdout).dipole_debye,
                            Err(e) => errs.push(format!("偶极矩失败: {}", e.lines().next().unwrap_or(&e))),
                        }
                    }

                    if errs.is_empty() && include_mpp && !cflag.load(Ordering::Relaxed) {
                        let p_cmds = CommandGenerator::mpp_planarity_commands(true);
                        match st
                            .engine
                            .run_multiwfn(
                                &run_path,
                                &p_cmds,
                                &format!("批量平面性 {name}"),
                                job_timeout_secs,
                            )
                            .await
                        {
                            Ok(r) => {
                                let pl = parse_mpp_planarity(&r.stdout);
                                mpp_angstrom = pl.mpp_angstrom;
                                sdp_angstrom = pl.sdp_angstrom;
                            }
                            Err(e) => errs.push(format!("MPP失败: {}", e.lines().next().unwrap_or(&e))),
                        }
                    }

                    if errs.is_empty() && include_esp && !cflag.load(Ordering::Relaxed) {
                        let e_cmds = CommandGenerator::esp_surface_commands(esp_spacing);
                        match st
                            .engine
                            .run_multiwfn(
                                &run_path,
                                &e_cmds,
                                &format!("批量ESP {name}"),
                                job_timeout_secs,
                            )
                            .await
                        {
                            Ok(r) => {
                                esp = serde_json::to_value(parse_esp_surface(&r.stdout)).ok();
                            }
                            Err(e) => errs.push(format!("ESP失败: {}", e.lines().next().unwrap_or(&e))),
                        }
                    }

                    if errs.is_empty() {
                        if let Some(ref cmds) = ccmds {
                            if !cflag.load(Ordering::Relaxed) {
                                match st
                                    .engine
                                    .run_multiwfn(
                                        &run_path,
                                        cmds,
                                        &format!("批量自定义 {name}"),
                                        job_timeout_secs,
                                    )
                                    .await
                                {
                                    Ok(r) => {
                                        let tail: String = r
                                            .stdout
                                            .lines()
                                            .rev()
                                            .take(6)
                                            .collect::<Vec<_>>()
                                            .into_iter()
                                            .rev()
                                            .collect::<Vec<_>>()
                                            .join(" | ");
                                        custom_stdout_tail = Some(tail);
                                    }
                                    Err(e) => errs.push(format!("自定义指令失败: {}", e.lines().next().unwrap_or(&e))),
                                }
                            }
                        }
                    }
                }

                let failed_row = !errs.is_empty();
                let mut jobs = st.batch_jobs.write().await;
                if let Some(job) = jobs.get_mut(&jid) {
                    if let Some(row) = job.rows.get_mut(idx) {
                        row.status = if failed_row { "error".into() } else { "done".into() };
                        row.error = if errs.is_empty() { None } else { Some(errs.join("; ")) };
                        row.duration_ms = t0.elapsed().as_millis() as u64;
                        row.atom_count = atom_count;
                        row.homo_ev = homo_ev;
                        row.lumo_ev = lumo_ev;
                        row.gap_ev = gap_ev;
                        row.dipole_debye = dipole_debye;
                        row.mpp_angstrom = mpp_angstrom;
                        row.sdp_angstrom = sdp_angstrom;
                        row.esp = esp;
                        row.custom_stdout_tail = custom_stdout_tail;
                    }
                    job.done += 1;
                    if failed_row {
                        job.failed += 1;
                    } else {
                        job.succeeded += 1;
                    }
                }
            });
            handles.push(h);
        }

        for h in handles {
            let _ = h.await;
        }

        {
            let mut jobs = bg_state.batch_jobs.write().await;
            if let Some(job) = jobs.get_mut(&bg_job_id) {
                job.status = if cancel_flag.load(Ordering::Relaxed) {
                    "cancelled".into()
                } else {
                    "completed".into()
                };
                job.completed_at = Some(chrono::Utc::now().to_rfc3339());
                let snap = BatchJobSnapshot {
                    timestamp: chrono::Utc::now().to_rfc3339(),
                    label: format!("执行结束快照 ({}/{})", job.succeeded, job.total),
                    status: job.status.clone(),
                    done: job.done,
                    succeeded: job.succeeded,
                    failed: job.failed,
                    rows: job.rows.clone(),
                };
                job.snapshots.push(snap);
                if job.snapshots.len() > 10 {
                    job.snapshots.remove(0);
                }
            }
        }
        persist_batch_jobs_to_disk(&bg_state).await;
    });

    Ok(Json(serde_json::json!({
        "job_id": job_id,
        "status": "running",
        "total": total,
        "concurrency": concurrency,
    })))
}

pub(crate) async fn batch_jobs_list_handler(State(state): State<AppState>) -> impl IntoResponse {
    let mut list: Vec<BatchJobState> = state.batch_jobs.read().await.values().cloned().collect();
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Json(serde_json::json!({
        "jobs": list,
        "count": list.len(),
    }))
}

#[derive(Deserialize)]
pub(crate) struct BatchRollbackReq {
    mode: Option<String>,
    snapshot_index: Option<usize>,
}

pub(crate) async fn batch_job_rollback_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
    Json(req): Json<BatchRollbackReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let mode = req.mode.unwrap_or_else(|| "reset_failed".to_string());
    let updated = {
        let mut jobs = state.batch_jobs.write().await;
        let Some(job) = jobs.get_mut(&job_id) else {
            return Err(err_resp(StatusCode::NOT_FOUND, "未找到对应的批量队列任务"));
        };
        if job.status == "running" {
            return Err(err_resp(StatusCode::BAD_REQUEST, "请先中止正在运行的队列，再执行状态回滚"));
        }
        // Save a snapshot before mutating so rollback itself is reversible
        let backup = BatchJobSnapshot {
            timestamp: chrono::Utc::now().to_rfc3339(),
            label: format!("回滚前自动备份 ({mode})"),
            status: job.status.clone(),
            done: job.done,
            succeeded: job.succeeded,
            failed: job.failed,
            rows: job.rows.clone(),
        };
        job.snapshots.push(backup);
        if job.snapshots.len() > 12 {
            job.snapshots.remove(0);
        }

        match mode.as_str() {
            "restore_snapshot" => {
                let idx = req.snapshot_index.unwrap_or(0);
                if let Some(snap) = job.snapshots.get(idx).cloned() {
                    job.rows = snap.rows;
                    job.done = snap.done;
                    job.succeeded = snap.succeeded;
                    job.failed = snap.failed;
                    job.status = "rolled_back".to_string();
                } else {
                    return Err(err_resp(StatusCode::BAD_REQUEST, "指定的快照编号不存在"));
                }
            }
            "reset_all" => {
                for r in &mut job.rows {
                    r.status = "pending".to_string();
                    r.error = None;
                    r.duration_ms = 0;
                    r.homo_ev = None;
                    r.lumo_ev = None;
                    r.gap_ev = None;
                    r.dipole_debye = None;
                    r.mpp_angstrom = None;
                    r.sdp_angstrom = None;
                    r.esp = None;
                    r.custom_stdout_tail = None;
                }
                job.done = 0;
                job.succeeded = 0;
                job.failed = 0;
                job.status = "rolled_back".to_string();
            }
            _ => {
                // reset_failed: keep succeeded rows, roll back failed/skipped rows to pending
                for r in &mut job.rows {
                    if r.status != "done" {
                        r.status = "pending".to_string();
                        r.error = None;
                    }
                }
                let ok_cnt = job.rows.iter().filter(|r| r.status == "done").count();
                job.done = ok_cnt;
                job.succeeded = ok_cnt;
                job.failed = 0;
                job.status = "rolled_back".to_string();
            }
        }
        job.clone()
    };
    persist_batch_jobs_to_disk(&state).await;
    Ok(Json(updated))
}

pub(crate) async fn batch_job_status_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let jobs = state.batch_jobs.read().await;
    let Some(job) = jobs.get(&job_id) else {
        return Err(err_resp(StatusCode::NOT_FOUND, "未找到对应的批量队列任务"));
    };
    Ok(Json(job.clone()))
}

pub(crate) async fn batch_job_cancel_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let status_val = {
        let mut jobs = state.batch_jobs.write().await;
        let Some(job) = jobs.get_mut(&job_id) else {
            return Err(err_resp(StatusCode::NOT_FOUND, "未找到对应的批量队列任务"));
        };
        job.cancel_flag.store(true, Ordering::Relaxed);
        if job.status == "running" {
            job.status = "cancelled".into();
        }
        job.status.clone()
    };
    persist_batch_jobs_to_disk(&state).await;
    Ok(Json(serde_json::json!({
        "job_id": job_id,
        "status": status_val,
    })))
}

pub(crate) async fn batch_workflow_handler(
    State(state): State<AppState>,
    Json(req): Json<BatchWorkflowReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if req.file_paths.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "请提供至少一个分子波函数文件路径"));
    }
    let include_mpp = req.include_mpp.unwrap_or(true);
    let include_esp = req.include_esp.unwrap_or(false);
    let esp_spacing = req.esp_grid_spacing.unwrap_or(0.35);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;

    let mut rows = Vec::new();
    for path in req.file_paths.iter().take(64) {
        let p = Path::new(path);
        let name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(path)
            .to_string();
        let (atoms, _, orbs) = quick_inspect_file(p);
        let mut summary = WavefunctionSummary::default();
        enrich_homo_lumo(&mut summary, &orbs);

        let m_cmds = CommandGenerator::multipole_commands();
        let dipole_debye = match state
            .engine
            .run_multiwfn(
                path,
                &m_cmds,
                &format!("批处理偶极矩 {name}"),
                timeout_secs,
            )
            .await
        {
            Ok(r) => parse_multipole(&r.stdout).dipole_debye,
            Err(_) => None,
        };

        let (mpp_angstrom, sdp_angstrom) = if include_mpp {
            let p_cmds = CommandGenerator::mpp_planarity_commands(true);
            match state
                .engine
                .run_multiwfn(
                    path,
                    &p_cmds,
                    &format!("批处理平面性 {name}"),
                    timeout_secs,
                )
                .await
            {
                Ok(r) => {
                    let pl = parse_mpp_planarity(&r.stdout);
                    (pl.mpp_angstrom, pl.sdp_angstrom)
                }
                Err(_) => (None, None),
            }
        } else {
            (None, None)
        };

        let esp = if include_esp {
            let e_cmds = CommandGenerator::esp_surface_commands(esp_spacing);
            match state
                .engine
                .run_multiwfn(
                    path,
                    &e_cmds,
                    &format!("批处理 ESP {name}"),
                    timeout_secs,
                )
                .await
            {
                Ok(r) => Some(parse_esp_surface(&r.stdout)),
                Err(_) => None,
            }
        } else {
            None
        };

        rows.push(serde_json::json!({
            "name": name,
            "file_path": path,
            "atom_count": atoms.len(),
            "homo_ev": summary.homo_energy_ev,
            "lumo_ev": summary.lumo_energy_ev,
            "gap_ev": summary.homo_lumo_gap_ev,
            "dipole_debye": dipole_debye,
            "mpp_angstrom": mpp_angstrom,
            "sdp_angstrom": sdp_angstrom,
            "esp": esp,
        }));
    }

    Ok(Json(serde_json::json!({
        "count": rows.len(),
        "rows": rows,
    })))
}
