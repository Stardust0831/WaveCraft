use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path as AxumPath, Query, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::net::{IpAddr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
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
    build_dos_curve, build_spectrum_curve, decode_text_bytes, enrich_homo_lumo,
    parse_aromaticity, parse_bond_orders,
    parse_cdft_fukui, parse_charges, parse_chg_file, parse_critical_points, parse_esp_surface,
    parse_fuzzy_fragment_multipole, parse_fuzzy_lidi, parse_line_txt, parse_mpp_planarity,
    parse_multipole, parse_nci_points, parse_nci_points_packed, parse_nci_points_raw_xy,
    parse_orbital_composition, parse_orbitals, parse_spectrum_peaks, parse_thermochemistry,
    quick_inspect_file, WavefunctionSummary,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
struct BatchRowResult {
    name: String,
    file_path: String,
    status: String,
    error: Option<String>,
    duration_ms: u64,
    atom_count: usize,
    homo_ev: Option<f64>,
    lumo_ev: Option<f64>,
    gap_ev: Option<f64>,
    dipole_debye: Option<f64>,
    mpp_angstrom: Option<f64>,
    sdp_angstrom: Option<f64>,
    esp: Option<serde_json::Value>,
    custom_stdout_tail: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct BatchJobSnapshot {
    timestamp: String,
    label: String,
    status: String,
    done: usize,
    succeeded: usize,
    failed: usize,
    rows: Vec<BatchRowResult>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct BatchJobState {
    job_id: String,
    status: String,
    created_at: String,
    completed_at: Option<String>,
    total: usize,
    done: usize,
    succeeded: usize,
    failed: usize,
    concurrency: usize,
    #[serde(default)]
    include_dipole: bool,
    #[serde(default)]
    include_mpp: bool,
    #[serde(default)]
    include_esp: bool,
    #[serde(default)]
    custom_commands: Option<Vec<String>>,
    rows: Vec<BatchRowResult>,
    #[serde(default)]
    snapshots: Vec<BatchJobSnapshot>,
    #[serde(skip, default = "default_cancel_flag")]
    cancel_flag: Arc<AtomicBool>,
}

fn default_cancel_flag() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

fn batch_jobs_state_path(work_dir_root: &str) -> PathBuf {
    PathBuf::from(work_dir_root).join("batch_jobs_state.json")
}

fn load_batch_jobs_from_disk(work_dir_root: &str) -> std::collections::HashMap<String, BatchJobState> {
    let p = batch_jobs_state_path(work_dir_root);
    let Ok(text) = fs::read_to_string(p) else {
        return std::collections::HashMap::new();
    };
    let mut map: std::collections::HashMap<String, BatchJobState> =
        serde_json::from_str(&text).unwrap_or_default();
    for job in map.values_mut() {
        if job.status == "running" {
            job.status = "interrupted".to_string();
            for r in &mut job.rows {
                if r.status == "running" {
                    r.status = "pending".to_string();
                }
            }
        }
    }
    map
}

async fn persist_batch_jobs_to_disk(state: &AppState) {
    let work_dir_root = state.engine.get_config().await.work_dir_root;
    let jobs_snap = state.batch_jobs.read().await.clone();
    let p = batch_jobs_state_path(&work_dir_root);
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&jobs_snap) {
        let _ = fs::write(p, json);
    }
}

#[derive(Clone)]
struct AppState {
    engine: Arc<MultiwfnEngine>,
    session_token: Arc<String>,
    port: u16,
    batch_jobs: Arc<tokio::sync::RwLock<std::collections::HashMap<String, BatchJobState>>>,
}

static DIALOG_OPEN_LOCK: AtomicBool = AtomicBool::new(false);

fn strip_matching_outer_quotes(s: &str) -> &str {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].trim()
    } else {
        t
    }
}

fn validate_multiwfn_executable(path_str: &str) -> Result<(), String> {
    let clean = strip_matching_outer_quotes(path_str);
    let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
    let path = Path::new(clean);
    if !path.exists() || !path.is_file() {
        return Err("指定的 Multiwfn 可执行文件不存在或不是普通文件".to_string());
    }
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed = matches!(
        fname.as_str(),
        "multiwfn"
            | "multiwfn.exe"
            | "multiwfn_nogui"
            | "multiwfn_nogui.exe"
    );
    if !allowed {
        return Err(
            "安全拦截: multiwfn_path 仅允许指向 Multiwfn / Multiwfn_noGUI 可执行文件".to_string(),
        );
    }
    Ok(())
}

fn is_allowed_local_host(host_hdr: &str, port: u16) -> bool {
    let h = host_hdr.trim().to_ascii_lowercase();
    let (host_only, port_opt) = if let Some(rest) = h.strip_prefix('[') {
        let Some((ipv6, tail)) = rest.split_once(']') else {
            return false;
        };
        let p = match tail.strip_prefix(':') {
            Some(ps) => match ps.parse::<u16>() {
                Ok(v) => Some(v),
                Err(_) => return false,
            },
            None if tail.is_empty() => None,
            None => return false,
        };
        (ipv6, p)
    } else if let Some((host, ps)) = h.rsplit_once(':') {
        match ps.parse::<u16>() {
            Ok(v) => (host, Some(v)),
            Err(_) => return false,
        }
    } else {
        (h.as_str(), None)
    };
    if !matches!(host_only, "127.0.0.1" | "localhost" | "::1") {
        return false;
    }
    match port_opt {
        Some(p) => {
            #[cfg(debug_assertions)]
            {
                p == port || p == 5173
            }
            #[cfg(not(debug_assertions))]
            {
                p == port
            }
        }
        None => port == 80,
    }
}

fn is_allowed_local_origin(origin_hdr: &str, port: u16) -> bool {
    let o = origin_hdr.trim().to_ascii_lowercase();
    if o == format!("http://127.0.0.1:{port}") || o == format!("http://localhost:{port}") {
        return true;
    }
    #[cfg(debug_assertions)]
    {
        if o == "http://127.0.0.1:5173" || o == "http://localhost:5173" {
            return true;
        }
    }
    false
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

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

#[derive(Serialize)]
struct ApiError {
    error: String,
}

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (status, Json(ApiError { error: msg.into() }))
}

/// Resolve an optional per-request Multiwfn timeout. `0` means unlimited (run until completion
/// or manual cancellation); `None` falls back to the global `WaveCraftConfig` default.
fn resolve_timeout_value(requested: Option<u64>, config_default: u64) -> u64 {
    requested.unwrap_or(config_default)
}

