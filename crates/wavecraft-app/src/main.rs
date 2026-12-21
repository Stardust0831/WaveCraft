mod dialogs;
mod security;
mod routes;
mod state;
use routes::agent::{
    agent_bridge_test_handler, agent_bridges_handler, agent_chat_handler, agent_models_handler,
};
use routes::archive::{
    archive_history_handler, archive_rollback_handler, archive_scan_existing_handler,
    export_save_handler,
};
use routes::batch::{
    batch_job_cancel_handler, batch_job_create_handler, batch_job_rollback_handler,
    batch_job_status_handler, batch_jobs_list_handler, batch_scan_dir_handler,
    batch_workflow_handler,
};
use routes::docs::{manual_info_handler, sobko_search_handler};
use routes::esp_suite::{
    esp_suite_load_folder_handler, esp_suite_parse_text_handler, esp_suite_rebin_handler,
    esp_suite_run_menu12_handler, esp_suite_vmd_tcl_handler,
};
use routes::interactive::{
    cancel_task_handler, interactive_export_files_handler, interactive_poll_handler,
    interactive_send_handler, interactive_start_handler, interactive_stop_handler,
    live_tasks_handler, session_artifacts_handler,
};
use routes::pbc::{pbc_parse_electronic_handler, pbc_supercell_handler};
use routes::remote::{
    custom_templates_get_handler, custom_templates_save_handler, remote_config_get_handler,
    remote_config_save_handler, remote_exec_cmd_handler, remote_exec_multiwfn_handler,
    remote_fetch_handler, remote_files_handler, remote_hpc_gen_job_handler,
    remote_hpc_probe_handler, remote_hpc_profiles_handler, remote_read_file_handler,
    remote_test_handler, remote_upload_file_handler, remote_write_file_handler,
};
use state::{
    err_resp, load_batch_jobs_from_disk, resolve_multiwfn_timeout, ApiError, AppState,
};
use dialogs::{dialog_open_file_handler, dialog_open_folder_handler};
use security::{
    constant_time_eq, is_allowed_local_host, is_allowed_local_origin, strip_matching_outer_quotes,
    validate_multiwfn_executable, verify_download_within_workdir,
};

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path as AxumPath, Query, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use std::env;
use std::fs;
#[cfg(test)]
use std::net::IpAddr;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tracing::{info, warn};
use uuid::Uuid;

use wavecraft_core::commands::{CommandGenerator, REALSPACE_FUNCTIONS};
use wavecraft_core::config::WaveCraftConfig;
use wavecraft_core::cube::{DualIsosurfaceResult, Slice2DData};
use wavecraft_core::engine::{MultiwfnEngine, MultiwfnSettingsOverrides};
use wavecraft_core::menu_catalog::build_full_menu_catalog;
use wavecraft_core::parser::{
    build_dos_curve, build_spectrum_curve, decode_text_bytes, parse_aromaticity,
    parse_bond_orders, parse_cdft_fukui, parse_charges, parse_chg_file, parse_critical_points,
    parse_esp_surface, parse_fuzzy_fragment_multipole, parse_fuzzy_lidi, parse_line_txt,
    parse_mpp_planarity, parse_multipole, parse_nci_points_packed, parse_nci_points_raw_xy,
    parse_orbital_composition, parse_orbitals, parse_spectrum_peaks, parse_thermochemistry,
    quick_inspect_file,
};


async fn api_security_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, (StatusCode, Json<ApiError>)> {
    // 1. Strict Host header check to defeat DNS Rebinding
    let Some(host_val) = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return Err(err_resp(StatusCode::FORBIDDEN, "安全拦截: 缺少 Host 请求头"));
    };
    if !is_allowed_local_host(host_val, state.port) {
        return Err(err_resp(
            StatusCode::FORBIDDEN,
            "安全拦截: 非本机回环 Host 请求已被拒绝",
        ));
    }

    // 2. Strict Origin & Sec-Fetch-Site check to block cross-site / file:// ("null") requests
    if let Some(origin_val) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if !is_allowed_local_origin(origin_val, state.port) {
            return Err(err_resp(
                StatusCode::FORBIDDEN,
                "安全拦截: 跨源或 file:// Origin 请求已被拒绝",
            ));
        }
    }
    if let Some(sfs) = req
        .headers()
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
    {
        if sfs.eq_ignore_ascii_case("cross-site") {
            return Err(err_resp(
                StatusCode::FORBIDDEN,
                "安全拦截: 跨站浏览器请求 (Sec-Fetch-Site: cross-site) 已被拒绝",
            ));
        }
    }

    if req.method() == Method::OPTIONS {
        return Ok(next.run(req).await);
    }

    // 3. Session token enforcement (exempting /health and same-origin token bootstrap /session)
    let raw_path = req.uri().path();
    let path = raw_path.strip_prefix("/api").unwrap_or(raw_path);
    let is_session_path = path == "/session";
    let is_public_bootstrap =
        (path == "/health" || is_session_path) && req.method() == Method::GET;
    if !is_public_bootstrap {
        let header_tok = req
            .headers()
            .get("x-wavecraft-token")
            .and_then(|v| v.to_str().ok());
        let query_tok = if path == "/download" && req.method() == Method::GET {
            req.uri().query().and_then(|q| {
                q.split('&').find_map(|kv| {
                    let (k, v) = kv.split_once('=')?;
                    if k == "token" {
                        Some(v)
                    } else {
                        None
                    }
                })
            })
        } else {
            None
        };

        let provided = header_tok.or(query_tok).unwrap_or("");
        if !constant_time_eq(provided, &state.session_token) {
            return Err(err_resp(
                StatusCode::UNAUTHORIZED,
                "未授权访问: 缺少或无效的本地会话令牌 (X-WaveCraft-Token)",
            ));
        }
    }

    let mut resp = next.run(req).await;
    resp.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if is_session_path {
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    Ok(resp)
}

async fn session_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(serde_json::json!({
        "token": *state.session_token,
    }))
}


#[derive(Deserialize)]
struct InspectReq {
    file_path: String,
}

#[derive(Deserialize)]
struct ChargeReq {
    file_path: String,
    method: String,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct ChargeCompareReq {
    file_path: String,
    methods: Vec<String>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct BondReq {
    file_path: String,
    method: String,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct OrbitalCompReq {
    file_path: String,
    orbital_index: usize,
    method: Option<String>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct OrbitalCubeReq {
    file_path: String,
    orbital_index: usize,
    grid_quality: Option<String>,
    isovalue: Option<f64>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct RealspaceReq {
    file_path: String,
    func_id: String,
    grid_quality: Option<String>,
    isovalue: Option<f64>,
    plane: Option<String>,
    slice_index: Option<usize>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct SliceQuery {
    plane: Option<String>,
    index: Option<usize>,
}

#[derive(Deserialize)]
struct IsoQuery {
    include_colors: Option<bool>,
    isovalue: Option<f64>,
    color_cube_id: Option<String>,
    color_mode: Option<String>,
    color_min: Option<f64>,
    color_max: Option<f64>,
    color_low: Option<String>,
    color_mid: Option<String>,
    color_high: Option<String>,
}

#[derive(Deserialize)]
struct EspMappedReq {
    file_path: String,
    grid_quality: Option<String>,
    isovalue: Option<f64>,
    color_min_au: Option<f64>,
    color_max_au: Option<f64>,
    auto_range: Option<bool>,
    color_low: Option<String>,
    color_mid: Option<String>,
    color_high: Option<String>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct DosReq {
    file_path: String,
    fwhm_ev: Option<f64>,
    broadening: Option<String>,
    num_points: Option<usize>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct SpectrumReq {
    file_path: String,
    spec_type: String,
    fwhm: Option<f64>,
    broadening: Option<String>,
    num_points: Option<usize>,
}

#[derive(Deserialize)]
struct WeakReq {
    file_path: String,
    method: String,
    grid_quality: Option<String>,
    output_mode: Option<String>,
    fragment_atoms: Option<String>,
    isovalue: Option<f64>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct SimpleFileReq {
    file_path: String,
    method: Option<String>,
    ring_atoms: Option<String>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct PlanarityReq {
    file_path: String,
    heavy_only: Option<bool>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct EspSurfaceReq {
    file_path: String,
    grid_spacing: Option<f64>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct ExportReq {
    file_path: String,
    format: String,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct ExecuteRawReq {
    file_path: String,
    commands: Vec<String>,
    task_name: Option<String>,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct LineReq {
    file_path: String,
    func_id: String,
    atom1: usize,
    atom2: usize,
    timeout_secs: Option<u64>,
}

#[derive(Deserialize)]
struct DownloadQuery {
    path: String,
}

async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    let cfg = state.engine.get_config().await;
    let mwfn_exists = cfg
        .multiwfn_path
        .as_deref()
        .map(|p| Path::new(p).exists())
        .unwrap_or(false);
    let mwfn_ver = if mwfn_exists {
        state.engine.probe_multiwfn_version().await
    } else {
        Default::default()
    };
    Json(serde_json::json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "engine": "WaveCraft Rust Core",
        "multiwfn_found": mwfn_exists,
        "multiwfn_path": cfg.multiwfn_path,
        "multiwfn_version": mwfn_ver.version,
        "multiwfn_release_date": mwfn_ver.release_date,
        "multiwfn_banner": mwfn_ver.banner_line,
        "examples_dir": cfg.examples_dir,
        "threads": cfg.default_threads,
    }))
}

#[derive(Deserialize, Default)]
struct SelfTestReq {
    file_path: Option<String>,
}

async fn multiwfn_self_test_handler(
    State(state): State<AppState>,
    body: Option<Json<SelfTestReq>>,
) -> impl IntoResponse {
    let custom = body.and_then(|Json(r)| r.file_path);
    let report = state
        .engine
        .run_contract_self_test(custom.as_deref())
        .await;
    Json(report)
}

async fn get_config_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.engine.get_config().await)
}

async fn update_config_handler(
    State(state): State<AppState>,
    Json(cfg): Json<WaveCraftConfig>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if let Some(ref mp) = cfg.multiwfn_path {
        if !mp.trim().is_empty() {
            validate_multiwfn_executable(mp)
                .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
        }
    }
    if cfg.work_dir_root.split(['/', '\\']).any(|seg| seg == "..") {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "安全拦截: work_dir_root 不允许包含路径穿越 (..)",
        ));
    }
    state
        .engine
        .update_config(cfg)
        .await
        .map(Json)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))
}

#[derive(Deserialize, Default)]
struct MultiwfnAutodetectReq {
    apply: Option<bool>,
    dir: Option<String>,
}

async fn multiwfn_autodetect_handler(
    State(state): State<AppState>,
    body: Option<Json<MultiwfnAutodetectReq>>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let req = body.map(|Json(r)| r).unwrap_or_default();
    let apply = req.apply.unwrap_or(true);
    let previous_path = state.engine.get_config().await.multiwfn_path;
    let custom_dir = req
        .dir
        .as_deref()
        .map(strip_matching_outer_quotes)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let detection = if let Some(dir) = custom_dir {
        let p = Path::new(dir);
        if !p.is_dir() {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                format!("指定目录不存在或不是文件夹: {dir}"),
            ));
        }
        match WaveCraftConfig::detect_multiwfn_in_dir(p) {
            Some(found) => {
                let resolved = fs::canonicalize(&found).unwrap_or(found);
                let s = resolved.to_string_lossy().to_string();
                let clean = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                wavecraft_core::MultiwfnDetection {
                    found: true,
                    path: Some(clean),
                    source: "手动指定目录".to_string(),
                    searched_roots: vec![p.to_string_lossy().to_string()],
                    env_vars_checked: Vec::new(),
                    env_vars_set: Vec::new(),
                }
            }
            None => wavecraft_core::MultiwfnDetection {
                found: false,
                path: None,
                source: String::new(),
                searched_roots: vec![p.to_string_lossy().to_string()],
                env_vars_checked: Vec::new(),
                env_vars_set: Vec::new(),
            },
        }
    } else {
        WaveCraftConfig::detect_multiwfn_detailed()
    };

    let mut applied = false;
    let mut hints: Vec<String> = Vec::new();
    let message = if let Some(path) = detection.path.clone() {
        if apply {
            if let Err(e) = validate_multiwfn_executable(&path) {
                return Err(err_resp(StatusCode::BAD_REQUEST, e));
            }
            let mut cfg = state.engine.get_config().await;
            cfg.multiwfn_path = Some(path.clone());
            state
                .engine
                .update_config(cfg)
                .await
                .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
            applied = true;
            format!(
                "已自动发现并连接 Multiwfn：{}（来源：{}）。",
                path, detection.source
            )
        } else {
            format!("已发现 Multiwfn：{}（来源：{}）。", path, detection.source)
        }
    } else {
        hints.push("从官方下载页获取 Multiwfn：http://sobereva.com/multiwfn/download.html ，解压到不含中文/空格的目录（例如 X:\\Multiwfn\\Multiwfn_3.8_bin_Win64\\）。".to_string());
        hints.push("可执行文件名需为 Multiwfn.exe / Multiwfn_noGUI.exe（Windows）或 Multiwfn_noGUI（Linux/macOS）。".to_string());
        hints.push("也可设置环境变量 WAVECRAFT_MULTIWFN_PATH 指向可执行文件完整路径，然后重启 WaveCraft；或在下方「可执行文件路径」直接粘贴完整路径并点击保存。".to_string());
        if !detection.env_vars_set.is_empty() {
            hints.push(format!(
                "检测到以下相关环境变量，但未指向有效可执行文件：{}",
                detection.env_vars_set.join("；")
            ));
        }
        "未在本机常见位置自动发现 Multiwfn 可执行文件。请按下方指引手动指定路径或配置环境变量。".to_string()
    };

    Ok(Json(serde_json::json!({
        "found": detection.found,
        "multiwfn_path": detection.path,
        "previous_path": previous_path,
        "changed": detection.path.is_some() && detection.path != previous_path,
        "applied": applied,
        "source": detection.source,
        "searched_roots": detection.searched_roots,
        "env_vars_checked": detection.env_vars_checked,
        "env_vars_set": detection.env_vars_set,
        "message": message,
        "hints": hints,
    })))
}

async fn examples_handler(State(state): State<AppState>) -> impl IntoResponse {
    let cfg = state.engine.get_config().await;
    Json(cfg.list_example_files())
}

async fn menu_catalog_handler() -> impl IntoResponse {
    Json(serde_json::json!({
        "categories": build_full_menu_catalog(),
        "realspace_functions": REALSPACE_FUNCTIONS,
    }))
}

async fn list_tasks_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.engine.list_tasks().await)
}

async fn clear_tasks_handler(State(state): State<AppState>) -> impl IntoResponse {
    state.engine.clear_tasks().await;
    Json(serde_json::json!({ "cleared": true }))
}

async fn upload_handler(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let cfg = state.engine.get_config().await;
    let upload_dir = PathBuf::from(&cfg.work_dir_root).join("uploads");
    fs::create_dir_all(&upload_dir)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("创建上传目录失败: {e}")))?;

    if let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("读取上传流失败: {e}")))?
    {
        let raw_name = field
            .file_name()
            .unwrap_or("uploaded.fchk")
            .to_string();
        let clean_name = Path::new(&raw_name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("uploaded.fchk")
            .to_string();
        let dest = upload_dir.join(&clean_name);

        let mut file = tokio::fs::File::create(&dest)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("创建目标文件失败: {e}")))?;

        let mut total_bytes: usize = 0;
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("读取文件块失败: {e}")))?
        {
            total_bytes += chunk.len();
            tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
                .await
                .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("写入文件失败: {e}")))?;
        }
        tokio::io::AsyncWriteExt::flush(&mut file).await.ok();

        let mut file_path = dest.to_string_lossy().to_string();
        if let Ok(c) = fs::canonicalize(&dest) {
            let s = c.to_string_lossy().to_string();
            file_path = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
        }

        info!("成功接收上传文件: {clean_name} ({total_bytes} 字节), 路径: {file_path}");

        return Ok(Json(serde_json::json!({
            "file_path": file_path,
            "file_name": clean_name,
            "size_bytes": total_bytes,
        })));
    }

    Err(err_resp(StatusCode::BAD_REQUEST, "未收到有效文件字段"))
}

