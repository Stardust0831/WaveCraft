use axum::{
    extract::State,
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use wavecraft_core::config::WaveCraftConfig;

use crate::state::{ApiError, AppState};

pub(crate) fn discover_sobko_chunks_path(custom_path: Option<&str>) -> Option<PathBuf> {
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
pub(crate) struct SobkoSearchReq {
    query: String,
    top_k: Option<usize>,
    chunks_path: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct SobkoSnippet {
    pub(crate) chunk_id: String,
    pub(crate) title: String,
    pub(crate) text: String,
    pub(crate) canonical_url: Option<String>,
}

pub(crate) struct MultiwfnManualEntry {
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

pub(crate) fn search_builtin_manual_snippets(query: &str, top_k: usize) -> Vec<SobkoSnippet> {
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

pub(crate) async fn manual_info_handler(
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

pub(crate) async fn sobko_search_handler(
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