async fn resolve_multiwfn_timeout(state: &AppState, requested: Option<u64>) -> u64 {
    let config_default = state.engine.get_config().await.multiwfn_timeout_secs;
    resolve_timeout_value(requested, config_default)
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
struct BatchWorkflowReq {
    file_paths: Vec<String>,
    include_mpp: Option<bool>,
    include_esp: Option<bool>,
    esp_grid_spacing: Option<f64>,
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

#[cfg(windows)]
#[allow(unsafe_code)]
fn open_native_file_dialog_win32() -> Option<String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct OpenFileNameW {
        lStructSize: u32,
        hwndOwner: isize,
        hInstance: isize,
        lpstrFilter: *const u16,
        lpstrCustomFilter: *mut u16,
        nMaxCustFilter: u32,
        nFilterIndex: u32,
        lpstrFile: *mut u16,
        nMaxFile: u32,
        lpstrFileTitle: *mut u16,
        nMaxFileTitle: u32,
        lpstrInitialDir: *const u16,
        lpstrTitle: *const u16,
        Flags: u32,
        nFileOffset: u16,
        nFileExtension: u16,
        lpstrDefExt: *const u16,
        lCustData: isize,
        lpfnHook: isize,
        lpTemplateName: *const u16,
        pvReserved: *mut core::ffi::c_void,
        dwReserved: u32,
        FlagsEx: u32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
    }
    #[link(name = "comdlg32")]
    unsafe extern "system" {
        fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
    }

    let mut file_buf = vec![0u16; 32768];
    let filter_str = "Quantum Chemistry Files (*.fchk;*.fch;*.wfn;*.wfx;*.mwfn;*.molden;*.gbw;*.json;*.chk;*.pdb;*.xyz;*.cub;*.cube;*.out;*.log;*.gjf;*.com)\0*.fchk;*.fch;*.wfn;*.wfx;*.mwfn;*.molden;*.gbw;*.json;*.chk;*.pdb;*.xyz;*.cub;*.cube;*.out;*.log;*.gjf;*.com\0All Files (*.*)\0*.*\0\0";
    let filter_w: Vec<u16> = filter_str.encode_utf16().collect();
    let title_w: Vec<u16> = "WaveCraft - 选择量子化学计算与波函数文件 (零拷贝直读)\0"
        .encode_utf16()
        .collect();
    // Attach dialog directly to the foreground browser window so it NEVER opens behind or hides.
    let hwnd = unsafe { GetForegroundWindow() };

    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_EXPLORER: u32 = 0x0008_0000;

    let mut ofn = OpenFileNameW {
        lStructSize: std::mem::size_of::<OpenFileNameW>() as u32,
        hwndOwner: hwnd,
        hInstance: 0,
        lpstrFilter: filter_w.as_ptr(),
        lpstrCustomFilter: std::ptr::null_mut(),
        nMaxCustFilter: 0,
        nFilterIndex: 1,
        lpstrFile: file_buf.as_mut_ptr(),
        nMaxFile: file_buf.len() as u32,
        lpstrFileTitle: std::ptr::null_mut(),
        nMaxFileTitle: 0,
        lpstrInitialDir: std::ptr::null(),
        lpstrTitle: title_w.as_ptr(),
        Flags: OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER,
        nFileOffset: 0,
        nFileExtension: 0,
        lpstrDefExt: std::ptr::null(),
        lCustData: 0,
        lpfnHook: 0,
        lpTemplateName: std::ptr::null(),
        pvReserved: std::ptr::null_mut(),
        dwReserved: 0,
        FlagsEx: 0,
    };

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok != 0 {
        let len = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        let path = OsString::from_wide(&file_buf[..len])
            .to_string_lossy()
            .into_owned();
        if !path.is_empty() {
            return Some(path);
        }
    }
    None
}

async fn dialog_open_file_handler() -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if DIALOG_OPEN_LOCK
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "已有文件选择窗口打开中，请先完成选择或关闭窗口",
        ));
    }
    struct DialogLockGuard;
    impl Drop for DialogLockGuard {
        fn drop(&mut self) {
            DIALOG_OPEN_LOCK.store(false, Ordering::SeqCst);
        }
    }

    tokio::task::spawn_blocking(move || {
        let _guard = DialogLockGuard;
        #[cfg(windows)]
        {
            if let Some(selected) = open_native_file_dialog_win32() {
                let clean = strip_matching_outer_quotes(&selected);
                let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
                if !clean.is_empty() && Path::new(clean).exists() {
                    return Ok(Json(serde_json::json!({
                        "file_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "file_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(target_os = "macos")]
        {
            let script = r#"POSIX path of (choose file with prompt "WaveCraft - Select quantum chemistry wavefunction file")"#;
            if let Ok(out) = std::process::Command::new("osascript")
                .args(["-e", script])
                .output()
            {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).exists() {
                    return Ok(Json(serde_json::json!({
                        "file_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "file_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let output = std::process::Command::new("zenity")
                .args([
                    "--file-selection",
                    "--title=WaveCraft - Select wavefunction file",
                ])
                .output()
                .or_else(|_| {
                    std::process::Command::new("kdialog")
                        .args(["--getopenfilename", "."])
                        .output()
                });
            if let Ok(out) = output {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).exists() {
                    return Ok(Json(serde_json::json!({
                        "file_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "file_path": null,
                "cancelled": true,
            })))
        }
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("调用文件对话框失败: {e}")))?
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn open_native_folder_dialog_win32() -> Option<String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct BrowseInfoW {
        hwndOwner: isize,
        pidlRoot: *const core::ffi::c_void,
        pszDisplayName: *mut u16,
        lpszTitle: *const u16,
        ulFlags: u32,
        lpfn: *const core::ffi::c_void,
        lParam: isize,
        iImage: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
    }
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(pv_reserved: *mut core::ffi::c_void, dw_co_init: u32) -> i32;
        fn CoTaskMemFree(pv: *mut core::ffi::c_void);
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHBrowseForFolderW(lpbi: *mut BrowseInfoW) -> *mut core::ffi::c_void;
        fn SHGetPathFromIDListW(pidl: *const core::ffi::c_void, psz_path: *mut u16) -> i32;
    }

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const BIF_RETURNONLYFSDIRS: u32 = 0x0001;
    const BIF_EDITBOX: u32 = 0x0010;
    const BIF_NEWDIALOGSTYLE: u32 = 0x0040;

    unsafe {
        let _ = CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED);
    }

    let mut display_buf = vec![0u16; 512];
    let title_w: Vec<u16> = "WaveCraft - 选择目标文件夹\0".encode_utf16().collect();
    let hwnd = unsafe { GetForegroundWindow() };

    let mut bi = BrowseInfoW {
        hwndOwner: hwnd,
        pidlRoot: std::ptr::null(),
        pszDisplayName: display_buf.as_mut_ptr(),
        lpszTitle: title_w.as_ptr(),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_EDITBOX | BIF_NEWDIALOGSTYLE,
        lpfn: std::ptr::null(),
        lParam: 0,
        iImage: 0,
    };

    let pidl = unsafe { SHBrowseForFolderW(&mut bi) };
    if pidl.is_null() {
        return None;
    }

    let mut path_buf = vec![0u16; 1024];
    let ok = unsafe { SHGetPathFromIDListW(pidl, path_buf.as_mut_ptr()) };
    unsafe { CoTaskMemFree(pidl) };
    if ok != 0 {
        let len = path_buf.iter().position(|&c| c == 0).unwrap_or(path_buf.len());
        let path = OsString::from_wide(&path_buf[..len])
            .to_string_lossy()
            .into_owned();
        if !path.is_empty() {
            return Some(path);
        }
    }
    None
}

async fn dialog_open_folder_handler() -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if DIALOG_OPEN_LOCK
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "已有系统选择窗口打开中，请先完成选择或关闭窗口",
        ));
    }
    struct DialogLockGuard;
    impl Drop for DialogLockGuard {
        fn drop(&mut self) {
            DIALOG_OPEN_LOCK.store(false, Ordering::SeqCst);
        }
    }

    tokio::task::spawn_blocking(move || {
        let _guard = DialogLockGuard;
        #[cfg(windows)]
        {
            if let Some(selected) = open_native_folder_dialog_win32() {
                let clean = strip_matching_outer_quotes(&selected);
                let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
                if !clean.is_empty() && Path::new(clean).is_dir() {
                    return Ok(Json(serde_json::json!({
                        "dir_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "dir_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(target_os = "macos")]
        {
            let script = r#"POSIX path of (choose folder with prompt "WaveCraft - Select folder")"#;
            if let Ok(out) = std::process::Command::new("osascript")
                .args(["-e", script])
                .output()
            {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).is_dir() {
                    return Ok(Json(serde_json::json!({
                        "dir_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "dir_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let output = std::process::Command::new("zenity")
                .args([
                    "--file-selection",
                    "--directory",
                    "--title=WaveCraft - Select folder",
                ])
                .output()
                .or_else(|_| {
                    std::process::Command::new("kdialog")
                        .args(["--getexistingdirectory", "."])
                        .output()
                });
            if let Ok(out) = output {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).is_dir() {
                    return Ok(Json(serde_json::json!({
                        "dir_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "dir_path": null,
                "cancelled": true,
            })))
        }
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("调用文件夹对话框失败: {e}")))?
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
    Ok(Json(cube.extract_mapped_isosurface_with_palette(
        iso,
        color_cube.as_deref(),
        &mode,
        custom_range,
        custom_stops,
    )))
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

#[derive(Deserialize)]
struct BatchScanDirReq {
    dir_path: String,
    recursive: Option<bool>,
    extensions: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct BatchJobCreateReq {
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

async fn batch_scan_dir_handler(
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

async fn batch_job_create_handler(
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

async fn batch_jobs_list_handler(State(state): State<AppState>) -> impl IntoResponse {
    let mut list: Vec<BatchJobState> = state.batch_jobs.read().await.values().cloned().collect();
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Json(serde_json::json!({
        "jobs": list,
        "count": list.len(),
    }))
}

#[derive(Deserialize)]
struct BatchRollbackReq {
    mode: Option<String>,
    snapshot_index: Option<usize>,
}

async fn batch_job_rollback_handler(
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

async fn batch_job_status_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let jobs = state.batch_jobs.read().await;
    let Some(job) = jobs.get(&job_id) else {
        return Err(err_resp(StatusCode::NOT_FOUND, "未找到对应的批量队列任务"));
    };
    Ok(Json(job.clone()))
}

async fn batch_job_cancel_handler(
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

async fn batch_workflow_handler(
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

fn verify_download_within_workdir(work_dir_root: &str, requested_path: &str) -> Result<PathBuf, StatusCode> {
    if requested_path.trim().is_empty() || requested_path.contains('\0') {
        return Err(StatusCode::BAD_REQUEST);
    }
    let root_canon = fs::canonicalize(work_dir_root).map_err(|_| StatusCode::FORBIDDEN)?;
    let target = PathBuf::from(requested_path);
    if !target.exists() || !target.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    let target_canon = fs::canonicalize(&target).map_err(|_| StatusCode::FORBIDDEN)?;
    if !target_canon.starts_with(&root_canon) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(target_canon)
}

async fn download_handler(
    State(state): State<AppState>,
    Query(q): Query<DownloadQuery>,
) -> impl IntoResponse {
    let cfg = state.engine.get_config().await;
    let safe_path = match verify_download_within_workdir(&cfg.work_dir_root, &q.path) {
        Ok(p) => p,
        Err(StatusCode::NOT_FOUND) => {
            return Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Body::from("File not found"))
                .unwrap();
        }
        Err(code) => {
            return Response::builder()
                .status(code)
                .body(Body::from("Forbidden: download restricted to WaveCraft workspace_runs"))
                .unwrap();
        }
    };

    let fname = safe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download.txt")
        .replace(['"', '\r', '\n', '\\'], "_");
    match fs::read(&safe_path) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{fname}\""),
            )
            .body(Body::from(bytes))
            .unwrap(),
        Err(e) => Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Body::from(format!("Read error: {e}")))
            .unwrap(),
    }
}

fn sanitize_report_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
    {
        return Err("安全拦截: 自定义报告文件名包含非法路径分隔符或路径穿越序列".to_string());
    }
    let ext = Path::new(trimmed)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "md" | "html" | "txt") {
        return Err("安全拦截: 自定义报告仅允许导出为 .md / .html / .txt 格式".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_export_target_dir(dir: &Path) -> Result<(), String> {
    let raw = dir.to_string_lossy();
    if raw.contains('\0') {
        return Err("目标保存路径包含非法空字节".to_string());
    }
    for comp in dir.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("安全拦截: 目标保存目录不允许包含路径穿越 (..)".to_string());
        }
        if let Component::Normal(seg) = comp {
            let s = seg.to_string_lossy().to_ascii_lowercase();
            if matches!(s.as_str(), ".git" | ".ssh" | "system32" | "etc") {
                return Err(format!("安全拦截: 禁止写入敏感系统/配置目录 ({s})"));
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ArchiveBackupEntry {
    dest_path: String,
    backup_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ArchiveExportRecord {
    snapshot_id: String,
    timestamp: String,
    molecule_name: String,
    target_dir: String,
    files_written: Vec<String>,
    overwritten_backups: Vec<ArchiveBackupEntry>,
    rolled_back: bool,
    rolled_back_at: Option<String>,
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

fn save_archive_history(work_dir_root: &str, records: &[ArchiveExportRecord]) -> Result<(), String> {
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

fn write_export_file_with_backup(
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

fn execute_archive_rollback(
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
struct ExportSaveReq {
    file_path: String,
    target_dir: Option<String>,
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

async fn export_save_handler(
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

async fn archive_history_handler(State(state): State<AppState>) -> impl IntoResponse {
    let cfg = state.engine.get_config().await;
    let history = load_archive_history(&cfg.work_dir_root);
    Json(serde_json::json!({
        "history": history,
        "count": history.len(),
    }))
}

async fn archive_rollback_handler(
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
struct ArchiveScanReq {
    dir_path: String,
}

fn scan_existing_analysis_files(dir: &Path) -> Vec<serde_json::Value> {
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

async fn archive_scan_existing_handler(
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

// --- Live Task Progress, Cancellation, Session Artifacts & Interactive Multiwfn Console ---

async fn live_tasks_handler(State(state): State<AppState>) -> impl IntoResponse {
    let active = state.engine.list_active_tasks().await;
    Json(serde_json::json!({ "active": active }))
}

async fn cancel_task_handler(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> impl IntoResponse {
    let cancelled = state.engine.cancel_active_task(&task_id).await;
    Json(serde_json::json!({ "task_id": task_id, "cancelled": cancelled }))
}

async fn session_artifacts_handler(State(state): State<AppState>) -> impl IntoResponse {
    let files = state.engine.list_all_generated_files().await;
    Json(serde_json::json!({ "files": files, "count": files.len() }))
}

#[derive(Deserialize)]
struct InteractiveStartReq {
    file_path: String,
    initial_commands: Option<Vec<String>>,
}

async fn interactive_start_handler(
    State(state): State<AppState>,
    Json(req): Json<InteractiveStartReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let init = req.initial_commands.unwrap_or_default();
    if !init.is_empty() {
        MultiwfnEngine::validate_raw_commands(&init)
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    }
    state
        .engine
        .start_interactive_session(&req.file_path, &init)
        .await
        .map(Json)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(Deserialize)]
struct InteractiveSendReq {
    session_id: String,
    input: String,
}

async fn interactive_send_handler(
    State(state): State<AppState>,
    Json(req): Json<InteractiveSendReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    state
        .engine
        .send_interactive_input(&req.session_id, &req.input)
        .await
        .map(|_| Json(serde_json::json!({ "ok": true })))
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))
}

#[derive(Deserialize)]
struct InteractivePollQuery {
    session_id: String,
    cursor: Option<usize>,
}

async fn interactive_poll_handler(
    State(state): State<AppState>,
    Query(q): Query<InteractivePollQuery>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    state
        .engine
        .poll_interactive_session(&q.session_id, q.cursor.unwrap_or(0))
        .await
        .map(Json)
        .map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

#[derive(Deserialize)]
struct InteractiveStopReq {
    session_id: String,
}

async fn interactive_stop_handler(
    State(state): State<AppState>,
    Json(req): Json<InteractiveStopReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    state
        .engine
        .stop_interactive_session(&req.session_id)
        .await
        .map(|_| Json(serde_json::json!({ "ok": true })))
        .map_err(|e| err_resp(StatusCode::NOT_FOUND, e))
}

#[derive(Deserialize)]
struct InteractiveExportFilesReq {
    session_id: String,
    target_dir: String,
    file_paths: Option<Vec<String>>,
}

async fn interactive_export_files_handler(
    State(state): State<AppState>,
    Json(req): Json<InteractiveExportFilesReq>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let target = PathBuf::from(req.target_dir.trim());
    validate_export_target_dir(&target).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    fs::create_dir_all(&target)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("创建目录失败: {e}")))?;
    let poll = state
        .engine
        .poll_interactive_session(&req.session_id, 0)
        .await
        .map_err(|e| err_resp(StatusCode::NOT_FOUND, e))?;
    let filter_set: Option<std::collections::HashSet<String>> =
        req.file_paths.filter(|v| !v.is_empty()).map(|v| v.into_iter().collect());
    let mut written = Vec::new();
    for f in poll.generated_files {
        if let Some(ref set) = filter_set {
            if !set.contains(&f.path) && !set.contains(&f.name) {
                continue;
            }
        }
        let dest = target.join(&f.name);
        if fs::copy(&f.path, &dest).is_ok() {
            written.push(dest.to_string_lossy().to_string());
        }
    }
    Ok(Json(serde_json::json!({
        "ok": true,
        "count": written.len(),
        "files_written": written,
        "target_dir": target.to_string_lossy(),
    })))
}

fn discover_sobko_chunks_path(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(cp) = custom_path.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(cp);
        if p.is_file() {
            return Some(p);
        }
    }
    for env_key in ["WAVECRAFT_SOBKO_CHUNKS", "SOBKO_CHUNKS_PATH"] {
        if let Ok(val) = env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    let mut candidates = Vec::new();
    let data_root = WaveCraftConfig::data_root_dir();
    candidates.push(data_root.join("data").join("sobko_chunks.jsonl"));
    candidates.push(data_root.join("sobko_chunks.jsonl"));
    if let Some(home) = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME")) {
        let hp = PathBuf::from(home);
        candidates.push(hp.join(".sobko").join("chunks.jsonl"));
        candidates.push(hp.join(".cache").join("sobko").join("chunks.jsonl"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

#[derive(Deserialize)]
struct SobkoSearchReq {
    query: String,
    top_k: Option<usize>,
    chunks_path: Option<String>,
}

#[derive(Serialize)]
struct SobkoSnippet {
    chunk_id: String,
    title: String,
    text: String,
    canonical_url: Option<String>,
}

struct MultiwfnManualEntry {
    section: &'static str,
    title: &'static str,
    keywords: &'static [&'static str],
    summary: &'static str,
    menu_path: &'static str,
    url: &'static str,
}

const MULTIWFN_MANUAL_ENTRIES: &[MultiwfnManualEntry] = &[
    MultiwfnManualEntry {
        section: "Manual §3.23.10 / §4.20.11",
        title: "IGMH (Independent Gradient Model based on Hirshfeld partition)",
        keywords: &["igmh", "igm", "弱相互作用", "氢键", "pi-pi", "π-π", "范德华", "sign", "lambda2", "vmd", "色阶", "dg_inter"],
        summary: "IGMH 基于 Hirshfeld 原子密度划分定义 δg_inter 与 δg_intra。物理量 sign(λ2)ρ (a.u.) 用于定性/半定量可视化：负值端（蓝色）偏吸引（氢键/卤键等），零值附近（绿色）为范德华/π-π 弱接触，正值端（红色）对应电子耗散/排斥或芳环/稠环中心拓扑特征（RCP，非必为位阻冲突）。官方 IGM_inter.vmd 默认色标为 [-0.05, +0.05] a.u.，实际可按体系调整（如 ±0.03、±0.02 a.u.）；定量强弱需结合 ΔE (BSSE)、sobEDA/SAPT 或 AIM BCP。",
        menu_path: "Main 20 -> 11 (IGMH)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.23.1 / §4.20.1",
        title: "NCI / RDG (Reduced Density Gradient) 非共价相互作用分析",
        keywords: &["nci", "rdg", "约化密度梯度", "弱相互作用", "散点图", "等值面"],
        summary: "RDG = |∇ρ| / [2(3π²)^(1/3) ρ^(4/3)]。在低电子密度与低 RDG 区域结合 sign(λ2)ρ 区分吸引与排斥作用。常用等值面 RDG = 0.5 a.u.，颜色映射 sign(λ2)ρ 范围 [-0.05, +0.05] 或 [-0.04, +0.02] a.u.。",
        menu_path: "Main 20 -> 1 (NCI/RDG)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.15 / §4.12",
        title: "定量分子表面静电势 (ESP) 分析与表面极值",
        keywords: &["esp", "静电势", "分子表面", "vdw", "mpi", "极性", "0.001", "cubegen", "esprhoiso"],
        summary: "默认在 ρ = 0.001 a.u. 电子密度等值面（范德华表面）上定量分析 ESP，输出表面积、体积、最小/最大 ESP、正负表面积、平均偏差 Π、总方差 σ²_tot、电荷平衡参数 ν 与分子极性指数 MPI。WaveCraft 对默认 ρ=0.001 映射表面启用 Multiwfn 原生 ESPrhoiso=0.001 壳层加速。",
        menu_path: "Main 12 -> 0 (定量分子表面分析) / Main 5 -> 12 (ESP 网格)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.9.18 / §4.7.7",
        title: "RESP (Restrained ElectroStatic Potential) 原子电荷拟合",
        keywords: &["resp", "电荷", "charge", "力场", "amber", "gaff", "mk", "chelpg", "adch", "hirshfeld", "cm5"],
        summary: "RESP 通过两步双曲约束拟合分子表面格点上的静电势，是 AMBER/GAFF/GAFF2 分子动力学力场标准电荷。常规有机体系推荐 B3LYP/def2-TZVP 或 HF/6-31G* 波函数；大体系调用外部 cubegen 时建议控制线程数（<=4）防止内存溢出。",
        menu_path: "Main 7 -> 18 -> 1 (标准两步 RESP)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.11 / §4.9",
        title: "键级分析 (Mayer / Wiberg / Fuzzy / Laplacian / IBSI)",
        keywords: &["键级", "bond", "mayer", "wiberg", "laplacian", "lbo", "ibsi", "fuzzy", "双键", "三键"],
        summary: "Mayer 键级在中小基组（如 def2-SVP/6-31G*）下与经典单/双/三键高度一致；含弥散函数大基组推荐改用 Fuzzy 键级 (FBO) 或 Laplacian 键级 (LBO)；IBSI (Intrinsic Bond Strength Index) 适合衡量共价键与弱相互作用相对强弱。",
        menu_path: "Main 9 -> 1 (Mayer) / 3 (Wiberg) / 7 (Fuzzy) / 8 (LBO) / 10 (IBSI)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.21 / §4.18",
        title: "电子激发分析 (空穴-电子、NTO、Δr、Λ 指数、TDM)",
        keywords: &["激发态", "td-dft", "tddft", "空穴", "电子", "hole", "electron", "nto", "sr", "d指数", "ct", "le", "uv"],
        summary: "主功能 18 结合 .fchk 与 TD-DFT 输出文件（.log/.out）定量刻画激发态特征：D 指数（质心距离）、Sr 指数（空穴-电子重叠）、H 指数与 t 指数，用于区分局域激发 (LE) 与电荷转移激发 (CT)。",
        menu_path: "Main 18 -> 1 (Hole-Electron) / 6 (NTO) / 4 (Δr) / 14 (Λ)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.14 / §4.2",
        title: "QTAIM 拓扑分析 (BCP / RCP / CCP 与电子密度拉普拉斯)",
        keywords: &["aim", "qtaim", "拓扑", "临界点", "bcp", "rcp", "ccp", "拉普拉斯", "laplacian", "elf", "lol"],
        summary: "主功能 2 搜索电子密度临界点：(3,-3) 核临界点 NCP、(3,-1) 键临界点 BCP、(3,+1) 环临界点 RCP、(3,+3) 笼临界点 CCP。BCP 处 ρ(r)、∇²ρ(r)、能量密度 H(r) 与 ELF/LOL 可用于判别共价键、闭壳层相互作用与氢键强弱。",
        menu_path: "Main 2 -> 2/3/4 (搜索临界点) -> 7 (查看性质)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.29.3 / §4.26.3",
        title: "分子平面性 (MPP / SDP) 与几何结构分析",
        keywords: &["平面性", "mpp", "sdp", "二面角", "键长", "键角", "芳香性", "homa", "av1245", "flu"],
        summary: "MPP (Molecular Planarity Parameter) 衡量整体偏离拟合平面的均方根距离，SDP (Span of Deviation from Plane) 衡量最大正负偏离跨度；有机光电共轭骨架常联合 MPP、HOMA、FLU 评估分子共面性与离域程度。",
        menu_path: "Main 26 -> 3 (MPP/SDP) / Main 25 (芳香性)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.12 / §4.10 & §4.11",
        title: "态密度 (TDOS / PDOS / OPDOS) 与光谱模拟 (IR / Raman / UV-Vis / ECD / NMR)",
        keywords: &["dos", "tdos", "pdos", "opdos", "光谱", "ir", "红外", "raman", "拉曼", "uv", "ecd", "nmr", "homo", "lumo"],
        summary: "主功能 10 绘制全电子/分波/重叠态密度（TDOS/PDOS/OPDOS）；主功能 11 支持 Gaussian/ORCA 输出文件的 IR、Raman、UV-Vis、ECD、VCD、ROA 与 NMR 展宽光谱模拟，默认 Gaussian/Lorentzian 展宽。",
        menu_path: "Main 10 (DOS) / Main 11 (光谱模拟)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
    MultiwfnManualEntry {
        section: "Manual §3.19 / §3.26 / §4.16 / §4.23",
        title: "片段相互作用分析 (CDA / ETS-NOCV / EDA-FF)",
        keywords: &["cda", "ets", "nocv", "eda", "片段", "电荷分解", "能量分解", "轨道相互作用"],
        summary: "CDA (主功能 16) 分析给体-受体片段间电子给予 (d)、反馈 (b) 与极化 (r)；ETS-NOCV (主功能 23) 将轨道相互作用能分解为自然化学价轨道对贡献；EDA-FF (主功能 21->1) 基于分子力场快速分解静电与范德华相互作用能。",
        menu_path: "Main 16 (CDA) / Main 23 (ETS-NOCV) / Main 21 (EDA)",
        url: "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf",
    },
];

fn search_builtin_manual_snippets(query: &str, top_k: usize) -> Vec<SobkoSnippet> {
    let q_lower = query.to_lowercase();
    let tokens: Vec<&str> = q_lower.split_whitespace().collect();
    let mut scored: Vec<(i32, &MultiwfnManualEntry)> = Vec::new();
    for entry in MULTIWFN_MANUAL_ENTRIES {
        let mut score = 0i32;
        let title_l = entry.title.to_lowercase();
        let sum_l = entry.summary.to_lowercase();
        for kw in entry.keywords {
            if q_lower.contains(kw) {
                score += 25;
            }
        }
        for tok in &tokens {
            if tok.len() >= 2 {
                if title_l.contains(tok) {
                    score += 20;
                }
                if sum_l.contains(tok) {
                    score += 10;
                }
            }
        }
        if score > 0 {
            scored.push((score, entry));
        }
    }
    scored.sort_by_key(|(s, _)| std::cmp::Reverse(*s));
    scored
        .into_iter()
        .take(top_k)
        .map(|(_, e)| SobkoSnippet {
            chunk_id: format!("multiwfn-manual:{}", e.section),
            title: format!("[Multiwfn 3.8 官方手册 · {}] {}", e.section, e.title),
            text: format!("{}（入口：{}）", e.summary, e.menu_path),
            canonical_url: Some(e.url.to_string()),
        })
        .collect()
}

const MULTIWFN_MANUAL_PDF_URL: &str = "http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf";
const MULTIWFN_MANUAL_PAGE_URL: &str = "http://sobereva.com/multiwfn/manual/";
const MULTIWFN_DOWNLOAD_URL: &str = "http://sobereva.com/multiwfn/download.html";
const MULTIWFN_OVERVIEW_URL: &str = "http://sobereva.com/multiwfn/overview.html";
const WAVECRAFT_ONLINE_MANUAL_URL: &str = "https://yangdw2024.github.io/WaveCraft/manual.html";

fn discover_local_manual_pdf(mwfn_path: &str) -> Option<PathBuf> {
    let dir = Path::new(mwfn_path).parent()?;
    let mut search_dirs = vec![dir.to_path_buf()];
    for sub in ["manual", "doc", "docs"] {
        let p = dir.join(sub);
        if p.is_dir() {
            search_dirs.push(p);
        }
    }
    for search_dir in search_dirs {
        let Ok(entries) = fs::read_dir(&search_dir) else {
            continue;
        };
        let mut candidates: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| {
                            let lower = n.to_ascii_lowercase();
                            lower.ends_with(".pdf")
                                && (lower.starts_with("multiwfn") || lower.contains("manual"))
                        })
            })
            .collect();
        candidates.sort();
        if let Some(p) = candidates.into_iter().next() {
            return Some(p);
        }
    }
    None
}

async fn manual_info_handler(
    State(state): State<AppState>,
) -> Json<serde_json::Value> {
    let cfg = state.engine.get_config().await;
    let local_pdf = cfg.multiwfn_path.as_deref().and_then(discover_local_manual_pdf);
    let sobko_path = discover_sobko_chunks_path(None);
    let chapters: Vec<serde_json::Value> = MULTIWFN_MANUAL_ENTRIES
        .iter()
        .map(|e| {
            serde_json::json!({
                "section": e.section,
                "title": e.title,
                "menu_path": e.menu_path,
                "summary": e.summary,
                "url": e.url,
            })
        })
        .collect();
    Json(serde_json::json!({
        "official_links": {
            "manual_pdf": MULTIWFN_MANUAL_PDF_URL,
            "manual_page": MULTIWFN_MANUAL_PAGE_URL,
            "download": MULTIWFN_DOWNLOAD_URL,
            "overview": MULTIWFN_OVERVIEW_URL,
            "homepage": "http://sobereva.com/multiwfn/",
            "forum_zh": "http://bbs.keinsci.com/wfn",
            "forum_en": "http://sobereva.com/wfnbbs",
            "sobereva_blog": "http://sobereva.com/",
        },
        "wavecraft_manual_online": WAVECRAFT_ONLINE_MANUAL_URL,
        "local_manual_detected": local_pdf.is_some(),
        "local_manual_path": local_pdf.map(|p| p.to_string_lossy().to_string()),
        "sobko_kb_detected": sobko_path.is_some(),
        "sobko_kb_path": sobko_path.map(|p| p.to_string_lossy().to_string()),
        "chapters": chapters,
    }))
}

async fn sobko_search_handler(
    Json(req): Json<SobkoSearchReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let q = req.query.trim();
    if q.is_empty() {
        return Ok(Json(serde_json::json!({ "results": [], "kb_detected": false })));
    }
    let top_k = req.top_k.unwrap_or(4).min(10);

    let chunks_path = discover_sobko_chunks_path(req.chunks_path.as_deref());
    let detected_path_str = chunks_path.as_ref().map(|p| p.to_string_lossy().to_string());
    let mut results: Vec<SobkoSnippet> = Vec::new();

    if let Some(chunks_path) = chunks_path {
        let keywords: Vec<String> = q.split_whitespace().map(|s| s.to_lowercase()).collect();
        if let Ok(file) = std::fs::File::open(&chunks_path) {
            use std::io::{BufRead, BufReader};
            let reader = BufReader::new(file);
            let mut candidates: Vec<(i32, SobkoSnippet)> = Vec::new();

            for line in reader.lines().map_while(Result::ok) {
                let lower = line.to_lowercase();
                let mut score = 0;
                for kw in &keywords {
                    if lower.contains(kw) {
                        score += 10;
                    }
                }
                if score > 0 {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                        let title = val["title"].as_str().unwrap_or("").to_string();
                        let title_lower = title.to_lowercase();
                        for kw in &keywords {
                            if title_lower.contains(kw) {
                                score += 30;
                            }
                        }
                        let text = val["text"]
                            .as_str()
                            .unwrap_or(val["snippet"].as_str().unwrap_or(""))
                            .to_string();
                        let chunk_id = val["chunk_id"].as_str().unwrap_or("").to_string();
                        let canonical_url = val["canonical_url"].as_str().map(|s| s.to_string());
                        candidates.push((
                            score,
                            SobkoSnippet {
                                chunk_id,
                                title,
                                text,
                                canonical_url,
                            },
                        ));
                        if candidates.len() > 150 {
                            break;
                        }
                    }
                }
            }
            candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
            results = candidates.into_iter().take(top_k).map(|(_, s)| s).collect();
        }
    }

    // Always blend authoritative Multiwfn 3.8 Official Manual entries alongside Sobko KB hits
    let manual_hits = search_builtin_manual_snippets(q, top_k);
    for mh in manual_hits {
        if results.len() >= top_k {
            break;
        }
        results.push(mh);
    }

    if results.is_empty() {
        results.push(SobkoSnippet {
            chunk_id: "multiwfn-manual:overview".into(),
            title: "[Multiwfn 3.8 官方手册] 综合波函数分析指南".into(),
            text: "Multiwfn 3.8 官方手册覆盖全部主功能 0~300：包括 3D 轨道可视化 (0/5)、拓扑分析 (2)、电荷与 RESP (7)、键级 (9)、DOS/光谱 (10/11)、分子表面 ESP (12)、弱相互作用 NCI/IGMH (20)、激发态空穴-电子 (18) 与芳香性/平面性 (25/26)。在线手册：http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf".into(),
            canonical_url: Some("http://sobereva.com/multiwfn/misc/Multiwfn_manual_2026.12.11.pdf".into()),
        });
        results.push(SobkoSnippet {
            chunk_id: "sobko:multiwfn:criteria".into(),
            title: "Multiwfn 弱相互作用色彩映射与 VMD 默认判据标准".into(),
            text: "官方 IGM_inter.vmd 与 IGMscatter.gnu 默认采用 BGR 色阶，sign(λ2)ρ 范围 [-0.05, +0.05] a.u.：纯蓝 (≤ -0.05) 代表强吸引作用（氢键/卤键），纯绿 (0.00) 代表范德华/π-π 堆积，纯红 (≥ +0.05) 代表空间位阻排斥。".into(),
            canonical_url: Some("http://sobereva.com/494".into()),
        });
    }

    Ok(Json(serde_json::json!({
        "query": q,
        "count": results.len(),
        "kb_detected": detected_path_str.is_some(),
        "kb_path": detected_path_str,
        "results": results
    })))
}

fn normalize_base_url(u: &str) -> String {
    u.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn resolve_llm_defaults(
    req_url: Option<&str>,
    req_key: Option<&str>,
    req_model: Option<&str>,
) -> (String, String, String) {
    let mut cfg_url = String::new();
    let mut cfg_key = String::new();
    let mut cfg_model = String::new();

    if let Ok(cfg_path) = env::var("WAVECRAFT_LLM_CONFIG") {
        if let Ok(c) = std::fs::read_to_string(&cfg_path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&c) {
                if let Some(u) = v["base_url"].as_str() {
                    cfg_url = u.trim().to_string();
                }
                if let Some(k) = v["api_key"].as_str() {
                    cfg_key = k.trim().to_string();
                }
                if let Some(m) = v["model"].as_str() {
                    cfg_model = m.trim().to_string();
                }
            }
        }
    }

    let default_url = if !cfg_url.is_empty() {
        cfg_url
    } else {
        env::var("WAVECRAFT_LLM_BASE_URL")
            .or_else(|_| env::var("OPENAI_BASE_URL"))
            .unwrap_or_default()
    };

    let caller_url = req_url.unwrap_or("").trim();
    let url = if caller_url.is_empty() {
        default_url.clone()
    } else {
        caller_url.to_string()
    };

    // Never attach server-side environment/config API keys to an untrusted custom api_url
    let allow_server_key_fallback =
        caller_url.is_empty() || normalize_base_url(caller_url) == normalize_base_url(&default_url);

    let mut key = req_key.unwrap_or("").trim().to_string();
    if key.is_empty() && allow_server_key_fallback {
        key = if !cfg_key.is_empty() {
            cfg_key
        } else {
            env::var("WAVECRAFT_LLM_API_KEY")
                .or_else(|_| env::var("OPENAI_API_KEY"))
                .unwrap_or_default()
        };
    }

    let mut model = req_model.unwrap_or("").trim().to_string();
    if model.is_empty() {
        model = if !cfg_model.is_empty() {
            cfg_model
        } else {
            env::var("WAVECRAFT_LLM_MODEL")
                .or_else(|_| env::var("OPENAI_MODEL"))
                .unwrap_or_default()
        };
    }

    (url, key, model)
}

fn is_disallowed_llm_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            // Allow 127.0.0.0/8 for local LLM proxies (e.g. Ollama / OneAPI on localhost);
            // block cloud metadata (169.254/16), RFC1918 LAN, CGNAT, unspecified, multicast, broadcast.
            if v4.is_loopback() {
                return false;
            }
            v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 0b0100_0000)
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return false;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_llm_ip(IpAddr::V4(mapped));
            }
            v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

async fn build_safe_llm_client(
    endpoint_url: &str,
    timeout_secs: u64,
) -> Result<(reqwest::Client, reqwest::Url), String> {
    let parsed = reqwest::Url::parse(endpoint_url)
        .map_err(|e| format!("无效的 LLM API URL 格式: {e}"))?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("安全拦截: LLM API URL 仅允许 http:// 或 https:// 协议".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("安全拦截: LLM API URL 禁止内嵌凭据".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "无效的 LLM API URL: 缺少主机名".to_string())?
        .to_string();
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "无效的 LLM API URL: 无法解析端口".to_string())?;

    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none());

    // Fail-closed DNS / IP check to prevent SSRF & DNS Rebinding
    let trimmed_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip_lit) = trimmed_host.parse::<IpAddr>() {
        if is_disallowed_llm_ip(ip_lit) {
            return Err(format!(
                "安全拦截 (SSRF 防护): 禁止请求内网/链路本地/元数据地址 ({ip_lit})"
            ));
        }
        if scheme == "http" && !ip_lit.is_loopback() {
            return Err("安全拦截: 非本机回环 LLM 接口必须使用 https:// 加密传输".to_string());
        }
    } else {
        let lower_host = host.to_ascii_lowercase();
        if lower_host == "metadata.google.internal" || lower_host.ends_with(".internal") {
            return Err("安全拦截 (SSRF 防护): 禁止访问云元数据内部域名".to_string());
        }
        let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| format!("安全拦截: LLM 域名 DNS 解析失败 (Fail-Closed): {e}"))?
            .collect();
        if addrs.is_empty() {
            return Err("安全拦截: LLM 域名未返回有效 IP 地址".to_string());
        }
        for sa in &addrs {
            if is_disallowed_llm_ip(sa.ip()) {
                return Err(format!(
                    "安全拦截 (SSRF 防护): 域名 {host} 解析到受限内网/元数据地址 ({})",
                    sa.ip()
                ));
            }
            if scheme == "http" && !sa.ip().is_loopback() {
                return Err("安全拦截: 远程 LLM 域名必须使用 https:// 加密传输".to_string());
            }
        }
        builder = builder.resolve(&host, addrs[0]);
    }

    let client = builder
        .build()
        .map_err(|e| format!("HTTP Client 构造失败: {e}"))?;
    Ok((client, parsed))
}

#[derive(Deserialize)]
struct AgentModelsReq {
    api_url: Option<String>,
    api_key: Option<String>,
}

async fn agent_models_handler(
    Json(req): Json<AgentModelsReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let (api_url, api_key, _) =
        resolve_llm_defaults(req.api_url.as_deref(), req.api_key.as_deref(), None);

    if api_url.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "未配置 AI 模型接口地址 (api_url)。请在设置中填写 OpenAI 兼容 API 地址（如 https://api.openai.com/v1 或本地 Ollama http://127.0.0.1:11434/v1），或设置环境变量 WAVECRAFT_LLM_BASE_URL / OPENAI_BASE_URL。",
        ));
    }

    let endpoint = if api_url.ends_with("/models") {
        api_url.to_string()
    } else {
        format!("{}/models", api_url.trim_end_matches('/'))
    };

    let (client, safe_url) = build_safe_llm_client(&endpoint, 12)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    match client
        .get(safe_url)
        .header("Authorization", format!("Bearer {api_key}"))
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status();
            if status.is_success() {
                if let Ok(json_body) = resp.json::<serde_json::Value>().await {
                    return Ok(Json(json_body));
                }
            }
            Err(err_resp(
                StatusCode::BAD_GATEWAY,
                format!("上游模型列表接口响应异常: HTTP {status}"),
            ))
        }
        Err(e) => Err(err_resp(
            StatusCode::BAD_GATEWAY,
            format!("连接上游模型服务失败: {e}"),
        )),
    }
}

fn find_linux_bridge_script() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(env_path) = env::var("WAVECRAFT_LINUX_BRIDGE") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("scripts").join("linux_bridge.py"));
            candidates.push(dir.join("linux_bridge.py"));
            if let Some(repo_root) = dir.parent().and_then(|p| p.parent()) {
                candidates.push(repo_root.join("scripts").join("linux_bridge.py"));
            }
        }
    }
    if let Ok(cwd) = env::current_dir() {
        candidates.push(cwd.join("scripts").join("linux_bridge.py"));
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| {
            "未找到 scripts/linux_bridge.py 桥接脚本；请重新安装 wavecraft-gui 或设置环境变量 WAVECRAFT_LINUX_BRIDGE".to_string()
        })
}

async fn call_linux_bridge(payload: &serde_json::Value) -> Result<serde_json::Value, String> {
    let py_script = find_linux_bridge_script()?;
    let payload_bytes = serde_json::to_vec(payload).map_err(|e| e.to_string())?;

    let py_bins: &[&str] = if cfg!(windows) {
        &["python", "py"]
    } else {
        &["python3", "python"]
    };

    let mut child_opt = None;
    let mut last_err = String::new();
    for bin in py_bins {
        let mut cmd = tokio::process::Command::new(bin);
        cmd.arg(&py_script)
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        match cmd.spawn() {
            Ok(c) => {
                child_opt = Some(c);
                break;
            }
            Err(e) => last_err = e.to_string(),
        }
    }

    let mut child = child_opt.ok_or_else(|| format!("启动 python linux_bridge.py 失败: {last_err}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(&payload_bytes)
            .await
            .map_err(|e| format!("向 linux_bridge.py 写入管道失败: {e}"))?;
        let _ = stdin.flush().await;
        drop(stdin);
    }

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("等待 linux_bridge.py 结束失败: {e}"))?;

    let stdout_str = String::from_utf8_lossy(&output.stdout);
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stdout_str) {
        if val["ok"].as_bool() == Some(false) && val["exit_code"].is_null() {
            let err = val["error"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| val["stderr"].as_str().filter(|s| !s.trim().is_empty()))
                .unwrap_or("未知远程执行错误");
            return Err(err.to_string());
        }
        Ok(val)
    } else {
        let stderr_str = String::from_utf8_lossy(&output.stderr);
        Err(format!("解析桥接器响应失败: {stdout_str} {stderr_str}"))
    }
}

async fn remote_test_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("test");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_files_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("list_files");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_fetch_handler(
    State(state): State<AppState>,
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("fetch_file");
    let cfg = state.engine.get_config().await;
    let local_dir = PathBuf::from(&cfg.work_dir_root).join("remote_fetched");
    let _ = fs::create_dir_all(&local_dir);
    req["local_dir"] = serde_json::json!(local_dir.to_string_lossy());

    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_read_file_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("read_file");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_write_file_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("write_file");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_upload_file_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("upload_file");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_exec_cmd_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("exec_cmd");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_exec_multiwfn_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("exec_multiwfn");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_hpc_profiles_handler() -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let payload = serde_json::json!({ "action": "hpc_profiles" });
    match call_linux_bridge(&payload).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_hpc_probe_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("hpc_probe");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

async fn remote_hpc_gen_job_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("hpc_gen_job");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

fn strip_remote_server_secrets(mut val: serde_json::Value) -> serde_json::Value {
    if let Some(servers) = val.get_mut("servers").and_then(|s| s.as_array_mut()) {
        for srv in servers {
            if let Some(obj) = srv.as_object_mut() {
                obj.remove("password");
                obj.remove("key_data");
            }
        }
    }
    if let Some(obj) = val.as_object_mut() {
        obj.remove("password");
        obj.remove("key_data");
    }
    val
}

fn remote_config_path() -> PathBuf {
    WaveCraftConfig::data_root_dir()
        .join("config")
        .join("remote_servers.json")
}

fn custom_templates_path() -> PathBuf {
    WaveCraftConfig::data_root_dir()
        .join("config")
        .join("custom_templates.json")
}

async fn remote_config_get_handler() -> impl IntoResponse {
    let p = remote_config_path();
    if p.exists() {
        if let Ok(content) = fs::read_to_string(&p) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                return Json(strip_remote_server_secrets(val));
            }
        }
    }
    Json(serde_json::json!({ "servers": [] }))
}

async fn remote_config_save_handler(
    Json(req): Json<serde_json::Value>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let p = remote_config_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("创建配置目录失败: {e}")))?;
    }
    let clean = strip_remote_server_secrets(req);
    let content = serde_json::to_string_pretty(&clean)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    fs::write(&p, content)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("保存配置失败: {e}")))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn custom_templates_get_handler() -> impl IntoResponse {
    let p = custom_templates_path();
    if p.exists() {
        if let Ok(content) = fs::read_to_string(&p) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                return Json(val);
            }
        }
    }
    Json(serde_json::json!({ "templates": [] }))
}

async fn custom_templates_save_handler(
    Json(req): Json<serde_json::Value>,
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    let p = custom_templates_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("创建配置目录失败: {e}")))?;
    }
    let content = serde_json::to_string_pretty(&req)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    fs::write(&p, content)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("保存自定义模板失败: {e}")))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

fn find_cli_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_os = env::var_os("PATH")?;
    for dir in env::split_paths(&path_os) {
        for name in names {
            let cand = dir.join(name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn resolve_ollama_base_url(custom_base: Option<&str>) -> String {
    let raw = custom_base
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| env::var("OLLAMA_HOST").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_string());
    let mut u = if raw.starts_with("http://") || raw.starts_with("https://") {
        raw
    } else {
        format!("http://{raw}")
    };
    u = u.trim_end_matches('/').to_string();
    if let Some(stripped) = u.strip_suffix("/v1") {
        stripped.to_string()
    } else {
        u
    }
}

async fn probe_ollama_local(custom_base: Option<&str>) -> (bool, String, Vec<String>) {
    let base_root = resolve_ollama_base_url(custom_base);
    let tags_url = format!("{base_root}/api/tags");
    let v1_url = format!("{base_root}/v1");
    let Ok((client, safe_url)) = build_safe_llm_client(&tags_url, 2).await else {
        return (false, v1_url, Vec::new());
    };
    match client.get(safe_url).send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(v) = resp.json::<serde_json::Value>().await {
                let models = v["models"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m["name"].as_str().map(|s| s.to_string()))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                return (true, v1_url, models);
            }
            (true, v1_url, Vec::new())
        }
        _ => (false, v1_url, Vec::new()),
    }
}

fn detect_codex_configured_model() -> Option<String> {
    let home = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"))?;
    let p = PathBuf::from(home).join(".codex").join("config.toml");
    let text = fs::read_to_string(p).ok()?;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("model") {
            let rest = rest.trim();
            if let Some(val) = rest.strip_prefix('=') {
                let clean = val.trim().trim_matches('"').trim_matches('\'').to_string();
                if !clean.is_empty() {
                    return Some(clean);
                }
            }
        }
    }
    None
}

async fn agent_bridges_handler() -> Json<serde_json::Value> {
    let gemini_bin = if cfg!(windows) {
        find_cli_in_path(&["gemini.cmd", "gemini.exe", "gemini"])
    } else {
        find_cli_in_path(&["gemini"])
    };
    let codex_bin = if cfg!(windows) {
        find_cli_in_path(&["codex.cmd", "codex.exe", "codex"])
    } else {
        find_cli_in_path(&["codex"])
    };
    let claude_bin = if cfg!(windows) {
        find_cli_in_path(&["claude.cmd", "claude.exe", "claude"])
    } else {
        find_cli_in_path(&["claude"])
    };
    let local_browser_bin = if cfg!(windows) {
        find_cli_in_path(&["local-browser-mcp.cmd", "local-browser-mcp.exe", "local-browser-mcp"])
    } else {
        find_cli_in_path(&["local-browser-mcp"])
    };
    let ollama_bin = if cfg!(windows) {
        find_cli_in_path(&["ollama.exe", "ollama"])
    } else {
        find_cli_in_path(&["ollama"])
    };
    let (ollama_running, ollama_v1_url, ollama_models) = probe_ollama_local(None).await;
    let sobko_path = discover_sobko_chunks_path(None);
    let (server_base_url, _, server_model) = resolve_llm_defaults(None, None, None);
    let codex_model = detect_codex_configured_model();

    Json(serde_json::json!({
        "ok": true,
        "sobko_kb": {
            "detected": sobko_path.is_some(),
            "path": sobko_path.map(|p| p.to_string_lossy().to_string()),
        },
        "server_llm": {
            "configured": !server_base_url.is_empty(),
            "base_url": server_base_url,
            "model": server_model,
        },
        "recommended_zero_key": if ollama_running && !ollama_models.is_empty() {
            "ollama_local"
        } else if codex_bin.is_some() {
            "cli_bridge:codex"
        } else if claude_bin.is_some() {
            "cli_bridge:claude"
        } else {
            // Gemini CLI personal-account OAuth is deprecated upstream, so it is never
            // auto-recommended over Codex/Claude/Ollama/Prompt handoff.
            "prompt_handoff"
        },
        "providers": [
            {
                "id": "prompt_handoff",
                "mode": "prompt_handoff",
                "name": "Prompt 接力 (DeepSeek / ChatGPT / Gemini / Claude / Kimi / 豆包)",
                "available": true,
                "risk_level": "zero_risk",
                "description": "本地先跑完 Multiwfn 实测计算并生成科研提示词包，一键复制到任意官方网页 AI 对话，再粘贴回 WaveCraft 渲染 KaTeX 学术报告。零逆向、绝对零风控。",
                "setup_hint": "开箱即用，无需任何 API Key"
            },
            {
                "id": "gemini",
                "mode": "cli_bridge",
                "name": "Google 官方 Gemini CLI",
                "available": gemini_bin.is_some(),
                "bin_path": gemini_bin.as_ref().map(|p| p.to_string_lossy().to_string()),
                "risk_level": "low_risk",
                "description": "Google 已停止个人 Google 账号的 Gemini CLI 免 Key OAuth 通道；仅企业版 Gemini Code Assist 账号（需配置 GOOGLE_CLOUD_PROJECT）可用，建议优先选择 Codex / Claude / Ollama / Prompt 接力。",
                "setup_hint": "npm install -g @google/gemini-cli（个人账号已停服；企业版需设置 GOOGLE_CLOUD_PROJECT）"
            },
            {
                "id": "codex",
                "mode": "cli_bridge",
                "name": "OpenAI 官方 Codex CLI",
                "available": codex_bin.is_some(),
                "bin_path": codex_bin.as_ref().map(|p| p.to_string_lossy().to_string()),
                "models": codex_model.into_iter().collect::<Vec<_>>(),
                "risk_level": "low_risk",
                "description": "复用本机已登录的官方 Codex CLI (codex exec) 进行科研问答与代码分析。",
                "setup_hint": "npm install -g @openai/codex && codex login"
            },
            {
                "id": "claude",
                "mode": "cli_bridge",
                "name": "Anthropic 官方 Claude Code CLI",
                "available": claude_bin.is_some(),
                "bin_path": claude_bin.as_ref().map(|p| p.to_string_lossy().to_string()),
                "risk_level": "low_risk",
                "description": "复用本机已登录的官方 Claude Code CLI (claude -p)。",
                "setup_hint": "npm install -g @anthropic-ai/claude-code && claude"
            },
            {
                "id": "local_browser_gemini",
                "mode": "cli_bridge",
                "name": "真实浏览器 Gemini 单次桥接 (local-browser-mcp)",
                "available": local_browser_bin.is_some(),
                "bin_path": local_browser_bin.as_ref().map(|p| p.to_string_lossy().to_string()),
                "risk_level": "low_risk",
                "description": "通过已登录官方账号的真实 Chrome/Edge CDP 通道单次确定性提问，不提取 Cookie。",
                "setup_hint": "npm install -g local-browser-mcp"
            },
            {
                "id": "ollama_local",
                "mode": "openai_api",
                "name": "本地免费模型 Ollama (离线 0 风控)",
                "available": ollama_running,
                "installed": ollama_bin.is_some(),
                "bin_path": ollama_bin.as_ref().map(|p| p.to_string_lossy().to_string()),
                "models": ollama_models,
                "base_url": ollama_v1_url,
                "risk_level": "zero_risk",
                "description": "纯本地推理，科研数据零外泄、零风控、零费用。",
                "setup_hint": "ollama serve && ollama pull <model>"
            }
        ]
    }))
}

/// Resolve a Windows npm `.cmd` shim (e.g. `gemini.cmd`, `codex.cmd`, `claude.cmd`, `local-browser-mcp.cmd`)
/// directly to `(node_exe, entry_js)` so we NEVER invoke `cmd.exe /C` with untrusted or multi-line prompts
/// (eliminating BatBadBut shell metacharacter injection and multi-line truncation).
fn resolve_windows_npm_cmd_shim(cmd_path: &Path) -> Option<(PathBuf, PathBuf)> {
    let text = fs::read_to_string(cmd_path).ok()?;
    let cmd_dir = cmd_path.parent()?;
    // Match npm's standard shim pattern: "%dp0%\node_modules\...\something.js" or .cjs/.mjs
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(idx) = trimmed.find("%dp0%\\") {
            let after = &trimmed[idx + 6..];
            let rel = after
                .split(['"', '\'', ' '])
                .next()
                .unwrap_or("")
                .trim();
            if rel.is_empty() || rel.contains("..") {
                continue;
            }
            let lower = rel.to_ascii_lowercase();
            if !(lower.ends_with(".js") || lower.ends_with(".cjs") || lower.ends_with(".mjs")) {
                continue;
            }
            let rel_norm = rel.replace('\\', "/");
            let script_path = cmd_dir.join(rel_norm);
            if script_path.is_file() {
                let local_node = cmd_dir.join("node.exe");
                let node_exe = if local_node.is_file() {
                    local_node
                } else {
                    find_cli_in_path(&["node.exe", "node"])?
                };
                return Some((node_exe, script_path));
            }
        }
    }
    None
}

#[derive(Debug, Clone, Serialize)]
struct CliBridgeResult {
    ok: bool,
    provider: String,
    bin_path: Option<String>,
    command_preview: String,
    exit_code: Option<i32>,
    timed_out: bool,
    duration_ms: u128,
    output: String,
    error: String,
    diagnosis: String,
    stderr_tail: String,
    stdout_tail: String,
}

fn tail_chars(s: &str, max_chars: usize) -> String {
    let total = s.chars().count();
    if total <= max_chars {
        return s.to_string();
    }
    s.chars().skip(total - max_chars).collect()
}

fn diagnose_cli_failure(provider: &str, timed_out: bool, exit_code: Option<i32>, stdout: &str, stderr: &str) -> String {
    if timed_out {
        return format!(
            "官方 CLI ({provider}) 在限定时间内未返回结果，已强制终止其进程树。常见原因：CLI 首次启动需要登录/交互确认、网络超时，或所启动的 MCP 子进程占用了输出管道。可在设置面板调大「CLI 桥接超时」，先在终端手动运行一次确认 CLI 可用，或改用 Prompt 接力 / Ollama / OpenAI 兼容 API。"
        );
    }
    let combined = format!("{stderr}\n{stdout}").to_lowercase();
    if combined.contains("not running in a trusted directory") {
        return "Gemini CLI 因当前工作目录未被信任而拒绝运行。WaveCraft 已自动注入 GEMINI_CLI_TRUST_WORKSPACE=true；若仍出现，请先在终端手动运行一次 `gemini` 并在交互界面信任该目录，或切换为 Codex / Claude / Ollama / Prompt 接力模式。".to_string();
    }
    if combined.contains("no longer supported for gemini code assist for individuals")
        || combined.contains("migrate to the antigravity")
    {
        return "Google 已停止 Gemini CLI 个人 Google 账号的免 Key OAuth 通道（Gemini Code Assist for individuals），CLI 会直接退出。建议切换为「OpenAI 官方 Codex CLI」「Anthropic Claude Code CLI」「本地 Ollama」「OpenAI 兼容 API」或「Prompt 接力」模式；若使用企业版 Gemini Code Assist，请先配置 GOOGLE_CLOUD_PROJECT 或 GOOGLE_CLOUD_PROJECT_ID 并完成企业账号登录后再试。".to_string();
    }
    if combined.contains("hit your usage limit")
        || combined.contains("usage limit")
        || combined.contains("quota exceeded")
        || combined.contains("rate limit exceeded")
    {
        return format!(
            "官方 CLI ({provider}) 报告当前账号额度已用完或触发限流（详见 stderr 中的恢复时间）。可等待额度重置，或临时切换为「本地 Ollama」「OpenAI 兼容 API」「Anthropic Claude Code CLI」或「Prompt 接力」模式继续分析。"
        );
    }
    if combined.contains("go to the following link in your browser")
        || combined.contains("not logged in")
        || combined.contains("please log in")
        || combined.contains("authentication")
        || combined.contains("unauthorized")
        || combined.contains("invalid api key")
        || combined.contains("api key not valid")
    {
        return match provider {
            "codex" => "Codex CLI 尚未登录或登录态失效。请先在终端执行 `codex login`，确认 `codex exec \"ping\"` 能正常返回后再回到 WaveCraft 测试；也可以改用 Prompt 接力或本地 Ollama。".to_string(),
            "claude" => "Claude Code CLI 尚未登录或登录态失效。请先在终端运行 `claude` 完成官方登录（或配置 ANTHROPIC_API_KEY），确认 `claude -p \"ping\"` 可用后重试。".to_string(),
            _ => "Gemini CLI 尚未登录或凭据失效。请先在终端运行 `gemini` 完成官方登录（企业账号需设置 GOOGLE_CLOUD_PROJECT 或 GOOGLE_CLOUD_PROJECT_ID），确认 `gemini -p \"ping\"` 可用后再试；个人账号若提示不再支持，请改用 Codex / Claude / Ollama / Prompt 接力。".to_string(),
        };
    }
    if combined.contains("enoent")
        || combined.contains("not recognized")
        || combined.contains("cannot find module")
    {
        return format!("CLI ({provider}) 可执行包装器存在，但无法启动其 Node.js 入口或被系统拦截。请重新安装该 CLI（npm install -g ...），确认终端可直接运行，或在 WaveCraft 中改用其他引擎。");
    }
    if exit_code.is_some() {
        return format!(
            "官方 CLI ({provider}) 以非零状态退出。请先在终端直接运行一次确认登录与网络正常；若日志显示缺少命令/权限/配额，请按 stderr 提示处理后重试。"
        );
    }
    String::new()
}

async fn kill_child_tree(child: &mut tokio::process::Child) {
    #[cfg(windows)]
    if let Some(pid) = child.id() {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut tk = tokio::process::Command::new("taskkill");
        tk.args(["/F", "/T", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = tk.status().await;
    }
    let _ = child.kill().await;
}

async fn execute_cli_bridge(provider: &str, prompt: &str, timeout_secs: u64) -> CliBridgeResult {
    let started = std::time::Instant::now();
    let cli_timeout = timeout_secs.clamp(15, 600);
    let mut result = CliBridgeResult {
        ok: false,
        provider: provider.to_string(),
        bin_path: None,
        command_preview: String::new(),
        exit_code: None,
        timed_out: false,
        duration_ms: 0,
        output: String::new(),
        error: String::new(),
        diagnosis: String::new(),
        stderr_tail: String::new(),
        stdout_tail: String::new(),
    };

    let (bin_names, args, stdin_fallback_args): (&[&str], Vec<String>, Option<Vec<String>>) =
        match provider {
            "gemini" => (
                if cfg!(windows) {
                    &["gemini.cmd", "gemini.exe", "gemini"][..]
                } else {
                    &["gemini"][..]
                },
                vec!["-p".to_string(), prompt.to_string()],
                Some(vec!["-p".to_string(), String::new()]),
            ),
            "codex" => (
                if cfg!(windows) {
                    &["codex.cmd", "codex.exe", "codex"][..]
                } else {
                    &["codex"][..]
                },
                vec![
                    "exec".to_string(),
                    "--skip-git-repo-check".to_string(),
                    prompt.to_string(),
                ],
                Some(vec![
                    "exec".to_string(),
                    "--skip-git-repo-check".to_string(),
                    "-".to_string(),
                ]),
            ),
            "claude" => (
                if cfg!(windows) {
                    &["claude.cmd", "claude.exe", "claude"][..]
                } else {
                    &["claude"][..]
                },
                vec!["-p".to_string(), prompt.to_string()],
                Some(vec!["-p".to_string(), "-".to_string()]),
            ),
            "local_browser_gemini" => (
                if cfg!(windows) {
                    &["local-browser-mcp.cmd", "local-browser-mcp.exe", "local-browser-mcp"][..]
                } else {
                    &["local-browser-mcp"][..]
                },
                vec!["ask".to_string(), prompt.to_string()],
                None,
            ),
            other => {
                result.error = format!(
                    "不支持的 CLI 桥接器 '{other}'（仅允许白名单: gemini / codex / claude / local_browser_gemini）"
                );
                result.duration_ms = started.elapsed().as_millis();
                return result;
            }
        };

    result.command_preview = match provider {
        "gemini" => "gemini -p <prompt>".to_string(),
        "codex" => "codex exec --skip-git-repo-check <prompt>".to_string(),
        "claude" => "claude -p <prompt>".to_string(),
        "local_browser_gemini" => "local-browser-mcp ask <prompt>".to_string(),
        _ => String::new(),
    };

    let Some(bin_path) = find_cli_in_path(bin_names) else {
        result.error = format!(
            "本机未检测到官方 CLI ({provider})，请先安装并完成官方登录，或切换为「Prompt 接力」模式。"
        );
        result.diagnosis = "请确认已通过 npm/官方安装包安装该 CLI 并将其目录加入 PATH（安装后重新启动 WaveCraft 以刷新环境变量）。".to_string();
        result.duration_ms = started.elapsed().as_millis();
        return result;
    };
    result.bin_path = Some(bin_path.to_string_lossy().to_string());

    let is_win_batch = cfg!(windows)
        && bin_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));

    let mut pipe_prompt_stdin = false;
    let mut cmd = if is_win_batch {
        if let Some((node_exe, entry_js)) = resolve_windows_npm_cmd_shim(&bin_path) {
            // Direct Win32 CreateProcessW(node.exe, entry_js, args...) — zero cmd.exe parsing!
            let mut c = tokio::process::Command::new(node_exe);
            c.arg(entry_js).args(&args);
            c
        } else if let Some(safe_args) = stdin_fallback_args {
            // Never pass untrusted/multi-line prompt on cmd /C argv; stream via stdin instead.
            pipe_prompt_stdin = true;
            let mut c = tokio::process::Command::new("cmd");
            c.arg("/C").arg(&bin_path).args(&safe_args);
            c
        } else {
            result.error = format!(
                "安全拦截: 无法解析 {provider} 的 Windows 批处理包装器为直接 Node.js 入口，已拒绝通过 cmd.exe /C 传递提示词以防止命令注入。"
            );
            result.duration_ms = started.elapsed().as_millis();
            return result;
        }
    } else {
        let mut c = tokio::process::Command::new(&bin_path);
        c.args(&args);
        c
    };

    cmd.stdin(if pipe_prompt_stdin {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    // Make official CLIs behave deterministically when launched without a TTY:
    // - Gemini CLI trusts the workspace via env var (avoids exit 55 in non-interactive runs)
    // - Disable ANSI color/terminal noise so stdout/stderr can be parsed reliably.
    cmd.env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .env("TERM", "xterm-256color");
    if provider == "gemini" {
        cmd.env("GEMINI_CLI_TRUST_WORKSPACE", "true");
    }

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            result.error = format!("启动官方 CLI ({provider}) 失败: {e}");
            result.diagnosis = diagnose_cli_failure(provider, false, None, "", &e.to_string());
            result.duration_ms = started.elapsed().as_millis();
            return result;
        }
    };

    if pipe_prompt_stdin {
        if let Some(mut stdin) = child.stdin.take() {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(prompt.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
    }

    let stdout_buf = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let stderr_buf = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));

    async fn drain_pipe<R: tokio::io::AsyncRead + Unpin + Send + 'static>(
        mut reader: R,
        buf: Arc<std::sync::Mutex<Vec<u8>>>,
    ) {
        use tokio::io::AsyncReadExt;
        let mut chunk = [0u8; 8192];
        const MAX_CAPTURE: usize = 8 * 1024 * 1024;
        loop {
            match reader.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if let Ok(mut guard) = buf.lock() {
                        if guard.len() < MAX_CAPTURE {
                            let room = MAX_CAPTURE - guard.len();
                            let take = n.min(room);
                            guard.extend_from_slice(&chunk[..take]);
                        }
                    }
                }
            }
        }
    }

    let mut stdout_task = child
        .stdout
        .take()
        .map(|r| tokio::spawn(drain_pipe(r, stdout_buf.clone())));
    let mut stderr_task = child
        .stderr
        .take()
        .map(|r| tokio::spawn(drain_pipe(r, stderr_buf.clone())));

    let wait_res = tokio::time::timeout(
        std::time::Duration::from_secs(cli_timeout),
        child.wait(),
    )
    .await;

    let exit_status = match wait_res {
        Ok(Ok(status)) => Some(status),
        Ok(Err(e)) => {
            result.error = format!("等待官方 CLI ({provider}) 退出失败: {e}");
            result.diagnosis = diagnose_cli_failure(provider, false, None, "", &e.to_string());
            result.duration_ms = started.elapsed().as_millis();
            let _ = kill_child_tree(&mut child).await;
            if let Some(h) = stdout_task.take() {
                h.abort();
            }
            if let Some(h) = stderr_task.take() {
                h.abort();
            }
            return result;
        }
        Err(_) => {
            result.timed_out = true;
            kill_child_tree(&mut child).await;
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                child.wait(),
            )
            .await;
            None
        }
    };

    // Child may exit while an inherited pipe handle (e.g. a lingering MCP helper) stays open.
    // Wait only a short grace period for readers, then abort them and use whatever arrived.
    let grace = if result.timed_out {
        std::time::Duration::from_millis(400)
    } else {
        std::time::Duration::from_millis(1500)
    };
    let both = async {
        if let Some(h) = stdout_task.as_mut() {
            let _ = h.await;
        }
        if let Some(h) = stderr_task.as_mut() {
            let _ = h.await;
        }
    };
    if tokio::time::timeout(grace, both).await.is_err() {
        if let Some(h) = stdout_task.take() {
            h.abort();
        }
        if let Some(h) = stderr_task.take() {
            h.abort();
        }
    }

    let stdout_text = String::from_utf8_lossy(&stdout_buf.lock().map(|g| g.clone()).unwrap_or_default())
        .trim()
        .to_string();
    let stderr_text = String::from_utf8_lossy(&stderr_buf.lock().map(|g| g.clone()).unwrap_or_default())
        .trim()
        .to_string();
    result.duration_ms = started.elapsed().as_millis();
    result.exit_code = exit_status.and_then(|s| s.code());
    result.stdout_tail = tail_chars(&stdout_text, 1200);
    result.stderr_tail = tail_chars(&stderr_text, 2000);

    if result.timed_out {
        result.error = format!("官方 CLI ({provider}) 响应超时（{cli_timeout}s），已终止进程树");
        result.diagnosis = diagnose_cli_failure(provider, true, None, &stdout_text, &stderr_text);
        return result;
    }

    let success = exit_status.is_some_and(|s| s.success());
    if !success {
        let code = exit_status.and_then(|s| s.code());
        let detail = if stderr_text.is_empty() {
            if stdout_text.is_empty() {
                "无错误详情，请确认已完成官方登录".to_string()
            } else {
                tail_chars(&stdout_text, 600)
            }
        } else {
            tail_chars(&stderr_text, 800)
        };
        result.error = format!("官方 CLI ({provider}) 执行失败 (exit={code:?}): {detail}");
        result.diagnosis = diagnose_cli_failure(provider, false, code, &stdout_text, &stderr_text);
        return result;
    }
    if stdout_text.is_empty() {
        result.error = format!("官方 CLI ({provider}) 未返回有效文本内容");
        if !stderr_text.is_empty() {
            result.diagnosis = diagnose_cli_failure(provider, false, result.exit_code, &stdout_text, &stderr_text);
        }
        return result;
    }
    result.ok = true;
    result.output = stdout_text;
    result
}