async fn inspect_handler(
    State(state): State<AppState>,
    Json(req): Json<InspectReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let clean_path = strip_matching_outer_quotes(&req.file_path);
    let clean_path = clean_path.strip_prefix(r"\\?\").unwrap_or(clean_path);
    state
        .engine
        .inspect_molecule(clean_path)
        .await
        .map(Json)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))
}

fn safe_artifact_stem(input_file: &str) -> String {
    let clean = strip_matching_outer_quotes(input_file);
    let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
    let raw = Path::new(clean)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("molecule");
    let stem: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0') {
                '_'
            } else {
                c
            }
        })
        .collect();
    if stem.trim().is_empty() || stem == "." || stem == ".." {
        "molecule".to_string()
    } else {
        stem
    }
}

async fn persist_task_structured_artifacts(
    engine: &MultiwfnEngine,
    task_id: &str,
    run_dir: &str,
    input_file: &str,
    suffix: &str,
    csv_content: Option<&str>,
    json_val: Option<&serde_json::Value>,
) {
    let dir = Path::new(run_dir);
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let stem = safe_artifact_stem(input_file);
    let clean_suffix: String = suffix
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if let Some(csv) = csv_content {
        let p = dir.join(format!("{stem}_{clean_suffix}.csv"));
        if fs::write(&p, csv).is_ok() {
            engine
                .register_task_artifact(task_id, p.to_string_lossy().to_string())
                .await;
        }
    }
    if let Some(val) = json_val {
        if let Ok(pretty) = serde_json::to_string_pretty(val) {
            let p = dir.join(format!("{stem}_{clean_suffix}.json"));
            if fs::write(&p, pretty).is_ok() {
                engine
                    .register_task_artifact(task_id, p.to_string_lossy().to_string())
                    .await;
            }
        }
    }
}

async fn persist_synthetic_csv_artifact(
    engine: &MultiwfnEngine,
    task_name: &str,
    input_file: &str,
    suffix: &str,
    csv_content: &str,
) {
    let cfg = engine.get_config().await;
    let dir = PathBuf::from(&cfg.work_dir_root).join("artifacts");
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let stem = safe_artifact_stem(input_file);
    let clean_suffix: String = suffix
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ts = chrono::Utc::now().format("%Y%m%d_%H%M%S");
    let p = dir.join(format!("{stem}_{clean_suffix}_{ts}.csv"));
    if fs::write(&p, csv_content).is_ok() {
        engine
            .record_synthetic_task_artifact(task_name, input_file, p.to_string_lossy().to_string())
            .await;
    }
}

fn require_wavefunction_file(
    file_path: &str,
    analysis_label: &str,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let clean = strip_matching_outer_quotes(file_path);
    let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
    if !Path::new(clean).is_file() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("输入文件不存在或不可读: {clean}"),
        ));
    }
    if !CommandGenerator::path_likely_has_wavefunction(clean) {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!(
                "当前文件不含完整波函数系数（基组/MO），无法执行{analysis_label}。文本输出日志（.log/.out）与纯坐标文件（.xyz/.pdb）不适用于该分析，请改用对应的 .fchk/.fch/.wfn/.wfx/.mwfn/.molden.input 文件（Gaussian: `formchk job.chk job.fchk`；ORCA: `orca_2mkl job -molden`）。"
            ),
        ));
    }
    Ok(())
}

async fn charges_handler(
    State(state): State<AppState>,
    Json(req): Json<ChargeReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, &format!("原子电荷分析 ({})", req.method))?;
    let cmds = CommandGenerator::charge_commands(&req.method)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    if CommandGenerator::charge_requires_2026_12(&req.method) {
        let ver = state.engine.probe_multiwfn_version().await;
        if ver.version.is_some() && !ver.supports_2026_12_charges() {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                format!(
                    "当前 Multiwfn 版本 ({}) 不支持 {} 电荷（需要 Multiwfn 2026.12 或更高版本；旧版 Menu 7 仅支持至 20 MBIS）。请在引擎设置中切换至 Multiwfn 2026.12.11+。",
                    ver.display_label(),
                    req.method
                ),
            ));
        }
    }
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("电荷分析 ({})", req.method),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let mut charges = Vec::new();
    for gf in &res.generated_files {
        if gf.to_lowercase().ends_with(".chg") {
            if let Ok(c) = fs::read_to_string(gf) {
                charges = parse_chg_file(&c);
                if !charges.is_empty() {
                    break;
                }
            }
        }
    }
    if charges.is_empty() {
        charges = parse_charges(&res.stdout);
    }

    if !charges.is_empty() {
        let mut csv = String::from("atom_index,element,charge\n");
        for c in &charges {
            csv.push_str(&format!("{},{},{:.6}\n", c.index, c.element, c.charge));
        }
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            &format!("charges_{}", req.method.to_lowercase()),
            Some(&csv),
            None,
        )
        .await;
    }

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "method": req.method,
        "charges": charges,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn charges_compare_handler(
    State(state): State<AppState>,
    Json(req): Json<ChargeCompareReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "多方法原子电荷对比")?;
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let mut series = Vec::new();
    let mut ver_cache: Option<wavecraft_core::engine::MultiwfnVersionInfo> = None;
    for method in req.methods.into_iter().take(6) {
        let Ok(cmds) = CommandGenerator::charge_commands(&method) else {
            continue;
        };
        if CommandGenerator::charge_requires_2026_12(&method) {
            let ver = if let Some(ref v) = ver_cache {
                v.clone()
            } else {
                let probed = state.engine.probe_multiwfn_version().await;
                ver_cache = Some(probed.clone());
                probed
            };
            if ver.version.is_some() && !ver.supports_2026_12_charges() {
                continue;
            }
        }
        if let Ok(res) = state
            .engine
            .run_multiwfn(
                &req.file_path,
                &cmds,
                &format!("电荷对比 ({method})"),
                timeout_secs,
            )
            .await
        {
            let mut charges = Vec::new();
            for gf in &res.generated_files {
                if gf.to_lowercase().ends_with(".chg") {
                    if let Ok(c) = fs::read_to_string(gf) {
                        charges = parse_chg_file(&c);
                        if !charges.is_empty() {
                            break;
                        }
                    }
                }
            }
            if charges.is_empty() {
                charges = parse_charges(&res.stdout);
            }
            series.push(serde_json::json!({
                "method": method,
                "charges": charges,
                "duration_ms": res.duration_ms,
            }));
        }
    }
    Ok(Json(serde_json::json!({ "series": series })))
}

async fn bonds_handler(
    State(state): State<AppState>,
    Json(req): Json<BondReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, &format!("键级分析 ({})", req.method))?;
    let cmds = CommandGenerator::bond_order_commands(&req.method)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("键级分析 ({})", req.method),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let bond_orders = parse_bond_orders(&res.stdout);
    if !bond_orders.is_empty() {
        let mut csv = String::from("atom1_index,atom1,atom2_index,atom2,bond_order\n");
        for b in &bond_orders {
            csv.push_str(&format!(
                "{},{},{},{},{:.6}\n",
                b.atom1_index, b.atom1, b.atom2_index, b.atom2, b.bond_order
            ));
        }
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            &format!("bonds_{}", req.method.to_lowercase()),
            Some(&csv),
            None,
        )
        .await;
    }
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "method": req.method,
        "bond_orders": bond_orders,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn orbital_comp_handler(
    State(state): State<AppState>,
    Json(req): Json<OrbitalCompReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "分子轨道成分分析")?;
    let method = req.method.unwrap_or_else(|| "Mulliken".to_string());
    let cmds = CommandGenerator::orbital_composition_commands(req.orbital_index, &method);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("轨道 #{} 成分 ({})", req.orbital_index, method),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let compositions = parse_orbital_composition(&res.stdout);
    if !compositions.is_empty() {
        let mut csv = String::from("atom_index,element,percentage,s_pct,p_pct,d_pct\n");
        for c in &compositions {
            csv.push_str(&format!(
                "{},{},{:.4},{},{},{}\n",
                c.atom_index,
                c.element,
                c.percentage,
                c.s_pct.map(|v| format!("{v:.4}")).unwrap_or_default(),
                c.p_pct.map(|v| format!("{v:.4}")).unwrap_or_default(),
                c.d_pct.map(|v| format!("{v:.4}")).unwrap_or_default()
            ));
        }
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            &format!("mo{}_comp_{}", req.orbital_index, method.to_lowercase()),
            Some(&csv),
            None,
        )
        .await;
    }
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "orbital_index": req.orbital_index,
        "method": method,
        "compositions": compositions,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn orbital_cube_handler(
    State(state): State<AppState>,
    Json(req): Json<OrbitalCubeReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let grid = req.grid_quality.unwrap_or_else(|| "Coarse".to_string());
    let iso = req.isovalue.unwrap_or(0.03);
    let cmds = CommandGenerator::orbital_cube_commands(req.orbital_index, &grid);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("分子轨道 #{} Cube ({})", req.orbital_index, grid),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let Some(cube_id) = res.cube_id.clone() else {
        let detail = if let Some(ref cpath) = res.cube_path {
            match wavecraft_core::CubeData::from_file(cpath) {
                Ok(_) => format!("Cube 文件已生成但未能加入缓存: {cpath}"),
                Err(e) => format!("Multiwfn 已生成 Cube ({cpath})，但解析失败: {e}"),
            }
        } else {
            let tail: String = res
                .stdout
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            format!("Multiwfn 未生成轨道 Cube 文件（可改用较粗网格或检查日志）。\n{tail}")
        };
        return Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, detail));
    };
    let cube = state
        .engine
        .get_cached_cube(&cube_id)
        .await
        .ok_or_else(|| err_resp(StatusCode::INTERNAL_SERVER_ERROR, "Cube 缓存未命中"))?;
    let slice_2d = cube.extract_slice("xy", None);
    let isosurface = cube.extract_dual_isosurface(iso);

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "cube_id": cube_id,
        "cube_path": res.cube_path,
        "duration_ms": res.duration_ms,
        "slice_2d": slice_2d,
        "isosurface": isosurface,
        "stdout": res.stdout,
    })))
}

