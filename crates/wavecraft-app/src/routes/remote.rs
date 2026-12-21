use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::AsyncWriteExt;
use wavecraft_core::config::WaveCraftConfig;
use wavecraft_core::parser::{atomic_symbol, compute_bonds, make_atom};

use crate::state::{err_resp, ApiError, AppState};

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

pub(crate) async fn remote_test_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("test");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_files_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("list_files");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_cube_handler(
    Path(operation): Path<String>,
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    if !matches!(operation.as_str(), "meta" | "slice" | "isosurface") {
        return Err(err_resp(StatusCode::NOT_FOUND, "未知的 Cube 操作"));
    }
    let obj = req.as_object_mut().ok_or_else(|| err_resp(StatusCode::BAD_REQUEST, "无效的 Cube 请求"))?;
    obj.insert("action".into(), format!("remote_cube_{operation}").into());
    let mut result = call_linux_bridge(&req)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    // Keep element styles and bond perception identical to local imports.
    if operation == "meta" {
        let rows: Vec<(u8, f64, f64, f64)> = serde_json::from_value(result["atoms"].take())
            .map_err(|e| err_resp(StatusCode::BAD_GATEWAY, e.to_string()))?;
        let atoms: Vec<_> = rows.into_iter().enumerate()
            .map(|(i, (element, x, y, z))| make_atom(i + 1, &element.to_string(), x, y, z))
            .collect();
        result["bonds"] = serde_json::json!(compute_bonds(&atoms));
        result["atoms"] = serde_json::json!(atoms);
    }
    if let Some(projected) = result["projected_atoms"].as_array_mut() {
        for atom in projected {
            if let Some(z) = atom["atomic_number"].as_u64() {
                atom["symbol"] = atomic_symbol(z as u8).into();
            }
        }
    }
    Ok(Json(result))
}

pub(crate) async fn remote_fetch_handler(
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

pub(crate) async fn remote_read_file_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("read_file");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_write_file_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("write_file");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_upload_file_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("upload_file");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_exec_cmd_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("exec_cmd");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_exec_multiwfn_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("exec_multiwfn");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_hpc_profiles_handler() -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let payload = serde_json::json!({ "action": "hpc_profiles" });
    match call_linux_bridge(&payload).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_hpc_probe_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("hpc_probe");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) async fn remote_hpc_gen_job_handler(
    Json(mut req): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    req["action"] = serde_json::json!("hpc_gen_job");
    match call_linux_bridge(&req).await {
        Ok(res) => Ok(Json(res)),
        Err(e) => Err(err_resp(StatusCode::BAD_REQUEST, e)),
    }
}

pub(crate) fn strip_remote_server_secrets(mut val: serde_json::Value) -> serde_json::Value {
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

pub(crate) fn remote_config_path() -> PathBuf {
    WaveCraftConfig::data_root_dir()
        .join("config")
        .join("remote_servers.json")
}

pub(crate) fn custom_templates_path() -> PathBuf {
    WaveCraftConfig::data_root_dir()
        .join("config")
        .join("custom_templates.json")
}

pub(crate) async fn remote_config_get_handler() -> impl IntoResponse {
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

pub(crate) async fn remote_config_save_handler(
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

pub(crate) async fn custom_templates_get_handler() -> impl IntoResponse {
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

pub(crate) async fn custom_templates_save_handler(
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