async fn run_official_cli_bridge(
    provider: &str,
    prompt: &str,
    timeout_secs: u64,
) -> Result<String, String> {
    let res = execute_cli_bridge(provider, prompt, timeout_secs).await;
    if res.ok {
        return Ok(res.output);
    }
    let mut msg = if res.error.is_empty() {
        format!("官方 CLI ({provider}) 调用失败")
    } else {
        res.error.clone()
    };
    if !res.diagnosis.is_empty() {
        msg.push_str(&format!("\n\n【诊断与解决建议】{}", res.diagnosis));
    }
    if !res.stderr_tail.is_empty() {
        msg.push_str(&format!("\n\n【stderr 末尾】\n{}", res.stderr_tail));
    }
    Err(msg)
}

#[derive(Deserialize)]
struct AgentBridgeTestReq {
    provider: String,
    timeout_secs: Option<u64>,
    prompt: Option<String>,
}

async fn agent_bridge_test_handler(
    Json(req): Json<AgentBridgeTestReq>,
) -> Json<CliBridgeResult> {
    let provider = req.provider.trim().to_ascii_lowercase();
    let prompt = req
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(4000).collect::<String>())
        .unwrap_or_else(|| "请只回复 OK，不要调用任何工具，也不要读写任何文件。".to_string());
    let result = execute_cli_bridge(&provider, &prompt, req.timeout_secs.unwrap_or(45)).await;
    Json(result)
}

