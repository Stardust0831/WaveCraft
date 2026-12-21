use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use wavecraft_core::engine::MultiwfnEngine;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct BatchRowResult {
    pub(crate) name: String,
    pub(crate) file_path: String,
    pub(crate) status: String,
    pub(crate) error: Option<String>,
    pub(crate) duration_ms: u64,
    pub(crate) atom_count: usize,
    pub(crate) homo_ev: Option<f64>,
    pub(crate) lumo_ev: Option<f64>,
    pub(crate) gap_ev: Option<f64>,
    pub(crate) dipole_debye: Option<f64>,
    pub(crate) mpp_angstrom: Option<f64>,
    pub(crate) sdp_angstrom: Option<f64>,
    pub(crate) esp: Option<serde_json::Value>,
    pub(crate) custom_stdout_tail: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct BatchJobSnapshot {
    pub(crate) timestamp: String,
    pub(crate) label: String,
    pub(crate) status: String,
    pub(crate) done: usize,
    pub(crate) succeeded: usize,
    pub(crate) failed: usize,
    pub(crate) rows: Vec<BatchRowResult>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct BatchJobState {
    pub(crate) job_id: String,
    pub(crate) status: String,
    pub(crate) created_at: String,
    pub(crate) completed_at: Option<String>,
    pub(crate) total: usize,
    pub(crate) done: usize,
    pub(crate) succeeded: usize,
    pub(crate) failed: usize,
    pub(crate) concurrency: usize,
    #[serde(default)]
    pub(crate) include_dipole: bool,
    #[serde(default)]
    pub(crate) include_mpp: bool,
    #[serde(default)]
    pub(crate) include_esp: bool,
    #[serde(default)]
    pub(crate) custom_commands: Option<Vec<String>>,
    pub(crate) rows: Vec<BatchRowResult>,
    #[serde(default)]
    pub(crate) snapshots: Vec<BatchJobSnapshot>,
    #[serde(skip, default = "default_cancel_flag")]
    pub(crate) cancel_flag: Arc<AtomicBool>,
}

fn default_cancel_flag() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

pub(crate) fn batch_jobs_state_path(work_dir_root: &str) -> PathBuf {
    PathBuf::from(work_dir_root).join("batch_jobs_state.json")
}

pub(crate) fn load_batch_jobs_from_disk(work_dir_root: &str) -> std::collections::HashMap<String, BatchJobState> {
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

pub(crate) async fn persist_batch_jobs_to_disk(state: &AppState) {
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
pub(crate) struct AppState {
    pub(crate) engine: Arc<MultiwfnEngine>,
    pub(crate) session_token: Arc<String>,
    pub(crate) port: u16,
    pub(crate) batch_jobs: Arc<tokio::sync::RwLock<std::collections::HashMap<String, BatchJobState>>>,
}

#[derive(Serialize)]
pub(crate) struct ApiError {
    pub(crate) error: String,
}

pub(crate) fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (status, Json(ApiError { error: msg.into() }))
}

/// Resolve an optional per-request Multiwfn timeout. `0` means unlimited (run until completion
/// or manual cancellation); `None` falls back to the global `WaveCraftConfig` default.
pub(crate) fn resolve_timeout_value(requested: Option<u64>, config_default: u64) -> u64 {
    requested.unwrap_or(config_default)
}

pub(crate) async fn resolve_multiwfn_timeout(state: &AppState, requested: Option<u64>) -> u64 {
    let config_default = state.engine.get_config().await.multiwfn_timeout_secs;
    resolve_timeout_value(requested, config_default)
}
