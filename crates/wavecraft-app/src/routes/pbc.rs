use axum::{http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use std::path::PathBuf;

use crate::security::strip_matching_outer_quotes;

#[derive(Debug, Deserialize)]
pub(crate) struct PbcSupercellRequest {
    atoms: Vec<wavecraft_core::Atom3D>,
    unit_cell: wavecraft_core::UnitCell,
    na: usize,
    nb: usize,
    nc: usize,
}

pub(crate) async fn pbc_supercell_handler(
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
pub(crate) struct PbcParseElectronicRequest {
    file_path: String,
    kind: Option<String>,
    fermi_ev: Option<f64>,
}

pub(crate) async fn pbc_parse_electronic_handler(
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