async fn realspace_handler(
    State(state): State<AppState>,
    Json(req): Json<RealspaceReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, &format!("实空间函数计算 ({})", req.func_id))?;
    let grid = req.grid_quality.unwrap_or_else(|| "Coarse".to_string());
    let iso = req.isovalue.unwrap_or(0.05);
    let plane = req.plane.unwrap_or_else(|| "xy".to_string());
    let cmds = CommandGenerator::realspace_cube_commands(&req.func_id, &grid)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("实空间函数 {} ({})", req.func_id, grid),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let Some(cube_id) = res.cube_id.clone() else {
        let detail = if let Some(ref cpath) = res.cube_path {
            match wavecraft_core::CubeData::from_file(cpath) {
                Ok(_) => format!("Cube 文件已生成但未能加入缓存: {cpath}"),
                Err(e) => format!("Multiwfn 已生成 Cube ({cpath})，但解析失败: {e}"),
            }
        } else {
            let tail: String = res
                .stdout
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            format!("Multiwfn 未生成实空间 Cube 文件（可改用较粗网格或检查日志）。\n{tail}")
        };
        return Err(err_resp(StatusCode::INTERNAL_SERVER_ERROR, detail));
    };
    let cube = state
        .engine
        .get_cached_cube(&cube_id)
        .await
        .ok_or_else(|| err_resp(StatusCode::INTERNAL_SERVER_ERROR, "Cube 缓存未命中"))?;
    let slice_2d = cube.extract_slice(&plane, req.slice_index);
    let isosurface = cube.extract_dual_isosurface(iso);

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "cube_id": cube_id,
        "cube_path": res.cube_path,
        "duration_ms": res.duration_ms,
        "slice_2d": slice_2d,
        "isosurface": isosurface,
        "stdout": res.stdout,
    })))
}

async fn cube_slice_handler(
    State(state): State<AppState>,
    AxumPath(cube_id): AxumPath<String>,
    Query(q): Query<SliceQuery>,
) -> Result<Json<Slice2DData>, (StatusCode, Json<ApiError>)> {
    let cube = state
        .engine
        .get_cached_cube(&cube_id)
        .await
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "Cube 缓存不存在或已过期"))?;
    let plane = q.plane.unwrap_or_else(|| "xy".to_string());
    Ok(Json(cube.extract_slice(&plane, q.index)))
}

fn parse_custom_stops(
    low: Option<&str>,
    mid: Option<&str>,
    high: Option<&str>,
) -> Option<[[f32; 3]; 3]> {
    let l = wavecraft_core::cube::parse_hex_rgb(low?)?;
    let m = wavecraft_core::cube::parse_hex_rgb(mid?)?;
    let h = wavecraft_core::cube::parse_hex_rgb(high?)?;
    Some([l, m, h])
}

#[derive(Deserialize)]
struct CubeStreamQuery {
    /// Start voxel index (0-based).
    offset: Option<usize>,
    /// Max number of voxels to return (capped at 1,048,576 voxels = 4 MiB float32 LE per chunk).
    limit: Option<usize>,
}

const MAX_CUBE_STREAM_CHUNK_VOXELS: usize = 1_048_576; // 4 MiB float32 LE per request

/// Bounded binary float32-LE chunked volume endpoint for large/periodic cubes.
/// Eliminates massive JSON serialization spikes (inspired by MatterViz stream broker:
/// https://github.com/Stardust0831/Multiwfn).
async fn cube_stream_handler(
    State(state): State<AppState>,
    AxumPath(cube_id): AxumPath<String>,
    Query(q): Query<CubeStreamQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let cube = state
        .engine
        .get_cached_cube(&cube_id)
        .await
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "Cube 缓存不存在或已过期"))?;
    let total = cube.values.len();
    let offset = q.offset.unwrap_or(0).min(total);
    let limit = q
        .limit
        .unwrap_or(MAX_CUBE_STREAM_CHUNK_VOXELS)
        .clamp(1, MAX_CUBE_STREAM_CHUNK_VOXELS);
    let end = offset.saturating_add(limit).min(total);

    let mut bytes = Vec::with_capacity((end - offset) * 4);
    for &v in &cube.values[offset..end] {
        bytes.extend_from_slice(&(v as f32).to_le_bytes());
    }
    let next_offset = if end < total { end } else { total };
    let eof = end >= total;

    Ok((
        StatusCode::OK,
        [
            (axum::http::header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                axum::http::header::HeaderName::from_static("x-cube-dims"),
                format!("{},{},{}", cube.dims[0], cube.dims[1], cube.dims[2]),
            ),
            (
                axum::http::header::HeaderName::from_static("x-cube-total-voxels"),
                total.to_string(),
            ),
            (
                axum::http::header::HeaderName::from_static("x-cube-offset"),
                offset.to_string(),
            ),
            (
                axum::http::header::HeaderName::from_static("x-cube-next-offset"),
                next_offset.to_string(),
            ),
            (
                axum::http::header::HeaderName::from_static("x-cube-eof"),
                eof.to_string(),
            ),
            (
                axum::http::header::HeaderName::from_static("x-cube-min"),
                format!("{:.8e}", cube.min_value),
            ),
            (
                axum::http::header::HeaderName::from_static("x-cube-max"),
                format!("{:.8e}", cube.max_value),
            ),
        ],
        bytes,
    ))
}

async fn system_memory_handler() -> impl IntoResponse {
    Json(wavecraft_core::cube::current_memory_budget())
}

async fn cube_isosurface_handler(
    State(state): State<AppState>,
    AxumPath(cube_id): AxumPath<String>,
    Query(q): Query<IsoQuery>,
) -> Result<Json<DualIsosurfaceResult>, (StatusCode, Json<ApiError>)> {
    extract_cube_surface(state, cube_id, q).await.map(Json)
}

async fn cube_isosurface_binary_handler(
    State(state): State<AppState>,
    AxumPath(cube_id): AxumPath<String>,
    Query(q): Query<IsoQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let include_colors = q.include_colors.unwrap_or(false);
    let surface = extract_cube_surface(state, cube_id, q).await?;
    let bytes = wavecraft_core::cube::encode_dual_isosurface_binary(&surface, include_colors);
    Ok(([(axum::http::header::CONTENT_TYPE, "application/octet-stream")], bytes))
}

async fn extract_cube_surface(
    state: AppState,
    cube_id: String,
    q: IsoQuery,
) -> Result<DualIsosurfaceResult, (StatusCode, Json<ApiError>)> {
    let cube = state
        .engine
        .get_cached_cube(&cube_id)
        .await
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "Cube 缓存不存在或已过期"))?;
    let iso = q.isovalue.unwrap_or(0.03);
    let color_cube = if let Some(ref ccid) = q.color_cube_id {
        state.engine.get_cached_cube(ccid).await
    } else {
        None
    };
    let mode = q.color_mode.unwrap_or_else(|| "bgr".to_string());
    let custom_range = match (q.color_min, q.color_max) {
        (Some(lo), Some(hi)) if hi > lo => Some([lo, hi]),
        _ => None,
    };
    let custom_stops = parse_custom_stops(
        q.color_low.as_deref(),
        q.color_mid.as_deref(),
        q.color_high.as_deref(),
    );
    Ok(cube.extract_mapped_isosurface_with_palette(
        iso,
        color_cube.as_deref(),
        &mode,
        custom_range,
        custom_stops,
    ))
}

async fn esp_mapped_surface_handler(
    State(state): State<AppState>,
    Json(req): Json<EspMappedReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "ESP 映射表面分析")?;
    let grid = req.grid_quality.unwrap_or_else(|| "Medium".to_string());
    let iso = req.isovalue.unwrap_or(0.001);
    let use_auto = req.auto_range.unwrap_or(true);
    let custom_range = if use_auto {
        None
    } else {
        match (req.color_min_au, req.color_max_au) {
            (Some(lo), Some(hi)) if lo.is_finite() && hi.is_finite() && hi > lo => Some([lo, hi]),
            _ => None,
        }
    };
    let cmds = CommandGenerator::esp_mapped_surface_commands(&grid);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;

    // The default ESP mapped surface request uses the ρ=0.001 density isosurface; use
    // Multiwfn's native shell optimization (ESPrhoiso=0.001, ESPrhonlay=1, internal ESP)
    // only for that isovalue. Other isovalues must keep the full-grid ESP cube.
    let shell_optimized = (iso - 0.001).abs() <= 1e-9;
    let shell_overrides = MultiwfnSettingsOverrides {
        esprhoiso: Some(0.001),
        esprhonlay: Some(1),
        force_internal_esp: true,
    };
    let res = if shell_optimized {
        state
            .engine
            .run_multiwfn_with_settings(
                &req.file_path,
                &cmds,
                &format!("ESP 映射表面 ({grid}, ρ={iso:.4} a.u.)"),
                timeout_secs,
                &shell_overrides,
            )
            .await
    } else {
        state
            .engine
            .run_multiwfn(
                &req.file_path,
                &cmds,
                &format!("ESP 映射表面 ({grid}, ρ={iso:.4} a.u.)"),
                timeout_secs,
            )
            .await
    }
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let mut isosurface = None;
    let mut slice_2d = None;
    let mut applied_range = [-0.042, 0.028];
    let mut surface_range: Option<[f64; 2]> = None;
    if let Some(ref cid) = res.cube_id {
        if let Some(density_cube) = state.engine.get_cached_cube(cid).await {
            let esp_cube = if let Some(ref ccid) = res.color_cube_id {
                state.engine.get_cached_cube(ccid).await
            } else {
                None
            };
            // The shell-optimized ESP cube is zero outside the rho=0.001 shell,
            // so its slices would be empty; keep the full-grid density slice.
            if let Some(ref ec) = esp_cube {
                if !shell_optimized {
                    slice_2d = Some(ec.extract_slice("xy", None));
                } else {
                    slice_2d = Some(density_cube.extract_slice("xy", None));
                }
            } else {
                slice_2d = Some(density_cube.extract_slice("xy", None));
            }
            let custom_stops = parse_custom_stops(
                req.color_low.as_deref(),
                req.color_mid.as_deref(),
                req.color_high.as_deref(),
            );
            let iso_res = density_cube.extract_mapped_isosurface_with_palette(
                iso,
                esp_cube.as_deref(),
                "bwr",
                custom_range,
                custom_stops,
            );
            if let Some(r) = iso_res.color_range {
                applied_range = r;
            }
            if let Some([lo, hi]) = iso_res.surface_value_range {
                if lo.abs() < 1e-12 && hi.abs() < 1e-12 {
                    return Err(err_resp(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Multiwfn 生成的 ESP 表面数值全为 0.0：请确认输入文件包含完整波函数系数（.fchk/.fch/.wfn/.wfx/.molden.input）且未被底层 MKL/LIBRETA 报错中断。",
                    ));
                }
            }
            surface_range = iso_res.surface_value_range;
            isosurface = Some(iso_res);
        }
    }

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "cube_id": res.cube_id,
        "color_cube_id": res.color_cube_id,
        "slice_2d": slice_2d,
        "isosurface": isosurface,
        "color_range_au": applied_range,
        "surface_range_au": surface_range,
        "shell_optimized": shell_optimized,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn dos_handler(
    State(state): State<AppState>,
    Json(req): Json<DosReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let fwhm = req.fwhm_ev.unwrap_or(0.6);
    let broadening = req.broadening.unwrap_or_else(|| "Gaussian".to_string());
    let num_points = req.num_points.unwrap_or(400);

    let mut orbitals = Vec::new();
    let mut stdout = String::new();
    let mut duration_ms = 0u128;

    let (_, _, quick_orbs) = quick_inspect_file(Path::new(&req.file_path));
    if !quick_orbs.is_empty() {
        orbitals = quick_orbs;
    }

    if orbitals.is_empty() {
        let cmds = vec!["6".into(), "3".into(), "-1".into(), "q".into()];
        let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
        let res = state
            .engine
            .run_multiwfn(&req.file_path, &cmds, "DOS 轨道能级提取", timeout_secs)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        orbitals = parse_orbitals(&res.stdout);
        stdout = res.stdout;
        duration_ms = res.duration_ms;
    }

    let curve = build_dos_curve(&orbitals, fwhm, &broadening, num_points);
    if !curve.points.is_empty() {
        let mut csv = String::from("energy_ev,tdos,occupied_dos,virtual_dos\n");
        for pt in &curve.points {
            csv.push_str(&format!(
                "{:.6},{:.6},{:.6},{:.6}\n",
                pt.energy_ev, pt.tdos, pt.occupied_dos, pt.virtual_dos
            ));
        }
        persist_synthetic_csv_artifact(
            &state.engine,
            &format!("DOS 态密度 ({broadening})"),
            &req.file_path,
            "tdos",
            &csv,
        )
        .await;
    }
    Ok(Json(serde_json::json!({
        "curve": curve,
        "orbitals": orbitals,
        "duration_ms": duration_ms,
        "stdout": stdout,
    })))
}