#[derive(Deserialize)]
struct AgentChatReq {
    prompt: String,
    file_path: Option<String>,
    api_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    max_tokens: Option<u32>,
    images: Option<Vec<String>>,
    provider_mode: Option<String>,
    cli_provider: Option<String>,
    temperature: Option<f64>,
    grid_quality: Option<String>,
    fragment_atoms: Option<String>,
    multiwfn_timeout_secs: Option<u64>,
    llm_timeout_secs: Option<u64>,
    cli_timeout_secs: Option<u64>,
    sobko_chunks_path: Option<String>,
}

async fn agent_chat_handler(
    State(state): State<AppState>,
    Json(req): Json<AgentChatReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let mode = req
        .provider_mode
        .as_deref()
        .unwrap_or("openai_api")
        .trim()
        .to_ascii_lowercase();
    let (api_url, api_key, model) = resolve_llm_defaults(
        req.api_url.as_deref(),
        req.api_key.as_deref(),
        req.model.as_deref(),
    );

    if mode == "openai_api" && api_url.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "未配置 AI 模型接口地址 (api_url)。你可以直接切换顶部的「Prompt 接力」「本机官方 CLI 桥接」或「本地 Ollama」模式，无需商业 API Key！",
        ));
    }
    if mode == "openai_api" && model.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "未指定模型 ID (model)。请点击「从服务器同步可用模型列表」或手动输入目标模型 ID。",
        ));
    }

    let agent_grid = req
        .grid_quality
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Coarse")
        .to_string();
    let default_multiwfn_timeout = state.engine.get_config().await.multiwfn_timeout_secs;
    let multiwfn_timeout =
        resolve_timeout_value(req.multiwfn_timeout_secs, default_multiwfn_timeout);
    let llm_timeout = req.llm_timeout_secs.unwrap_or(120).clamp(10, 600);
    let cli_timeout = req.cli_timeout_secs.unwrap_or(120).clamp(15, 600);
    let temperature = req.temperature.unwrap_or(0.3).clamp(0.0, 2.0);

    let mut steps = Vec::new();

    let reasoning_info = match req.reasoning_effort.as_deref() {
        Some(e) if e != "none" => format!("思考强度: {e}"),
        _ => "标准推理".to_string(),
    };
    let image_info = match &req.images {
        Some(imgs) if !imgs.is_empty() => format!("视觉多模态: {} 张图像", imgs.len()),
        _ => "纯文本模态".to_string(),
    };

    steps.push(serde_json::json!({
        "type": "thought",
        "title": "任务规划与上下文初始化",
        "detail": format!("接收用户指令:「{}」；连接后端模型: {} ({})；{}；{}", req.prompt, model, api_url, reasoning_info, image_info)
    }));

    // Step 1: Molecule Inspection
    let mut mol_summary = String::new();
    let mut atoms_count = 0;
    if let Some(fp) = &req.file_path {
        steps.push(serde_json::json!({
            "type": "tool_call",
            "title": "调用 inspect_molecule 读取分子结构",
            "detail": format!("目标波函数路径: {fp}")
        }));

        match state.engine.inspect_molecule(fp).await {
            Ok(insp) => {
                atoms_count = insp.atoms.len();
                mol_summary = format!(
                    "分子体系: {}, 原子数: {}, 化学键数: {}, HOMO 轨道: {:?}, LUMO: {:?}, HOMO-LUMO Gap: {:?} eV",
                    insp.file_name,
                    insp.atoms.len(),
                    insp.bonds.len(),
                    insp.summary.homo_index,
                    insp.summary.lumo_index,
                    insp.summary.homo_lumo_gap_ev
                );
                steps.push(serde_json::json!({
                    "type": "tool_result",
                    "title": "分子几何与波函数解析完成",
                    "detail": mol_summary.clone()
                }));
            }
            Err(e) => {
                steps.push(serde_json::json!({
                    "type": "tool_result",
                    "title": "读取分子失败",
                    "detail": format!("警告: {e}")
                }));
            }
        }
    }

    // Step 2: Optional Sobko Knowledge Retrieval & Weak Interaction run ONLY when requested
    let lower_prompt = req.prompt.to_lowercase();
    let wants_weak_interaction = lower_prompt.contains("igm")
        || lower_prompt.contains("nci")
        || lower_prompt.contains("rdg")
        || lower_prompt.contains("弱相互作用")
        || lower_prompt.contains("堆积")
        || lower_prompt.contains("氢键")
        || lower_prompt.contains("卤键")
        || lower_prompt.contains("范德华");

    let mut sobko_context = String::new();
    let mut weak_findings = String::new();

    // Always ground AI answers with authoritative Multiwfn 3.8 Official Manual sections matching the user's prompt
    let manual_refs = search_builtin_manual_snippets(&req.prompt, 3);
    if !manual_refs.is_empty() {
        let mut lines = vec!["【Multiwfn 3.8 官方手册权威依据 (sobereva.com/multiwfn)】:".to_string()];
        for (idx, item) in manual_refs.iter().enumerate() {
            lines.push(format!("{}. {} — {}", idx + 1, item.title, item.text));
        }
        sobko_context.push_str(&lines.join("\n"));
    }

    if wants_weak_interaction {
        steps.push(serde_json::json!({
            "type": "tool_call",
            "title": "检索 Multiwfn 官方手册 & Sobko 知识库",
            "detail": "检索关键词: NCI / IGMH 弱相互作用与 VMD 默认 BGR [-0.05, +0.05] 判据"
        }));

        let kb_found = discover_sobko_chunks_path(req.sobko_chunks_path.as_deref());
        let extra_ctx = format!(
            "【弱相互作用与 sign(λ2)ρ 可视化严谨说明{}】：\n1. δg / RDG 散点图横轴为 sign(λ2)ρ (a.u.)（非单独的 sign 符号函数）。\n2. Multiwfn 官方 IGM_inter.vmd 默认 BGR 色标范围为 [-0.05, +0.05] a.u.（实际可按体系调整为 ±0.03、±0.02 等），仅作定性/半定量可视化参考：蓝端偏吸引（氢键/卤键等），绿区对应范德华/π-π 弱接触，红端对应电子耗散/排斥或芳环/稠环中心 (RCP) 拓扑特征（非必为位阻冲突）；定量稳定性请结合结合能 ΔE (BSSE)、sobEDA/SAPT 或 AIM BCP。",
            kb_found
                .as_ref()
                .map(|p| format!(" · 已检索本地 Sobko 知识库 {}", p.display()))
                .unwrap_or_default()
        );
        if !sobko_context.is_empty() {
            sobko_context.push_str("\n\n");
        }
        sobko_context.push_str(&extra_ctx);

        if let Some(fp) = &req.file_path {
            if atoms_count > 1 {
                let custom_frag = req
                    .fragment_atoms
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from);
                let frag = custom_frag.or_else(|| {
                    if atoms_count > 2 {
                        Some(format!("1-{}", atoms_count / 2))
                    } else {
                        None
                    }
                });
                let timeout_label = if multiwfn_timeout == 0 {
                    "无限制".to_string()
                } else {
                    format!("{multiwfn_timeout}s")
                };
                steps.push(serde_json::json!({
                    "type": "tool_call",
                    "title": "启动 Multiwfn 执行 IGMH 计算",
                    "detail": format!("Method=IGMH, Grid={}, Timeout={}, Fragment={}", agent_grid, timeout_label, frag.as_deref().unwrap_or("whole"))
                }));
                let cmds = CommandGenerator::weak_interaction_commands_for_wfn(
                    "IGMH",
                    &agent_grid,
                    "both",
                    frag.as_deref(),
                    CommandGenerator::path_likely_has_wavefunction(fp),
                );
                match state
                    .engine
                    .run_multiwfn(fp, &cmds, "Agent IGMH Execution", multiwfn_timeout)
                    .await
                {
                    Ok(calc) => {
                        // Multiwfn writes IGMH/RDG scatter data to output.txt inside calc.run_dir (NOT stdout!)
                        let out_txt_path = Path::new(&calc.run_dir).join("output.txt");
                        let scatter_source = if out_txt_path.is_file() {
                            fs::read_to_string(&out_txt_path).unwrap_or_else(|_| calc.stdout.clone())
                        } else {
                            calc.stdout.clone()
                        };
                        let (raw_xy, _) = parse_nci_points_raw_xy(&scatter_source);
                        let (total_pts, max_y, min_x, max_x, n_attr, n_vdw, n_steric) = if !raw_xy.is_empty() {
                            let cnt = raw_xy.len() / 2;
                            let mut my = 0.0f64;
                            let mut lx = f64::INFINITY;
                            let mut rx = f64::NEG_INFINITY;
                            let mut ca = 0usize;
                            let mut cv = 0usize;
                            let mut cs = 0usize;
                            for i in 0..cnt {
                                let x = raw_xy[i * 2] as f64;
                                let y = raw_xy[i * 2 + 1] as f64;
                                if y > my { my = y; }
                                if x < lx { lx = x; }
                                if x > rx { rx = x; }
                                if y > 0.002 {
                                    if x < -0.015 { ca += 1; }
                                    else if x > 0.015 { cs += 1; }
                                    else { cv += 1; }
                                }
                            }
                            (cnt, my, lx, rx, ca, cv, cs)
                        } else {
                            let pts = parse_nci_points(&scatter_source, 8000);
                            let my = pts.iter().map(|p| p.rdg).fold(0.0f64, f64::max);
                            let lx = pts.iter().map(|p| p.sign_lambda2_rho).fold(f64::INFINITY, f64::min);
                            let rx = pts.iter().map(|p| p.sign_lambda2_rho).fold(f64::NEG_INFINITY, f64::max);
                            let ca = pts.iter().filter(|p| p.rdg > 0.002 && p.sign_lambda2_rho < -0.015).count();
                            let cv = pts.iter().filter(|p| p.rdg > 0.002 && p.sign_lambda2_rho >= -0.015 && p.sign_lambda2_rho <= 0.015).count();
                            let cs = pts.iter().filter(|p| p.rdg > 0.002 && p.sign_lambda2_rho > 0.015).count();
                            (pts.len(), my, lx, rx, ca, cv, cs)
                        };
                        weak_findings = format!(
                            "IGMH 计算完成：实测提取 {} 个有效散点，δg_inter 最大值 = {:.4} a.u.，sign(λ2)ρ 实测范围 [{:.4}, {:.4}] a.u.（强吸引区 < -0.015: {} 点；范德华/π-π 区: {} 点；位阻排斥区 > +0.015: {} 点）。",
                            total_pts,
                            max_y,
                            if min_x.is_finite() { min_x } else { 0.0 },
                            if max_x.is_finite() { max_x } else { 0.0 },
                            n_attr,
                            n_vdw,
                            n_steric
                        );
                        steps.push(serde_json::json!({
                            "type": "tool_result",
                            "title": "Multiwfn 弱相互作用计算收敛",
                            "detail": weak_findings.clone()
                        }));
                    }
                    Err(e) => {
                        weak_findings = format!("Multiwfn 弱相互作用执行提示: {e}");
                    }
                }
            }
        }
    }

    // Step 4: Construct General Computational Chemistry Prompt & Call LLM
    let system_prompt = "你是 WaveCraft 量子化学分析工作台的智能助手。请严格基于提供的分子波函数解析信息与 Multiwfn 实测计算结果回答用户问题，不要编造任何未提供的数值；若用户询问特定分析，请给出清晰的物理化学解释和进一步使用 Multiwfn 对应模块的操作建议。";

    let mut user_msg = format!("用户问题: {}\n\n【当前加载体系信息】\n{}", req.prompt, if mol_summary.is_empty() { "未加载分子文件" } else { &mol_summary });
    if !weak_findings.is_empty() {
        user_msg.push_str(&format!("\n\n【Multiwfn 实测弱相互作用结果】\n{weak_findings}"));
    }
    if !sobko_context.is_empty() {
        user_msg.push_str(&format!("\n\n{sobko_context}"));
    }

    // Zero-key / low-risk bridge modes: Prompt Handoff & Official CLI Bridge
    if mode == "prompt_handoff" {
        let ready_prompt = format!("{system_prompt}\n\n{user_msg}");
        steps.push(serde_json::json!({
            "type": "final_answer",
            "title": "零风控科研提示词包已生成",
            "detail": "已完成本地 WaveCraft/Multiwfn 实测数据提取，可直接一键复制至 DeepSeek / ChatGPT / Gemini / Claude / Kimi / 豆包 网页对话，零 API 消耗、零封号风险。"
        }));
        let answer_md = format!(
            "### 零风控科研分析提示词包（已注入本地 Multiwfn 实测数据）\n\n> **运行原理**：当前为免 API Key 的「Prompt 接力」模式——WaveCraft 已自动在本机调用 Multiwfn 算完真实定量数据并打包为专业提示词。点击下方 **「一键复制 Prompt」**，粘贴到 [DeepSeek](https://chat.deepseek.com) / [ChatGPT](https://chatgpt.com) / [Gemini](https://gemini.google.com) / [Claude](https://claude.ai) / [Kimi](https://kimi.moonshot.cn) / [豆包](https://www.doubao.com) 即可生成顶刊级分析；再点 **「粘贴外部 AI 回复渲染」** 即可在 WaveCraft 中渲染 KaTeX 公式并导出报告。\n\n```markdown\n{}\n```",
            ready_prompt
        );
        return Ok(Json(serde_json::json!({
            "answer": answer_md,
            "report_markdown": answer_md,
            "ready_prompt": ready_prompt,
            "bridge_mode": "prompt_handoff",
            "steps": steps,
            "model_used": "prompt-handoff (Gemini / Doubao Web)"
        })));
    }

    if mode == "cli_bridge" {
        let cli_prov = req
            .cli_provider
            .as_deref()
            .unwrap_or("gemini")
            .trim()
            .to_ascii_lowercase();
        let full_prompt = format!("{system_prompt}\n\n{user_msg}");
        steps.push(serde_json::json!({
            "type": "tool_call",
            "title": format!("调用本机官方 CLI 桥接 ({cli_prov})"),
            "detail": "通过无 Shell 参数数组调用已官方登录的本地 CLI，无需商业 API Key"
        }));
        match run_official_cli_bridge(&cli_prov, &full_prompt, cli_timeout).await {
            Ok(cli_answer) => {
                steps.push(serde_json::json!({
                    "type": "final_answer",
                    "title": format!("官方 CLI ({cli_prov}) 响应完成"),
                    "detail": "已结合 WaveCraft 本地实测数据生成专业量子化学分析报告。"
                }));
                return Ok(Json(serde_json::json!({
                    "answer": cli_answer,
                    "report_markdown": cli_answer,
                    "bridge_mode": format!("cli_bridge:{cli_prov}"),
                    "steps": steps,
                    "model_used": format!("cli:{cli_prov}")
                })));
            }
            Err(cli_err) => {
                return Err(err_resp(StatusCode::BAD_GATEWAY, cli_err));
            }
        }
    }

    let user_msg_value = if let Some(imgs) = &req.images {
        if !imgs.is_empty() {
            let mut parts = vec![serde_json::json!({
                "type": "text",
                "text": user_msg
            })];
            for img in imgs {
                parts.push(serde_json::json!({
                    "type": "image_url",
                    "image_url": {
                        "url": img
                    }
                }));
            }
            serde_json::Value::Array(parts)
        } else {
            serde_json::Value::String(user_msg)
        }
    } else {
        serde_json::Value::String(user_msg)
    };

    let mut payload_map = serde_json::Map::new();
    payload_map.insert("model".into(), serde_json::json!(model));
    payload_map.insert(
        "messages".into(),
        serde_json::json!([
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_msg_value }
        ]),
    );
    payload_map.insert("temperature".into(), serde_json::json!(temperature));

    if let Some(effort) = &req.reasoning_effort {
        let model_lower = model.to_ascii_lowercase();
        let skip_effort = model_lower == "deepseek-chat" || model_lower == "gpt-4o" || model_lower == "gpt-4o-mini";
        if effort != "none" && !skip_effort {
            payload_map.insert("reasoning_effort".into(), serde_json::json!(effort));
        }
    }
    if let Some(mt) = req.max_tokens {
        payload_map.insert("max_tokens".into(), serde_json::json!(mt));
    }

    let llm_payload = serde_json::Value::Object(payload_map);

    let endpoint = if api_url.ends_with("/chat/completions") {
        api_url.to_string()
    } else {
        format!("{}/chat/completions", api_url.trim_end_matches('/'))
    };

    let (report_content, reasoning_trace, upstream_err) = match build_safe_llm_client(&endpoint, llm_timeout).await {
        Ok((client, safe_url)) => match client
            .post(safe_url)
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .json(&llm_payload)
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status();
                if status.is_success() {
                    if let Ok(json_body) = resp.json::<serde_json::Value>().await {
                        let c = json_body["choices"][0]["message"]["content"]
                            .as_str()
                            .unwrap_or("")
                            .to_string();
                        let r = json_body["choices"][0]["message"]["reasoning_content"]
                            .as_str()
                            .unwrap_or("")
                            .to_string();
                        let diag = if c.is_empty() && !r.is_empty() {
                            Some("上游模型已输出思考链但正文为空（通常是 max_tokens 预算被思考过程耗尽，建议调大 max_tokens 或关闭思考强度）".to_string())
                        } else {
                            None
                        };
                        (c, r, diag)
                    } else {
                        (String::new(), String::new(), Some("上游返回了无法解析的 JSON 响应".to_string()))
                    }
                } else {
                    let body_snip = resp
                        .text()
                        .await
                        .unwrap_or_default()
                        .chars()
                        .take(240)
                        .collect::<String>();
                    (
                        String::new(),
                        String::new(),
                        Some(format!("上游 HTTP {status}: {}", body_snip.trim())),
                    )
                }
            }
            Err(e) => (String::new(), String::new(), Some(format!("网络请求失败: {e}"))),
        },
        Err(ssrf_err) => {
            return Err(err_resp(StatusCode::BAD_REQUEST, ssrf_err));
        }
    };

    if let Some(ref err_detail) = upstream_err {
        steps.push(serde_json::json!({
            "type": "error",
            "title": "上游大模型接口返回异常（已自动降级为本地实测摘要）",
            "detail": err_detail
        }));
    }

    if !reasoning_trace.is_empty() {
        steps.push(serde_json::json!({
            "type": "thought",
            "title": "大模型原生深度思考链 (Deep Thinking Trace)",
            "detail": reasoning_trace
        }));
    }

    let final_report = if !report_content.is_empty() {
        report_content
    } else {
        let diag_line = upstream_err
            .as_deref()
            .map(|e| format!("\n- **上游错误诊断**: `{e}`"))
            .unwrap_or_default();
        format!(
            "# {} 实测解析摘要\n\n> 提示：未能收到外部大模型 API 的有效响应（请检查 API 地址、模型名称或密钥配置），以下仅如实汇总本地 WaveCraft / Multiwfn 已解析的真实数据，不包含未实测的推断数值。{}\n\n- **体系摘要**: {}\n{}\n- **建议操作**: 可直接在左侧「3D 结构与轨道」「实空间分析」「原子电荷」「键级分析」「弱相互作用」等工作台触发对应 Multiwfn 计算并导出原始数据。",
            req.file_path.as_deref().unwrap_or("当前分子体系"),
            diag_line,
            if mol_summary.is_empty() { "未加载分子文件" } else { &mol_summary },
            if weak_findings.is_empty() {
                String::new()
            } else {
                format!("- **弱相互作用实测**: {weak_findings}\n")
            }
        )
    };

    steps.push(serde_json::json!({
        "type": "final_answer",
        "title": "AI 专业学术报告生成完成",
        "detail": "已结构化整合计算数据、Sobko 学术准则与机理解释，支持一键导出 Markdown 与同目录保存。"
    }));

    Ok(Json(serde_json::json!({
        "answer": final_report.clone(),
        "report_markdown": final_report,
        "steps": steps,
        "model_used": model
    })))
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

