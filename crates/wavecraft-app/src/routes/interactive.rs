use axum::{
    extract::{Path as AxumPath, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use std::fs;
use std::path::PathBuf;

use crate::security::validate_export_target_dir;
use crate::state::{err_resp, ApiError, AppState};
use wavecraft_core::engine::MultiwfnEngine;

pub(crate) async fn live_tasks_handler(State(state): State<AppState>) -> impl IntoResponse {
    let active = state.engine.list_active_tasks().await;
    Json(serde_json::json!({ "active": active }))
}

pub(crate) async fn cancel_task_handler(
    State(state): State<AppState>,
    AxumPath(task_id): AxumPath<String>,
) -> impl IntoResponse {
    let cancelled = state.engine.cancel_active_task(&task_id).await;
    Json(serde_json::json!({ "task_id": task_id, "cancelled": cancelled }))
}

pub(crate) async fn session_artifacts_handler(State(state): State<AppState>) -> impl IntoResponse {
    let files = state.engine.list_all_generated_files().await;
    Json(serde_json::json!({ "files": files, "count": files.len() }))
}

#[derive(Deserialize)]
pub(crate) struct InteractiveStartReq {
    file_path: String,
    initial_commands: Option<Vec<String>>,
}

pub(crate) async fn interactive_start_handler(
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
pub(crate) struct InteractiveSendReq {
    session_id: String,
    input: String,
}

pub(crate) async fn interactive_send_handler(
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
pub(crate) struct InteractivePollQuery {
    session_id: String,
    cursor: Option<usize>,
}

pub(crate) async fn interactive_poll_handler(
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
pub(crate) struct InteractiveStopReq {
    session_id: String,
}

pub(crate) async fn interactive_stop_handler(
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
pub(crate) struct InteractiveExportFilesReq {
    session_id: String,
    target_dir: String,
    file_paths: Option<Vec<String>>,
}

pub(crate) async fn interactive_export_files_handler(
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