async fn spectrum_handler(
    State(state): State<AppState>,
    Json(req): Json<SpectrumReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let fwhm = req.fwhm.unwrap_or(0.0);
    let broadening = req.broadening.unwrap_or_else(|| "Gaussian".to_string());
    let num_points = req.num_points.unwrap_or(450);

    let clean_path = strip_matching_outer_quotes(&req.file_path);
    let p = Path::new(clean_path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "out" | "log" | "txt" | "dat" | "csv") {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "仅支持读取 .out / .log / .txt / .dat / .csv 光谱数据文件",
        ));
    }
    let meta = fs::metadata(p)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("无法访问光谱文件: {e}")))?;
    if !meta.is_file() || meta.len() > 64 * 1024 * 1024 {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "光谱输入文件不是普通文件或体积超过 64 MB 安全上限",
        ));
    }
    let raw_bytes = fs::read(p)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("读取光谱输入文件失败: {e}")))?;
    let content = decode_text_bytes(&raw_bytes);

    let peaks = parse_spectrum_peaks(&content, &req.spec_type);
    let thermo = parse_thermochemistry(&content);
    let st_upper = req.spec_type.to_ascii_uppercase();
    let normal_modes = if st_upper.contains("IR") || st_upper.contains("RAMAN") || st_upper.contains("VCD") {
        wavecraft_core::parser::parse_normal_modes(&content)
    } else {
        Vec::new()
    };
    let curve = build_spectrum_curve(&peaks, &req.spec_type, fwhm, &broadening, num_points);
    if !curve.x_values.is_empty() {
        let mut csv = format!("x_{},intensity\n", req.spec_type.to_lowercase());
        for (x, y) in curve.x_values.iter().zip(curve.y_values.iter()) {
            csv.push_str(&format!("{x:.6},{y:.6}\n"));
        }
        persist_synthetic_csv_artifact(
            &state.engine,
            &format!("光谱分析 ({})", req.spec_type),
            clean_path,
            &format!("spectrum_{}", req.spec_type.to_lowercase()),
            &csv,
        )
        .await;
    }

    Ok(Json(serde_json::json!({
        "curve": curve,
        "thermochemistry": thermo,
        "peak_count": peaks.len(),
        "normal_modes": normal_modes,
    })))
}

async fn weak_interaction_handler(
    State(state): State<AppState>,
    Json(req): Json<WeakReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let clean_path = strip_matching_outer_quotes(&req.file_path);
    let clean_path = clean_path.strip_prefix(r"\\?\").unwrap_or(clean_path);
    let path_obj = Path::new(clean_path);
    if !path_obj.is_file() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("输入文件不存在或不可读: {clean_path}"),
        ));
    }

    let (quick_atoms, quick_summary, _quick_orbitals) = quick_inspect_file(path_obj);
    let num_atoms = quick_summary
        .num_atoms
        .or((!quick_atoms.is_empty()).then_some(quick_atoms.len()));
    let has_wavefunction = CommandGenerator::path_likely_has_wavefunction(clean_path);

    if !has_wavefunction && CommandGenerator::weak_interaction_requires_wavefunction(&req.method) {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!(
                "当前文件不含波函数信息，{} 分析需要 .fchk/.fch/.wfn/.wfx/.molden 等波函数文件；纯坐标文件请改用 IGM、mIGM 或 Promolecular NCI",
                req.method
            ),
        ));
    }

    CommandGenerator::validate_weak_fragments(req.fragment_atoms.as_deref(), num_atoms)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    let grid = req.grid_quality.unwrap_or_else(|| "Coarse".to_string());
    let mode = req.output_mode.unwrap_or_else(|| "scatter".to_string());
    let iso = req.isovalue.unwrap_or_else(|| {
        let m = req.method.to_uppercase();
        if m.contains("IGM") {
            0.005
        } else {
            0.5
        }
    });
    let cmds = CommandGenerator::weak_interaction_commands_for_wfn(
        &req.method,
        &grid,
        &mode,
        req.fragment_atoms.as_deref(),
        has_wavefunction,
    );

    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            clean_path,
            &cmds,
            &format!("弱相互作用 {} ({})", req.method, mode),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

fn encode_base64_f32_le(vals: &[f32]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bytes = Vec::with_capacity(vals.len() * 4);
    for &v in vals {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

    let mut scatter_points = Vec::new();
    let mut scatter_packed_b64 = String::new();
    let mut scatter_packed_count = 0usize;
    let mut scatter_raw_count = 0usize;
    let mut scatter_is_intra = false;
    for gf in &res.generated_files {
        let lower = gf.to_lowercase();
        if lower.ends_with("output.txt") {
            if let Ok(txt) = fs::read_to_string(gf) {
                let packed = parse_nci_points_packed(&txt, 12_000, 120_000);
                scatter_points = packed.points;
                scatter_packed_count = packed.packed_xy.len() / 2;
                scatter_raw_count = packed.raw_count;
                scatter_is_intra = packed.is_intra;
                if !packed.packed_xy.is_empty() {
                    scatter_packed_b64 = encode_base64_f32_le(&packed.packed_xy);
                }
                break;
            }
        }
    }

    let mut slice_2d = None;
    let mut isosurface = None;
    if let Some(ref cid) = res.cube_id {
        if let Some(cube) = state.engine.get_cached_cube(cid).await {
            slice_2d = Some(cube.extract_slice("xy", None));
            let color_cube = if let Some(ref ccid) = res.color_cube_id {
                state.engine.get_cached_cube(ccid).await
            } else {
                None
            };
            isosurface = Some(cube.extract_mapped_isosurface(iso, color_cube.as_deref(), "bgr"));
        }
    }

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "method": req.method,
        "mode": mode,
        "scatter_points": scatter_points,
        "scatter_packed_b64": scatter_packed_b64,
        "scatter_packed_count": scatter_packed_count,
        "scatter_raw_count": scatter_raw_count,
        "scatter_is_intra": scatter_is_intra,
        "cube_id": res.cube_id,
        "color_cube_id": res.color_cube_id,
        "slice_2d": slice_2d,
        "isosurface": isosurface,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn weak_interaction_raw_scatter_handler(
    State(state): State<AppState>,
    axum::extract::Path(task_id): axum::extract::Path<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if task_id.is_empty()
        || task_id.len() > 64
        || !task_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(ApiError {
                error: "无效的任务 ID".to_string(),
            }),
        ));
    }
    let cfg = state.engine.get_config().await;
    let output_path = PathBuf::from(&cfg.work_dir_root)
        .join(format!("run_{task_id}"))
        .join("output.txt");
    if !output_path.is_file() {
        return Err((
            StatusCode::NOT_FOUND,
            Json(ApiError {
                error: "未找到该任务的原始散点输出文件 (output.txt)".to_string(),
            }),
        ));
    }
    let (xy_f32, is_intra) = tokio::task::spawn_blocking(move || {
        let txt = fs::read_to_string(&output_path).map_err(|e| e.to_string())?;
        Ok::<(Vec<f32>, bool), String>(parse_nci_points_raw_xy(&txt))
    })
    .await
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiError {
                error: format!("任务线程异常: {e}"),
            }),
        )
    })?
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiError {
                error: format!("读取原始散点失败: {e}"),
            }),
        )
    })?;

    let point_count = xy_f32.len() / 2;
    let mut bytes = Vec::with_capacity(xy_f32.len() * 4);
    for v in xy_f32 {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    let mut resp_headers = axum::http::HeaderMap::new();
    resp_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    if let Ok(v) = HeaderValue::from_str(&point_count.to_string()) {
        resp_headers.insert(
            axum::http::header::HeaderName::from_static("x-wavecraft-point-count"),
            v,
        );
    }
    resp_headers.insert(
        axum::http::header::HeaderName::from_static("x-wavecraft-is-intra"),
        HeaderValue::from_static(if is_intra { "1" } else { "0" }),
    );
    Ok((resp_headers, bytes))
}

async fn aim_handler(
    State(state): State<AppState>,
    Json(req): Json<SimpleFileReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "AIM 临界点拓扑分析")?;
    let cmds = CommandGenerator::aim_topology_commands();
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(&req.file_path, &cmds, "AIM 临界点拓扑分析", timeout_secs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let mut cps_txt: Option<String> = None;
    let mut cpprop_txt: Option<String> = None;
    for gf in &res.generated_files {
        let fname = Path::new(gf)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();
        if fname == "cps.txt" {
            cps_txt = fs::read_to_string(gf).ok();
        } else if fname.ends_with("cpprop.txt") {
            cpprop_txt = fs::read_to_string(gf).ok();
        }
    }

    let critical_points =
        parse_critical_points(&res.stdout, cps_txt.as_deref(), cpprop_txt.as_deref());
    if !critical_points.is_empty() {
        let mut csv = String::from("index,type_code,type_label,x,y,z,rho,laplacian,elf\n");
        for cp in &critical_points {
            csv.push_str(&format!(
                "{},{},{},{:.6},{:.6},{:.6},{},{},{}\n",
                cp.index,
                cp.cp_type_code,
                cp.cp_type_label,
                cp.x,
                cp.y,
                cp.z,
                cp.rho.map(|v| format!("{v:.6}")).unwrap_or_default(),
                cp.laplacian.map(|v| format!("{v:.6}")).unwrap_or_default(),
                cp.elf.map(|v| format!("{v:.6}")).unwrap_or_default()
            ));
        }
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            "aim_critical_points",
            Some(&csv),
            None,
        )
        .await;
    }

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "critical_points": critical_points,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn aromaticity_handler(
    State(state): State<AppState>,
    Json(req): Json<SimpleFileReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let method = req.method.unwrap_or_else(|| "HOMA".to_string());
    let ring_atoms = req.ring_atoms.unwrap_or_default();
    let cmds = CommandGenerator::aromaticity_commands(&method, &ring_atoms)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("芳香性分析 ({method})"),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let aromaticity = parse_aromaticity(&res.stdout);
    let arom_json = serde_json::json!({
        "method": method,
        "ring_atoms": ring_atoms,
        "aromaticity": aromaticity,
    });
    persist_task_structured_artifacts(
        &state.engine,
        &res.task_id,
        &res.run_dir,
        &req.file_path,
        &format!("aromaticity_{}", method.to_lowercase()),
        None,
        Some(&arom_json),
    )
    .await;
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "method": method,
        "ring_atoms": ring_atoms,
        "aromaticity": aromaticity,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn export_handler(
    State(state): State<AppState>,
    Json(req): Json<ExportReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let (cmds, filename) = CommandGenerator::export_commands(&req.format)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("导出格式 ({})", req.format),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let target = Path::new(&res.run_dir).join(&filename);
    let size_bytes = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    let preview = fs::read_to_string(&target)
        .map(|s| s.chars().take(6000).collect::<String>())
        .unwrap_or_default();

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "filename": filename,
        "exported_path": target.to_string_lossy().to_string(),
        "size_bytes": size_bytes,
        "preview": preview,
        "duration_ms": res.duration_ms,
    })))
}