#[derive(Debug, Deserialize)]
struct PbcSupercellRequest {
    atoms: Vec<wavecraft_core::Atom3D>,
    unit_cell: wavecraft_core::UnitCell,
    na: usize,
    nb: usize,
    nc: usize,
}

async fn pbc_supercell_handler(
    Json(req): Json<PbcSupercellRequest>,
) -> impl IntoResponse {
    match wavecraft_core::build_supercell(&req.atoms, &req.unit_cell, req.na, req.nb, req.nc) {
        Ok(res) => (StatusCode::OK, Json(serde_json::to_value(res).unwrap_or_default())),
        Err(msg) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        ),
    }
}

#[derive(Debug, Deserialize)]
struct PbcParseElectronicRequest {
    file_path: String,
    kind: Option<String>,
    fermi_ev: Option<f64>,
}

async fn pbc_parse_electronic_handler(
    Json(req): Json<PbcParseElectronicRequest>,
) -> impl IntoResponse {
    let raw = strip_matching_outer_quotes(req.file_path.trim());
    let path = PathBuf::from(&raw);
    if !path.is_file() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": format!("文件不存在: {}", path.display()) })),
        );
    }
    let meta = match std::fs::metadata(&path) {
        Ok(m) => m,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("读取文件信息失败: {e}") })),
            );
        }
    };
    if meta.len() > 32 * 1024 * 1024 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "文件超过 32 MB 解析上限" })),
        );
    }
    let content = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("读取文本失败: {e}") })),
            );
        }
    };
    let name_upper = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_uppercase();
    let kind = req
        .kind
        .as_deref()
        .unwrap_or_else(|| {
            if name_upper.contains("EIGENVAL") {
                "eigenval"
            } else if name_upper.ends_with(".PDOS") {
                "cp2k_pdos"
            } else {
                "doscar"
            }
        })
        .to_ascii_lowercase();

    match kind.as_str() {
        "eigenval" | "band" => match wavecraft_core::parse_vasp_eigenval(&content, req.fermi_ev) {
            Ok(data) => (
                StatusCode::OK,
                Json(serde_json::json!({ "kind": "band", "data": data })),
            ),
            Err(msg) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))),
        },
        "cp2k_pdos" | "pdos" => match wavecraft_core::parse_cp2k_pdos(&content) {
            Ok(data) => (
                StatusCode::OK,
                Json(serde_json::json!({ "kind": "dos", "data": data })),
            ),
            Err(msg) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))),
        },
        _ => match wavecraft_core::parse_vasp_doscar(&content) {
            Ok(data) => (
                StatusCode::OK,
                Json(serde_json::json!({ "kind": "dos", "data": data })),
            ),
            Err(msg) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))),
        },
    }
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
}