async fn execute_raw_handler(
    State(state): State<AppState>,
    Json(req): Json<ExecuteRawReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    MultiwfnEngine::validate_raw_commands(&req.commands)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let name = req.task_name.unwrap_or_else(|| "自定义 Multiwfn 指令".to_string());
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(&req.file_path, &req.commands, &name, timeout_secs)
        .await
        .map_err(|e| {
            let status = if e.contains("forrtl 59")
                || e.contains("forrtl 24")
                || e.contains("无法识别输入命令")
                || e.contains("输入文件不存在")
            {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            err_resp(status, e)
        })?;

    let charges = parse_charges(&res.stdout);
    let bond_orders = parse_bond_orders(&res.stdout);
    let mut slice_2d = None;
    let mut isosurface = None;
    if let Some(ref cid) = res.cube_id {
        if let Some(cube) = state.engine.get_cached_cube(cid).await {
            slice_2d = Some(cube.extract_slice("xy", None));
            isosurface = Some(cube.extract_dual_isosurface(0.03));
        }
    }

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
        "stderr": res.stderr,
        "generated_files": res.generated_files,
        "cube_id": res.cube_id,
        "charges": charges,
        "bond_orders": bond_orders,
        "slice_2d": slice_2d,
        "isosurface": isosurface,
    })))
}

async fn line_handler(
    State(state): State<AppState>,
    Json(req): Json<LineReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let cmds = CommandGenerator::line_commands(&req.func_id, req.atom1, req.atom2)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("线性质剖面 {} ({}-{})", req.func_id, req.atom1, req.atom2),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let mut points = Vec::new();
    for gf in &res.generated_files {
        if gf.to_lowercase().ends_with("line.txt") {
            if let Ok(c) = fs::read_to_string(gf) {
                points = parse_line_txt(&c);
                break;
            }
        }
    }

    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "func_id": req.func_id,
        "atom1": req.atom1,
        "atom2": req.atom2,
        "points": points,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn fuzzy_handler(
    State(state): State<AppState>,
    Json(req): Json<SimpleFileReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "Fuzzy 原子空间分析")?;
    let analysis = req.method.unwrap_or_else(|| "li_di".to_string());
    let cmds = CommandGenerator::fuzzy_commands(&analysis);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("Fuzzy 原子空间 ({analysis})"),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let fuzzy = parse_fuzzy_lidi(&res.stdout);
    if let Ok(fj) = serde_json::to_value(&fuzzy) {
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            &format!("fuzzy_{analysis}"),
            None,
            Some(&fj),
        )
        .await;
    }
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "analysis": analysis,
        "fuzzy": fuzzy,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn cdft_handler(
    State(state): State<AppState>,
    Json(req): Json<SimpleFileReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "概念密度泛函 (CDFT) 分析")?;
    let mode = req.method.unwrap_or_else(|| "ow_fukui".to_string());
    let cmds = CommandGenerator::cdft_commands(&mode);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            &format!("概念 DFT ({mode})"),
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let entries = parse_cdft_fukui(&res.stdout);
    if !entries.is_empty() {
        let mut csv = String::from("atom_index,element,f_minus,f_plus,f_zero,dual_descriptor\n");
        for e in &entries {
            csv.push_str(&format!(
                "{},{},{},{},{},{}\n",
                e.index,
                e.element,
                e.f_minus.map(|v| format!("{v:.6}")).unwrap_or_default(),
                e.f_plus.map(|v| format!("{v:.6}")).unwrap_or_default(),
                e.f_zero.map(|v| format!("{v:.6}")).unwrap_or_default(),
                e.dual_descriptor.map(|v| format!("{v:.6}")).unwrap_or_default()
            ));
        }
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            &format!("cdft_{mode}"),
            Some(&csv),
            None,
        )
        .await;
    }
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "mode": mode,
        "entries": entries,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

#[derive(Deserialize)]
struct FragmentMultipoleReq {
    file_path: String,
    fragments: Vec<String>,
    partition: Option<String>,
    origin_mode: Option<String>,
    timeout_secs: Option<u64>,
}

fn parse_atom_indices_expr(expr: &str, max_atoms: usize) -> Result<Vec<usize>, String> {
    let mut indices = Vec::new();
    for raw in expr.split([',', '，', ' ']) {
        let tok = raw.trim();
        if tok.is_empty() {
            continue;
        }
        if let Some((a_s, b_s)) = tok.split_once('-') {
            let a: usize = a_s
                .trim()
                .parse()
                .map_err(|_| format!("片段原子范围格式无效: {tok}"))?;
            let b: usize = b_s
                .trim()
                .parse()
                .map_err(|_| format!("片段原子范围格式无效: {tok}"))?;
            if a == 0 || b == 0 || a > b {
                return Err(format!("片段原子范围非法 (需 1 ≤ 起始 ≤ 结束): {tok}"));
            }
            if b > max_atoms {
                return Err(format!("片段原子序号 {b} 超出分子总原子数 {max_atoms}"));
            }
            for i in a..=b {
                if !indices.contains(&i) {
                    indices.push(i);
                }
            }
        } else {
            let i: usize = tok
                .parse()
                .map_err(|_| format!("片段原子序号无效: {tok}"))?;
            if i == 0 || i > max_atoms {
                return Err(format!("片段原子序号 {i} 超出有效范围 1..={max_atoms}"));
            }
            if !indices.contains(&i) {
                indices.push(i);
            }
        }
    }
    if indices.is_empty() {
        return Err("片段原子列表不能为空（示例: 1-12 或 1,3,5-8）".to_string());
    }
    Ok(indices)
}

async fn multipole_handler(
    State(state): State<AppState>,
    Json(req): Json<SimpleFileReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "电偶极/多极矩分析")?;
    let cmds = CommandGenerator::multipole_commands();
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(
            &req.file_path,
            &cmds,
            "电偶极/多极矩与 <R^2>",
            timeout_secs,
        )
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let multipole = parse_multipole(&res.stdout);
    if let Ok(mj) = serde_json::to_value(&multipole) {
        let csv = format!(
            "metric,value,unit\ndipole_total,{},Debye\ndipole_x,{},Debye\ndipole_y,{},Debye\ndipole_z,{},Debye\nspatial_extent_r2,{},a.u.\n",
            multipole.dipole_debye.map(|v| format!("{v:.6}")).unwrap_or_default(),
            multipole.dipole_xyz_debye.map(|a| format!("{:.6}", a[0])).unwrap_or_default(),
            multipole.dipole_xyz_debye.map(|a| format!("{:.6}", a[1])).unwrap_or_default(),
            multipole.dipole_xyz_debye.map(|a| format!("{:.6}", a[2])).unwrap_or_default(),
            multipole.spatial_extent_r2.map(|v| format!("{v:.6}")).unwrap_or_default(),
        );
        persist_task_structured_artifacts(
            &state.engine,
            &res.task_id,
            &res.run_dir,
            &req.file_path,
            "multipole",
            Some(&csv),
            Some(&mj),
        )
        .await;
    }
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "multipole": multipole,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn fragment_multipole_handler(
    State(state): State<AppState>,
    Json(req): Json<FragmentMultipoleReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "片段偶极矩分析")?;
    let fragments: Vec<String> = req
        .fragments
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if fragments.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "请至少提供一个片段原子范围（如 1-12; 13-25）",
        ));
    }
    if fragments.len() > 8 {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "单次最多支持同时计算 8 个片段的偶极矩",
        ));
    }

    let inspect = state
        .engine
        .inspect_molecule(&req.file_path)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let max_atoms = inspect.atoms.len();
    let partition = req.partition.as_deref().unwrap_or("becke").to_string();
    let origin_mode = req.origin_mode.as_deref().unwrap_or("centroid").to_string();
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    const ANG_TO_BOHR: f64 = 1.889_726_124_625_77;

    let mut validated: Vec<(String, Vec<usize>, [f64; 3])> = Vec::new();
    for expr in &fragments {
        let idxs = parse_atom_indices_expr(expr, max_atoms)
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
        let mut cx = 0.0f64;
        let mut cy = 0.0f64;
        let mut cz = 0.0f64;
        let mut count = 0usize;
        for &ai in &idxs {
            if let Some(a) = inspect.atoms.iter().find(|a| a.index == ai) {
                cx += a.x;
                cy += a.y;
                cz += a.z;
                count += 1;
            }
        }
        let centroid = if count > 0 {
            [cx / count as f64, cy / count as f64, cz / count as f64]
        } else {
            [0.0, 0.0, 0.0]
        };
        validated.push((expr.clone(), idxs, centroid));
    }

    let mut frag_results = Vec::new();
    let mut combined_stdout = String::new();
    let mut total_dur = 0u128;
    let mut last_task_id = String::new();
    let mut last_run_dir = String::new();

    for (fi, (expr, idxs, centroid_ang)) in validated.iter().enumerate() {
        let ref_bohr = if origin_mode == "centroid" {
            Some([
                centroid_ang[0] * ANG_TO_BOHR,
                centroid_ang[1] * ANG_TO_BOHR,
                centroid_ang[2] * ANG_TO_BOHR,
            ])
        } else {
            None
        };
        let origin_ang = if origin_mode == "centroid" {
            *centroid_ang
        } else {
            [0.0, 0.0, 0.0]
        };
        let cmds = CommandGenerator::fragment_multipole_commands(expr, &partition, ref_bohr);
        let label = format!("片段 {}", fi + 1);
        let res = state
            .engine
            .run_multiwfn(
                &req.file_path,
                &cmds,
                &format!("片段偶极矩 ({label}: {expr})"),
                timeout_secs,
            )
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        total_dur += res.duration_ms;
        last_task_id = res.task_id.clone();
        last_run_dir = res.run_dir.clone();
        combined_stdout.push_str(&format!("\n=== {label} ({expr}) ===\n"));
        combined_stdout.push_str(&res.stdout);

        let parsed = parse_fuzzy_fragment_multipole(&res.stdout);
        frag_results.push(serde_json::json!({
            "label": label,
            "atom_expr": expr,
            "atom_count": idxs.len(),
            "partition": partition,
            "origin_mode": origin_mode,
            "origin_angstrom": origin_ang,
            "num_electrons": parsed.num_electrons,
            "net_charge": parsed.net_charge,
            "dipole_debye": parsed.dipole_debye,
            "dipole_xyz_debye": parsed.dipole_xyz_debye,
            "dipole_xyz_au": parsed.dipole_xyz_au,
            "spatial_extent_r2": parsed.spatial_extent_r2,
        }));
    }

    // Compute pairwise dipole angles (degrees) between fragments
    let mut pairwise_angles = Vec::new();
    for i in 0..frag_results.len() {
        for j in (i + 1)..frag_results.len() {
            let vi = frag_results[i]["dipole_xyz_debye"]
                .as_array()
                .filter(|a| a.len() == 3)
                .map(|a| {
                    [
                        a[0].as_f64().unwrap_or(0.0),
                        a[1].as_f64().unwrap_or(0.0),
                        a[2].as_f64().unwrap_or(0.0),
                    ]
                });
            let vj = frag_results[j]["dipole_xyz_debye"]
                .as_array()
                .filter(|a| a.len() == 3)
                .map(|a| {
                    [
                        a[0].as_f64().unwrap_or(0.0),
                        a[1].as_f64().unwrap_or(0.0),
                        a[2].as_f64().unwrap_or(0.0),
                    ]
                });
            if let (Some(a), Some(b)) = (vi, vj) {
                let na = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
                let nb = (b[0] * b[0] + b[1] * b[1] + b[2] * b[2]).sqrt();
                if na > 1e-6 && nb > 1e-6 {
                    let cos_t = ((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (na * nb))
                        .clamp(-1.0, 1.0);
                    pairwise_angles.push(serde_json::json!({
                        "pair": format!("片段 {} - 片段 {}", i + 1, j + 1),
                        "angle_deg": cos_t.acos().to_degrees(),
                    }));
                }
            }
        }
    }

    let mut csv = String::from(
        "label,atom_expr,atom_count,partition,origin_mode,net_charge,dipole_total_debye,mu_x_debye,mu_y_debye,mu_z_debye,r2_au\n",
    );
    for fr in &frag_results {
        let xyz = fr["dipole_xyz_debye"].as_array();
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{},{}\n",
            fr["label"].as_str().unwrap_or(""),
            fr["atom_expr"].as_str().unwrap_or("").replace(',', ";"),
            fr["atom_count"].as_u64().unwrap_or(0),
            partition,
            origin_mode,
            fr["net_charge"].as_f64().map(|v| format!("{v:.6}")).unwrap_or_default(),
            fr["dipole_debye"].as_f64().map(|v| format!("{v:.6}")).unwrap_or_default(),
            xyz.and_then(|a| a.first()).and_then(|v| v.as_f64()).map(|v| format!("{v:.6}")).unwrap_or_default(),
            xyz.and_then(|a| a.get(1)).and_then(|v| v.as_f64()).map(|v| format!("{v:.6}")).unwrap_or_default(),
            xyz.and_then(|a| a.get(2)).and_then(|v| v.as_f64()).map(|v| format!("{v:.6}")).unwrap_or_default(),
            fr["spatial_extent_r2"].as_f64().map(|v| format!("{v:.4}")).unwrap_or_default(),
        ));
    }
    let json_payload = serde_json::json!({
        "partition": partition,
        "origin_mode": origin_mode,
        "fragments": frag_results,
        "pairwise_angles": pairwise_angles,
    });
    if !last_task_id.is_empty() {
        persist_task_structured_artifacts(
            &state.engine,
            &last_task_id,
            &last_run_dir,
            &req.file_path,
            "fragment_dipole",
            Some(&csv),
            Some(&json_payload),
        )
        .await;
    }

    Ok(Json(serde_json::json!({
        "task_id": last_task_id,
        "partition": partition,
        "origin_mode": origin_mode,
        "fragments": frag_results,
        "pairwise_angles": pairwise_angles,
        "duration_ms": total_dur,
        "stdout": combined_stdout,
    })))
}

async fn planarity_handler(
    State(state): State<AppState>,
    Json(req): Json<PlanarityReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let heavy_only = req.heavy_only.unwrap_or(true);
    let cmds = CommandGenerator::mpp_planarity_commands(heavy_only);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(&req.file_path, &cmds, "分子平面性 (MPP/SDP)", timeout_secs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let planarity = parse_mpp_planarity(&res.stdout);
    let mut csv = format!(
        "# MPP (Angstrom): {}\n# SDP (Angstrom): {}\n# Max positive (Angstrom): {}\n# Max negative (Angstrom): {}\n# Heavy atoms only: {}\natom_index,element,deviation_angstrom\n",
        planarity.mpp_angstrom.map(|v| format!("{v:.6}")).unwrap_or_default(),
        planarity.sdp_angstrom.map(|v| format!("{v:.6}")).unwrap_or_default(),
        planarity.max_positive_angstrom.map(|v| format!("{v:.6}")).unwrap_or_default(),
        planarity.max_negative_angstrom.map(|v| format!("{v:.6}")).unwrap_or_default(),
        heavy_only
    );
    for a in &planarity.atom_deviations {
        csv.push_str(&format!(
            "{},{},{:.6}\n",
            a.atom_index, a.element, a.deviation_angstrom
        ));
    }
    let pj = serde_json::json!({
        "heavy_only": heavy_only,
        "planarity": planarity,
    });
    persist_task_structured_artifacts(
        &state.engine,
        &res.task_id,
        &res.run_dir,
        &req.file_path,
        "mpp_planarity",
        Some(&csv),
        Some(&pj),
    )
    .await;
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "heavy_only": heavy_only,
        "planarity": planarity,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}

async fn esp_surface_handler(
    State(state): State<AppState>,
    Json(req): Json<EspSurfaceReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    require_wavefunction_file(&req.file_path, "ESP 分子表面定量分析 (Menu 12)")?;
    let spacing = req.grid_spacing.unwrap_or(0.25);
    let cmds = CommandGenerator::esp_surface_commands(spacing);
    let timeout_secs = resolve_multiwfn_timeout(&state, req.timeout_secs).await;
    let res = state
        .engine
        .run_multiwfn(&req.file_path, &cmds, "ESP 分子表面定量分析", timeout_secs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let esp = parse_esp_surface(&res.stdout);
    let ej = serde_json::json!({
        "grid_spacing_bohr": spacing,
        "esp": esp,
    });
    let csv = format!(
        "metric,value,unit\nvolume,{},Angstrom^3\noverall_area,{},Angstrom^2\nvs_min,{},kcal/mol\nvs_max,{},kcal/mol\nsigma2_tot,{},(kcal/mol)^2\nbalance_nu,{},\npi_internal_charge_sep,{},kcal/mol\nmpi,{},kcal/mol\npolar_area_pct,{},%\nnonpolar_area_pct,{},%\n",
        esp.volume_angstrom3.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.overall_area_angstrom2.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.vs_min_kcal.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.vs_max_kcal.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.sigma2_tot_kcal2.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.balance_nu.map(|v| format!("{v:.6}")).unwrap_or_default(),
        esp.internal_charge_sep_pi_kcal.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.mpi_kcal.map(|v| format!("{v:.4}")).unwrap_or_default(),
        esp.polar_area_pct.map(|v| format!("{v:.2}")).unwrap_or_default(),
        esp.nonpolar_area_pct.map(|v| format!("{v:.2}")).unwrap_or_default(),
    );
    persist_task_structured_artifacts(
        &state.engine,
        &res.task_id,
        &res.run_dir,
        &req.file_path,
        "esp_surface_stats",
        Some(&csv),
        Some(&ej),
    )
    .await;
    Ok(Json(serde_json::json!({
        "task_id": res.task_id,
        "grid_spacing": spacing,
        "esp": esp,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
    })))
}


fn percent_encode_rfc5987(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        let ch = *b;
        let is_unreserved = ch.is_ascii_alphanumeric()
            || matches!(ch, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(ch as char);
        } else {
            out.push_str(&format!("%{ch:02X}"));
        }
    }
    out
}

fn build_content_disposition(fname: &str) -> String {
    let clean = fname.replace(['"', '\r', '\n', '\\'], "_");
    let ascii_fallback: String = clean
        .chars()
        .map(|c| if c.is_ascii() && !c.is_ascii_control() { c } else { '_' })
        .collect();
    let fallback = if ascii_fallback.trim_matches('_').is_empty() {
        "download.bin".to_string()
    } else {
        ascii_fallback
    };
    if clean.is_ascii() {
        format!("attachment; filename=\"{clean}\"")
    } else {
        let encoded = percent_encode_rfc5987(&clean);
        format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
    }
}

async fn download_handler(
    State(state): State<AppState>,
    Query(q): Query<DownloadQuery>,
) -> Response {
    let cfg = state.engine.get_config().await;
    let safe_path = match verify_download_within_workdir(&cfg.work_dir_root, &q.path) {
        Ok(p) => p,
        Err(StatusCode::NOT_FOUND) => {
            return (StatusCode::NOT_FOUND, "File not found").into_response();
        }
        Err(code) => {
            return (
                code,
                "Forbidden: download restricted to WaveCraft workspace_runs",
            )
                .into_response();
        }
    };

    let fname = safe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download.txt");
    let disposition = build_content_disposition(fname);
    match fs::read(&safe_path) {
        Ok(bytes) => {
            let mut resp = Response::new(Body::from(bytes));
            *resp.status_mut() = StatusCode::OK;
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            if let Ok(hv) = HeaderValue::from_str(&disposition) {
                resp.headers_mut().insert(header::CONTENT_DISPOSITION, hv);
            }
            resp
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Read error: {e}"),
        )
            .into_response(),
    }
}


fn find_frontend_dist() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = env::current_dir() {
        candidates.push(cwd.join("frontend").join("dist"));
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("frontend").join("dist"));
            candidates.push(dir.join("dist"));
            // Also walk up 2 levels (e.g. target/release/wavecraft-app.exe -> repo_root/frontend/dist)
            if let Some(parent1) = dir.parent() {
                candidates.push(parent1.join("frontend").join("dist"));
                if let Some(parent2) = parent1.parent() {
                    candidates.push(parent2.join("frontend").join("dist"));
                }
            }
        }
    }
    candidates.into_iter().find(|p| p.join("index.html").exists())
}

async fn no_cache_html_middleware(req: Request, next: Next) -> Response {
    let is_html_route = req.uri().path() == "/" || req.uri().path().ends_with(".html");
    let mut resp = next.run(req).await;
    if is_html_route {
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store, no-cache, must-revalidate"),
        );
    }
    resp
}

fn launch_desktop_browser(url: &str) {
    #[cfg(windows)]
    {
        let mut edge_candidates: Vec<PathBuf> = Vec::new();
        for env_key in ["PROGRAMFILES(X86)", "PROGRAMFILES"] {
            if let Ok(root) = env::var(env_key) {
                edge_candidates.push(
                    PathBuf::from(root)
                        .join("Microsoft")
                        .join("Edge")
                        .join("Application")
                        .join("msedge.exe"),
                );
            }
        }
        for edge in edge_candidates {
            if edge.exists()
                && std::process::Command::new(&edge)
                    .arg(format!("--app={url}"))
                    .arg("--window-size=1600,980")
                    .spawn()
                    .is_ok()
            {
                return;
            }
        }
        let mut fallback = std::process::Command::new("cmd");
        fallback.args(["/C", "start", "", url]);
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            fallback.creation_flags(CREATE_NO_WINDOW);
        }
        let _ = fallback.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

const FAVICON_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#818cf8"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="#0f172a"/><path d="M12 36c6-16 12-16 18 0s12 16 22-8" fill="none" stroke="url(#g)" stroke-width="5.5" stroke-linecap="round"/><circle cx="21" cy="24" r="4" fill="#38bdf8"/><circle cx="44" cy="40" r="4" fill="#a78bfa"/></svg>"##;

async fn favicon_handler() -> impl IntoResponse {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "image/svg+xml"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        FAVICON_SVG,
    )
}


#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "-V" || a == "--version") {
        println!("wavecraft-app {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if args.iter().any(|a| a == "-h" || a == "--help") {
        println!(
            "WaveCraft {} - Quantum Chemistry Wavefunction Analysis Workbench\n\n\
             Usage: wavecraft-app [OPTIONS]\n\n\
             Options:\n  \
             --port <PORT>   HTTP server port (default: 18420)\n  \
             --no-open       Do not auto-open desktop browser window\n  \
             --self-test     Run Multiwfn contract compatibility self-test and exit\n  \
             -V, --version   Print version and exit\n  \
             -h, --help      Print help and exit",
            env!("CARGO_PKG_VERSION")
        );
        return;
    }

    if args.iter().any(|a| a == "--self-test") {
        let cfg = WaveCraftConfig::load_or_create();
        let engine = MultiwfnEngine::new(cfg);
        let report = engine.run_contract_self_test(None).await;
        println!(
            "=== WaveCraft {} Multiwfn Contract Self-Test ===",
            env!("CARGO_PKG_VERSION")
        );
        println!(
            "Multiwfn: {} (release/update date: {})",
            report.multiwfn_version.version.as_deref().unwrap_or("unknown"),
            report.multiwfn_version.release_date.as_deref().unwrap_or("unknown")
        );
        println!("Sample: {}", report.sample_file);
        for c in &report.checks {
            println!(
                "[{}] {} ({} ms) - {}",
                if c.passed { "PASS" } else { "FAIL" },
                c.name,
                c.duration_ms,
                c.detail
            );
        }
        println!(
            "SUMMARY: {}/{} passed in {} ms -> {}",
            report.passed,
            report.total,
            report.duration_ms,
            if report.ok { "OK" } else { "FAILED" }
        );
        if !report.ok {
            std::process::exit(1);
        }
        return;
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            env::var("RUST_LOG").unwrap_or_else(|_| "wavecraft_app=info,wavecraft_core=info".into()),
        )
        .init();

    let no_open = args.iter().any(|a| a == "--no-open");
    let mut port: u16 = 18420;
    for window in args.windows(2) {
        if window[0] == "--port" {
            if let Ok(p) = window[1].parse::<u16>() {
                port = p;
            }
        }
    }

    let cfg = WaveCraftConfig::load_or_create();
    info!("WaveCraft v4.0 Core 启动中...");
    info!("Multiwfn 路径: {:?}", cfg.multiwfn_path);
    info!("示例目录: {:?}", cfg.examples_dir);

    let session_token = Arc::new(format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    ));
    let restored_jobs = load_batch_jobs_from_disk(&cfg.work_dir_root);
    let engine = Arc::new(MultiwfnEngine::new(cfg));
    let state = AppState {
        engine,
        session_token,
        port,
        batch_jobs: Arc::new(tokio::sync::RwLock::new(restored_jobs)),
    };

    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut allowed_origin_strings = vec![
        format!("http://127.0.0.1:{port}"),
        format!("http://localhost:{port}"),
    ];
    #[cfg(debug_assertions)]
    {
        allowed_origin_strings.push("http://127.0.0.1:5173".to_string());
        allowed_origin_strings.push("http://localhost:5173".to_string());
    }
    let allowed_origins = allowed_origin_strings
        .into_iter()
        .filter_map(|o| HeaderValue::from_str(&o).ok())
        .collect::<Vec<_>>();

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed_origins))
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::HeaderName::from_static("x-wavecraft-token"),
        ]);

    let api_routes = Router::new()
        .route("/health", get(health_handler))
        .route("/multiwfn/self-test", post(multiwfn_self_test_handler))
        .route("/session", get(session_handler))
        .route("/config", get(get_config_handler).post(update_config_handler))
        .route("/multiwfn/autodetect", post(multiwfn_autodetect_handler))
        .route("/examples", get(examples_handler))
        .route("/menu-catalog", get(menu_catalog_handler))
        .route("/tasks", get(list_tasks_handler).delete(clear_tasks_handler))
        .route("/tasks/live", get(live_tasks_handler))
        .route("/tasks/{task_id}/cancel", post(cancel_task_handler))
        .route("/session/artifacts", get(session_artifacts_handler))
        .route("/multiwfn/interactive/start", post(interactive_start_handler))
        .route("/multiwfn/interactive/send", post(interactive_send_handler))
        .route("/multiwfn/interactive/poll", get(interactive_poll_handler))
        .route("/multiwfn/interactive/stop", post(interactive_stop_handler))
        .route("/multiwfn/interactive/export-files", post(interactive_export_files_handler))
        .route(
            "/upload",
            post(upload_handler).layer(DefaultBodyLimit::max(1024 * 1024 * 1024)),
        )
        .route("/dialog/open-file", post(dialog_open_file_handler))
        .route("/dialog/folder", post(dialog_open_folder_handler))
        .route("/inspect", post(inspect_handler))
        .route("/charges", post(charges_handler))
        .route("/charges/compare", post(charges_compare_handler))
        .route("/bonds", post(bonds_handler))
        .route("/orbital/composition", post(orbital_comp_handler))
        .route("/orbital/cube", post(orbital_cube_handler))
        .route("/realspace", post(realspace_handler))
        .route("/realspace/esp-mapped", post(esp_mapped_surface_handler))
        .route("/cube/{cube_id}/slice", get(cube_slice_handler))
        .route("/cube/{cube_id}/isosurface", get(cube_isosurface_handler))
        .route(
            "/cube/{cube_id}/isosurface/binary",
            get(cube_isosurface_binary_handler),
        )
        .route("/cube/{cube_id}/stream", get(cube_stream_handler))
        .route("/system/memory", get(system_memory_handler))
        .route("/dos", post(dos_handler))
        .route("/spectrum", post(spectrum_handler))
        .route("/weak-interaction", post(weak_interaction_handler))
        .route(
            "/weak-interaction/{task_id}/raw-scatter",
            get(weak_interaction_raw_scatter_handler),
        )
        .route("/aim", post(aim_handler))
        .route("/aromaticity", post(aromaticity_handler))
        .route("/line", post(line_handler))
        .route("/fuzzy", post(fuzzy_handler))
        .route("/cdft", post(cdft_handler))
        .route("/multipole", post(multipole_handler))
        .route("/multipole/fragments", post(fragment_multipole_handler))
        .route("/planarity", post(planarity_handler))
        .route("/pbc/supercell", post(pbc_supercell_handler))
        .route("/pbc/parse-electronic", post(pbc_parse_electronic_handler))
        .route("/esp-surface", post(esp_surface_handler))
        .route("/esp-suite/load-folder", post(esp_suite_load_folder_handler))
        .route("/esp-suite/run-menu12", post(esp_suite_run_menu12_handler))
        .route("/esp-suite/parse-text", post(esp_suite_parse_text_handler))
        .route("/esp-suite/rebin", post(esp_suite_rebin_handler))
        .route("/esp-suite/vmd-tcl", post(esp_suite_vmd_tcl_handler))
        .route("/workflow/osc-batch", post(batch_workflow_handler))
        .route("/batch/scan-dir", post(batch_scan_dir_handler))
        .route("/batch/jobs", get(batch_jobs_list_handler).post(batch_job_create_handler))
        .route("/batch/jobs/{job_id}", get(batch_job_status_handler))
        .route("/batch/jobs/{job_id}/cancel", post(batch_job_cancel_handler))
        .route("/batch/jobs/{job_id}/rollback", post(batch_job_rollback_handler))
        .route("/export", post(export_handler))
        .route("/export-save", post(export_save_handler))
        .route("/archive/history", get(archive_history_handler))
        .route("/archive/scan-existing", post(archive_scan_existing_handler))
        .route("/archive/rollback/{snapshot_id}", post(archive_rollback_handler))
        .route("/sobko/search", post(sobko_search_handler))
        .route("/manual/info", get(manual_info_handler))
        .route("/agent/chat", post(agent_chat_handler))
        .route("/agent/models", post(agent_models_handler))
        .route("/agent/bridges", get(agent_bridges_handler))
        .route("/agent/bridges/test", post(agent_bridge_test_handler))
        .route("/remote/test", post(remote_test_handler))
        .route("/remote/files", post(remote_files_handler))
        .route("/remote/fetch", post(remote_fetch_handler))
        .route("/remote/read-file", post(remote_read_file_handler))
        .route("/remote/write-file", post(remote_write_file_handler))
        .route("/remote/upload-file", post(remote_upload_file_handler))
        .route("/remote/exec-cmd", post(remote_exec_cmd_handler))
        .route("/remote/exec-multiwfn", post(remote_exec_multiwfn_handler))
        .route("/remote/hpc-profiles", get(remote_hpc_profiles_handler))
        .route("/remote/hpc-probe", post(remote_hpc_probe_handler))
        .route("/remote/hpc-gen-job", post(remote_hpc_gen_job_handler))
        .route("/remote/config", get(remote_config_get_handler).post(remote_config_save_handler))
        .route("/menu/custom-templates", get(custom_templates_get_handler).post(custom_templates_save_handler))
        .route("/execute-raw", post(execute_raw_handler))
        .route("/download", get(download_handler))
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            api_security_middleware,
        ));

    let mut app = Router::new()
        .route("/favicon.ico", get(favicon_handler))
        .nest("/api", api_routes)
        .with_state(state);

    if let Some(dist_dir) = find_frontend_dist() {
        info!("托管静态前端目录: {:?}", dist_dir);
        let index_file = dist_dir.join("index.html");
        let serve = ServeDir::new(dist_dir).not_found_service(ServeFile::new(index_file));
        app = app.fallback_service(serve);
    } else {
        warn!("未检测到 frontend/dist，仅启动 API 模式 (请先执行前端构建或使用 Vite 开发服务器)");
    }

    let app = app.layer(middleware::from_fn(no_cache_html_middleware)).layer(cors);
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let url = format!("http://127.0.0.1:{port}");
    info!("WaveCraft 服务监听于 {url}");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("绑定本地端口失败");

    if !no_open {
        let launch_url = url.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            launch_desktop_browser(&launch_url);
        });
    }

    axum::serve(listener, app)
        .await
        .expect("WaveCraft HTTP 服务运行失败");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::agent::{resolve_llm_defaults, resolve_windows_npm_cmd_shim};
    use crate::routes::archive::{
        execute_archive_rollback, save_archive_history, scan_existing_analysis_files,
        write_export_file_with_backup, ArchiveExportRecord,
    };
    use crate::routes::remote::{
        custom_templates_path, remote_config_path, strip_remote_server_secrets,
    };
    use crate::security::{
        build_safe_llm_client, is_disallowed_llm_ip, sanitize_report_filename,
        validate_export_target_dir,
    };
    use crate::state::resolve_timeout_value;

    #[test]
    fn test_local_host_and_origin_guards() {
        assert!(is_allowed_local_host("127.0.0.1:18420", 18420));
        assert!(is_allowed_local_host("localhost:18420", 18420));
        assert!(is_allowed_local_host("[::1]:18420", 18420));
        #[cfg(debug_assertions)]
        assert!(is_allowed_local_host("127.0.0.1:5173", 18420));
        #[cfg(not(debug_assertions))]
        assert!(!is_allowed_local_host("127.0.0.1:5173", 18420));
        assert!(is_allowed_local_host("127.0.0.1", 80));
        assert!(!is_allowed_local_host("127.0.0.1:9999", 18420));
        assert!(!is_allowed_local_host("127.0.0.1", 18420));
        assert!(!is_allowed_local_host("evil-rebind.example.com:18420", 18420));
        assert!(!is_allowed_local_host(
            &format!("{}:18420", IpAddr::from([192, 168, 1, 50])),
            18420
        ));

        assert!(is_allowed_local_origin("http://127.0.0.1:18420", 18420));
        #[cfg(debug_assertions)]
        assert!(is_allowed_local_origin("http://localhost:5173", 18420));
        #[cfg(not(debug_assertions))]
        assert!(!is_allowed_local_origin("http://localhost:5173", 18420));
        assert!(!is_allowed_local_origin("null", 18420));
        assert!(!is_allowed_local_origin("file://", 18420));
        assert!(!is_allowed_local_origin("https://evil.example", 18420));
    }

    #[test]
    fn test_resolve_timeout_value_supports_unlimited() {
        assert_eq!(resolve_timeout_value(None, 0), 0);
        assert_eq!(resolve_timeout_value(None, 3600), 3600);
        assert_eq!(resolve_timeout_value(Some(0), 3600), 0);
        assert_eq!(resolve_timeout_value(Some(120), 3600), 120);
    }

    #[test]
    fn test_multiwfn_executable_allowlist_blocks_arbitrary_shells() {
        let tmp = env::temp_dir().join(format!("wavecraft_exec_guard_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&tmp).unwrap();
        let fake_shell = tmp.join("powershell.exe");
        let valid_mwfn = tmp.join("Multiwfn_noGUI.exe");
        fs::write(&fake_shell, b"fake").unwrap();
        fs::write(&valid_mwfn, b"mwfn").unwrap();

        assert!(validate_multiwfn_executable(fake_shell.to_str().unwrap()).is_err());
        assert!(validate_multiwfn_executable(valid_mwfn.to_str().unwrap()).is_ok());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_download_sandbox_and_export_path_traversal_guards() {
        let tmp = env::temp_dir().join(format!("wavecraft_dl_guard_{}", Uuid::new_v4().simple()));
        let work_root = tmp.join("workspace_runs");
        let outside = tmp.join("secret_outside.txt");
        fs::create_dir_all(&work_root).unwrap();
        let inside = work_root.join("wavecraft_export.xyz");
        fs::write(&inside, b"1\nH\nH 0 0 0\n").unwrap();
        fs::write(&outside, b"TOP_SECRET").unwrap();

        assert!(verify_download_within_workdir(
            work_root.to_str().unwrap(),
            inside.to_str().unwrap()
        )
        .is_ok());
        assert_eq!(
            verify_download_within_workdir(
                work_root.to_str().unwrap(),
                outside.to_str().unwrap()
            )
            .unwrap_err(),
            StatusCode::FORBIDDEN
        );

        assert!(sanitize_report_filename("benzene_report.md").is_ok());
        assert!(sanitize_report_filename("../escape.md").is_err());
        assert!(sanitize_report_filename("sub/escape.html").is_err());
        assert!(sanitize_report_filename("payload.bat").is_err());

        assert!(validate_export_target_dir(Path::new("./wavecraft_exports")).is_ok());
        assert!(validate_export_target_dir(Path::new("../outside")).is_err());
        assert!(validate_export_target_dir(Path::new("/home/user/.ssh")).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_llm_ssrf_and_server_key_isolation() {
        // 1. Metadata & LAN IPs blocked; loopback allowed for local LLM proxy
        assert!(is_disallowed_llm_ip(IpAddr::from([169, 254, 169, 254])));
        assert!(is_disallowed_llm_ip(IpAddr::from([10, 0, 0, 5])));
        assert!(is_disallowed_llm_ip(IpAddr::from([192, 168, 1, 1])));
        assert!(is_disallowed_llm_ip(IpAddr::from([0, 0, 0, 0])));
        assert!(!is_disallowed_llm_ip(IpAddr::from([127, 0, 0, 1])));

        assert!(build_safe_llm_client("http://169.254.169.254/latest/meta-data/", 5)
            .await
            .is_err());
        assert!(build_safe_llm_client("file:///etc/passwd", 5).await.is_err());
        assert!(build_safe_llm_client("http://invalid.nonexistent.internal/v1/models", 5)
            .await
            .is_err());
        assert!(build_safe_llm_client("http://127.0.0.1:11434/v1/models", 5)
            .await
            .is_ok());

        // 2. Unconfigured default URL must be empty (zero hardcoded developer proxy)
        env::remove_var("WAVECRAFT_LLM_CONFIG");
        env::remove_var("WAVECRAFT_LLM_BASE_URL");
        env::remove_var("OPENAI_BASE_URL");
        let (empty_url, _, _) = resolve_llm_defaults(None, None, None);
        assert_eq!(empty_url, "");

        // 3. Custom api_url must NEVER receive fallback server env API key
        let cfg_file = env::temp_dir().join(format!("wc_llm_cfg_{}.json", Uuid::new_v4().simple()));
        fs::write(
            &cfg_file,
            r#"{"base_url":"http://127.0.0.1:11434/v1","api_key":"server-secret-token"}"#,
        )
        .unwrap();
        env::set_var("WAVECRAFT_LLM_CONFIG", &cfg_file);

        let (_, same_key, _) = resolve_llm_defaults(None, None, None);
        assert_eq!(same_key, "server-secret-token");

        let (_, custom_url_key, _) =
            resolve_llm_defaults(Some("https://attacker.example/v1"), None, None);
        assert_eq!(custom_url_key, "");

        env::remove_var("WAVECRAFT_LLM_CONFIG");
        let _ = fs::remove_file(&cfg_file);
    }

    #[test]
    fn test_remote_config_strips_passwords_and_keys() {
        let raw = serde_json::json!({
            "servers": [
                {
                    "id": "s1",
                    "host": "cluster.example.edu",
                    "password": "super_secret_password",
                    "key_data": "mock_private_key_blob"
                }
            ]
        });
        let clean = strip_remote_server_secrets(raw);
        let s0 = &clean["servers"][0];
        assert!(s0.get("password").is_none());
        assert!(s0.get("key_data").is_none());
        assert_eq!(s0["host"], "cluster.example.edu");
    }

    #[test]
    fn test_strip_matching_outer_quotes_preserves_5prime_filenames() {
        assert_eq!(strip_matching_outer_quotes("5'-GMP.fchk"), "5'-GMP.fchk");
        assert_eq!(strip_matching_outer_quotes("\"5'-GMP.fchk\""), "5'-GMP.fchk");
    }

    #[test]
    fn test_resolve_windows_npm_cmd_shim_and_traversal_guard() {
        let dir = env::temp_dir().join(format!("wc_shim_{}", Uuid::new_v4().simple()));
        let js_dir = dir.join("node_modules").join("demo");
        fs::create_dir_all(&js_dir).unwrap();
        let entry = js_dir.join("cli.js");
        fs::write(&entry, "console.log('ok');").unwrap();
        let fake_node = dir.join("node.exe");
        fs::write(&fake_node, b"MZ").unwrap();

        let good_cmd = dir.join("demo.cmd");
        fs::write(
            &good_cmd,
            "@ECHO off\r\n\"%_prog%\"  \"%dp0%\\node_modules\\demo\\cli.js\" %*\r\n",
        )
        .unwrap();
        let resolved = resolve_windows_npm_cmd_shim(&good_cmd);
        assert!(resolved.is_some());
        let (node_p, js_p) = resolved.unwrap();
        assert_eq!(node_p, fake_node);
        assert_eq!(js_p, entry);

        // Traversal attempt in .cmd must be rejected
        let bad_cmd = dir.join("evil.cmd");
        fs::write(&bad_cmd, "\"%_prog%\" \"%dp0%\\..\\evil.js\" %*\r\n").unwrap();
        assert!(resolve_windows_npm_cmd_shim(&bad_cmd).is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_archive_export_backup_and_rollback() {
        let tmp = env::temp_dir().join(format!("wc_arch_rb_{}", Uuid::new_v4().simple()));
        let work_root = tmp.join("work_root");
        let target_dir = tmp.join("exports");
        fs::create_dir_all(&work_root).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let existing_file = target_dir.join("mol_analysis_report.md");
        let new_file = target_dir.join("mol_mpp_planarity.csv");
        fs::write(&existing_file, "ORIGINAL_REPORT_V1").unwrap();

        let snapshot_id = "exp_test_001".to_string();
        let backup_dir = work_root.join("archive_backups").join(&snapshot_id);
        let mut backups = Vec::new();
        let mut written = Vec::new();

        write_export_file_with_backup(
            &existing_file,
            "OVERWRITTEN_REPORT_V2",
            &backup_dir,
            &mut backups,
            &mut written,
        );
        write_export_file_with_backup(
            &new_file,
            "atom,dev\n1,0.01\n",
            &backup_dir,
            &mut backups,
            &mut written,
        );
        assert_eq!(fs::read_to_string(&existing_file).unwrap(), "OVERWRITTEN_REPORT_V2");
        assert!(new_file.is_file());

        let record = ArchiveExportRecord {
            snapshot_id: snapshot_id.clone(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            molecule_name: "mol.fchk".to_string(),
            target_dir: target_dir.to_string_lossy().to_string(),
            files_written: written,
            overwritten_backups: backups,
            rolled_back: false,
            rolled_back_at: None,
        };
        save_archive_history(work_root.to_str().unwrap(), &[record]).unwrap();

        let (restored, removed, _) =
            execute_archive_rollback(work_root.to_str().unwrap(), &snapshot_id).unwrap();
        assert_eq!(restored, 1);
        assert_eq!(removed, 1);
        assert_eq!(fs::read_to_string(&existing_file).unwrap(), "ORIGINAL_REPORT_V1");
        assert!(!new_file.exists());

        // Second rollback must fail closed
        assert!(execute_archive_rollback(work_root.to_str().unwrap(), &snapshot_id).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_remote_and_custom_template_paths_follow_data_root_dir() {
        let root = WaveCraftConfig::data_root_dir().join("config");
        assert_eq!(remote_config_path(), root.join("remote_servers.json"));
        assert_eq!(custom_templates_path(), root.join("custom_templates.json"));
    }

    #[test]
    fn test_require_wavefunction_file_fail_closed() {
        let tmp = std::env::temp_dir().join(format!("wc_wfn_guard_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        for name in ["freq.log", "opt.out", "geom.xyz", "mol.pdb"] {
            let p = tmp.join(name);
            fs::write(&p, "dummy").unwrap();
            let err = require_wavefunction_file(p.to_str().unwrap(), "ESP 映射表面分析");
            assert!(err.is_err(), "{name} must be rejected");
            let (status, _) = err.unwrap_err();
            assert_eq!(status, StatusCode::BAD_REQUEST, "{name} must return 400");
        }
        for name in ["mol.fchk", "mol.fch", "mol.wfn", "mol.wfx", "mol.molden.input"] {
            let p = tmp.join(name);
            fs::write(&p, "dummy").unwrap();
            assert!(
                require_wavefunction_file(p.to_str().unwrap(), "ESP 映射表面分析").is_ok(),
                "{name} must be accepted"
            );
        }
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_parse_atom_indices_and_fragment_dipole_parser() {
        assert_eq!(parse_atom_indices_expr("1-3, 5, 7-8", 10).unwrap(), vec![1, 2, 3, 5, 7, 8]);
        assert!(parse_atom_indices_expr("0-2", 10).is_err());
        assert!(parse_atom_indices_expr("1-15", 10).is_err());
        assert!(parse_atom_indices_expr("5-2", 10).is_err());
        assert!(parse_atom_indices_expr("", 10).is_err());

        let sample_frag = r#"
              *****  Molecular dipole and multipole moments  *****
 Total number of electrons:     50.033972   Net charge:   -0.033972
 Molecular dipole moment (a.u.):       0.076119     -2.155341      0.356749
 Molecular dipole moment (Debye):      0.193474     -5.478329      0.906766
 Magnitude of molecular dipole moment (a.u.&Debye):      2.185991      5.556235
 Molecular electronic spatial extent <r^2>:     1826.310529
"#;
        let parsed = parse_fuzzy_fragment_multipole(sample_frag);
        assert!((parsed.net_charge.unwrap() + 0.033972).abs() < 1e-6);
        assert!((parsed.dipole_debye.unwrap() - 5.556235).abs() < 1e-5);
        assert!((parsed.dipole_xyz_debye.unwrap()[1] + 5.478329).abs() < 1e-5);
        assert!((parsed.spatial_extent_r2.unwrap() - 1826.310529).abs() < 1e-4);

        let sample_plane = " Plane equation: A=   0.00019  B=   0.00184  C=   1.00000  D=   0.00136\n Molecular planarity parameter (MPP) is    0.217020 Angstrom\n";
        let pl = parse_mpp_planarity(sample_plane);
        let eq = pl.plane_equation.expect("plane equation must be parsed");
        assert!((eq[2] - 1.0).abs() < 1e-5);
        assert!((eq[3] - 0.00136).abs() < 1e-6);
    }

    #[test]
    fn test_scan_existing_analysis_files_reuses_json() {
        let tmp = std::env::temp_dir().join(format!("wc_scan_reuse_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        fs::write(
            tmp.join("mol_mpp_planarity.json"),
            r#"{"heavy_only":true,"planarity":{"mpp_angstrom":0.217,"sdp_angstrom":0.79,"atom_deviations":[]}}"#,
        )
        .unwrap();
        fs::write(tmp.join("mol_report.md"), "# Report").unwrap();
        fs::write(tmp.join("unrelated.txt"), "skip me").unwrap();

        let found = scan_existing_analysis_files(&tmp);
        assert_eq!(found.len(), 2);
        let plan_item = found
            .iter()
            .find(|v| v["kind"] == "planarity_json")
            .expect("should find planarity json");
        assert_eq!(
            plan_item["reusable_json"]["planarity"]["mpp_angstrom"].as_f64(),
            Some(0.217)
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_content_disposition_rfc5987_chinese_and_injection() {
        assert_eq!(
            build_content_disposition("report.xyz"),
            "attachment; filename=\"report.xyz\""
        );
        assert_eq!(
            build_content_disposition("bad\"\r\nname.txt"),
            "attachment; filename=\"bad___name.txt\""
        );
        let cn = build_content_disposition("苯_报告.txt");
        assert!(cn.contains("filename*=UTF-8''"), "missing RFC 5987 UTF-8 param: {cn}");
        assert!(cn.contains("%E8%8B%AF"), "expected UTF-8 percent-encoding for 苯: {cn}");
        assert!(cn.is_ascii(), "header value must remain pure ASCII: {cn}");
    }
}
