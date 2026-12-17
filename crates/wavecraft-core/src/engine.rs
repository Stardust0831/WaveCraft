use chrono::Utc;
use encoding_rs::GBK;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::commands::CommandGenerator;
use crate::config::WaveCraftConfig;
use crate::cube::CubeData;
use crate::parser::{
    compute_bonds, compute_formula, enrich_homo_lumo, parse_orbitals, parse_wfn_info,
    parse_xyz_text, quick_inspect_file, Atom3D, BondLink, OrbitalInfo, WavefunctionSummary,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatus {
    Running,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskRecord {
    pub id: String,
    pub name: String,
    pub input_file: String,
    pub commands: Vec<String>,
    pub status: TaskStatus,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub duration_ms: Option<u128>,
    pub error: Option<String>,
    pub generated_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalculationResult {
    pub task_id: String,
    pub duration_ms: u128,
    pub stdout: String,
    pub stderr: String,
    pub run_dir: String,
    pub generated_files: Vec<String>,
    pub cube_id: Option<String>,
    pub cube_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_cube_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_cube_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoleculeInspection {
    pub file_path: String,
    pub file_name: String,
    pub extension: String,
    pub file_size: u64,
    pub atoms: Vec<Atom3D>,
    pub bonds: Vec<BondLink>,
    pub summary: WavefunctionSummary,
    pub orbitals: Vec<OrbitalInfo>,
    pub raw_output: String,
}

pub struct MultiwfnEngine {
    pub config: RwLock<WaveCraftConfig>,
    pub tasks: RwLock<Vec<TaskRecord>>,
    pub cube_cache: RwLock<HashMap<String, Arc<CubeData>>>,
}

fn strip_matching_quotes(s: &str) -> &str {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].trim()
    } else {
        t
    }
}

impl MultiwfnEngine {
    pub fn new(config: WaveCraftConfig) -> Self {
        Self {
            config: RwLock::new(config),
            tasks: RwLock::new(Vec::new()),
            cube_cache: RwLock::new(HashMap::new()),
        }
    }

    pub async fn get_config(&self) -> WaveCraftConfig {
        self.config.read().await.clone()
    }

    pub async fn update_config(&self, mut new_cfg: WaveCraftConfig) -> Result<WaveCraftConfig, String> {
        if new_cfg.work_dir_root.trim().is_empty() {
            new_cfg.work_dir_root = WaveCraftConfig::default_work_dir_root();
        }
        let _ = fs::create_dir_all(&new_cfg.work_dir_root);
        new_cfg.save()?;
        let mut guard = self.config.write().await;
        *guard = new_cfg.clone();
        Ok(new_cfg)
    }

    pub async fn list_tasks(&self) -> Vec<TaskRecord> {
        self.tasks.read().await.clone()
    }

    pub async fn clear_tasks(&self) {
        self.tasks.write().await.clear();
    }

    pub async fn cache_cube(&self, cube_id: String, cube: CubeData) -> Arc<CubeData> {
        let arc = Arc::new(cube);
        let mut cache = self.cube_cache.write().await;
        if cache.len() > 24 {
            if let Some(oldest_key) = cache.keys().next().cloned() {
                cache.remove(&oldest_key);
            }
        }
        cache.insert(cube_id, arc.clone());
        arc
    }

    pub async fn get_cached_cube(&self, cube_id: &str) -> Option<Arc<CubeData>> {
        self.cube_cache.read().await.get(cube_id).cloned()
    }

    pub async fn inspect_molecule(&self, file_path: &str) -> Result<MoleculeInspection, String> {
        let clean_path = strip_matching_quotes(file_path);
        let clean_path = clean_path.strip_prefix(r"\\?\").unwrap_or(clean_path);
        let path = Path::new(clean_path);
        if !path.exists() {
            return Err(format!("文件不存在: {clean_path}"));
        }

        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(clean_path)
            .to_string();
        let extension = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let file_size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        if file_size == 0 {
            return Err(format!("文件为空 (0 字节)，无法解析: {file_name}"));
        }

        let (mut atoms, mut summary, mut orbitals) = quick_inspect_file(path);
        let mut raw_output = String::new();

        let mut multiwfn_err: Option<String> = None;
        let mut orca_conv_err: Option<String> = None;
        let mut effective_path_buf = PathBuf::from(clean_path);
        let mut effective_ext = extension.clone();

        // Strategy 1 & 2: Auto-convert ORCA .gbw (via multi-version orca_2mkl) or ORCA .json
        // (via orca_2json -> orca_2mkl) into an isolated ASCII-safe .molden.input so users
        // don't need manual settings.ini edits and multi-ORCA machines auto-select the right version.
        if extension == "gbw" {
            let cfg_snap = self.config.read().await.clone();
            match convert_orca_gbw_to_molden(
                path,
                &cfg_snap.work_dir_root,
                cfg_snap.multiwfn_path.as_deref(),
            )
            .await
            {
                Ok(molden_path) => {
                    effective_path_buf = molden_path;
                    effective_ext = "molden".to_string();
                }
                Err(gbw_e) => {
                    // Fallback: check if a sibling <stem>.json (from orca_2json) sits next to the .gbw
                    let sibling_json = path.with_extension("json");
                    if sibling_json.is_file() && looks_like_orca_json(&sibling_json) {
                        match convert_orca_json_to_molden(
                            &sibling_json,
                            &cfg_snap.work_dir_root,
                            cfg_snap.multiwfn_path.as_deref(),
                        )
                        .await
                        {
                            Ok(molden_path) => {
                                effective_path_buf = molden_path;
                                effective_ext = "molden".to_string();
                            }
                            Err(json_e) => {
                                orca_conv_err = Some(format!("{gbw_e}; 同目录 .json 中转也失败: {json_e}"));
                            }
                        }
                    } else {
                        orca_conv_err = Some(gbw_e);
                    }
                }
            }
        } else if extension == "json" && looks_like_orca_json(path) {
            let cfg_snap = self.config.read().await.clone();
            match convert_orca_json_to_molden(
                path,
                &cfg_snap.work_dir_root,
                cfg_snap.multiwfn_path.as_deref(),
            )
            .await
            {
                Ok(molden_path) => {
                    effective_path_buf = molden_path;
                    effective_ext = "molden".to_string();
                }
                Err(json_e) => {
                    return Err(format!(
                        "无法通过本机 orca_2json + orca_2mkl 解析 ORCA 波函数 JSON ({file_name})。请确认本机已安装 ORCA 并将 orca_2json / orca_2mkl 加入 PATH（或在 Multiwfn settings.ini 配置 orca_2mklpath=）。详情: {json_e}"
                    ));
                }
            }
        }

        let effective_path_str = effective_path_buf.to_string_lossy().to_string();

        // For all supported quantum formats, call Multiwfn to enrich orbitals, properties & geometry
        let is_wfn_binary_or_rich = matches!(
            effective_ext.as_str(),
            "fch"
                | "fchk"
                | "wfn"
                | "wfx"
                | "mwfn"
                | "molden"
                | "gbw"
                | "chk"
                | "pdb"
                | "xyz"
                | "gjf"
                | "com"
                | "out"
                | "log"
                | "cub"
                | "cube"
        );
        if is_wfn_binary_or_rich {
            match self
                .run_multiwfn(
                    &effective_path_str,
                    &CommandGenerator::wfn_inspect_and_xyz(),
                    &format!("解析波函数: {file_name}"),
                    60,
                )
                .await
            {
                Ok(res) => {
                    raw_output = res.stdout.clone();
                    let parsed_summary = parse_wfn_info(&res.stdout);
                    merge_summary(&mut summary, parsed_summary);

                    let parsed_orbitals = parse_orbitals(&res.stdout);
                    if !parsed_orbitals.is_empty() {
                        orbitals = parsed_orbitals;
                        enrich_homo_lumo(&mut summary, &orbitals);
                    }

                    let xyz_path = Path::new(&res.run_dir).join("wavecraft_geom.xyz");
                    if xyz_path.exists() {
                        if let Ok(xyz_content) = fs::read_to_string(&xyz_path) {
                            let parsed_atoms = parse_xyz_text(&xyz_content);
                            if !parsed_atoms.is_empty() {
                                atoms = parsed_atoms;
                            }
                        }
                    }
                }
                Err(e) => {
                    multiwfn_err = Some(e);
                }
            }
        }

        if summary.formula.is_none() && !atoms.is_empty() {
            summary.formula = Some(compute_formula(&atoms));
        }
        if summary.num_atoms.is_none() && !atoms.is_empty() {
            summary.num_atoms = Some(atoms.len());
        }

        let has_valid_data = !atoms.is_empty()
            || !orbitals.is_empty()
            || summary.num_atoms.unwrap_or(0) > 0
            || summary.num_electrons.is_some()
            || summary.total_energy_hartree.is_some();
        if !has_valid_data {
            if extension == "gbw" {
                let detail = match (orca_conv_err.as_deref(), multiwfn_err.as_deref()) {
                    (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => format!("{a} | Multiwfn: {b}"),
                    (Some(a), _) if !a.is_empty() => a.to_string(),
                    (_, Some(b)) => b.to_string(),
                    _ => String::new(),
                };
                let sibling_molden = [
                    path.with_extension("molden.input"),
                    path.with_extension("molden"),
                ]
                .into_iter()
                .find(|p| p.is_file());
                let sibling_hint = match sibling_molden {
                    Some(p) => format!(
                        " 检测到同目录已有 {}，可直接加载该文件。",
                        p.file_name().and_then(|s| s.to_str()).unwrap_or(".molden.input")
                    ),
                    None => String::new(),
                };
                let is_version_mismatch = detail.contains("TOrcaInfo")
                    || detail.contains("Data_size")
                    || detail.to_ascii_lowercase().contains("incompatible");
                let extra_guidance = if is_version_mismatch {
                    "检测到 ORCA 跨版本 .gbw 二进制结构不兼容（生成该文件的 ORCA 版本与本机 orca_2mkl 不一致）。建议：① 在原 ORCA 版本中运行 `orca_2mkl <basename> -molden` 生成通用的 .molden.input 再导入；② 或用原版本 `orca_2json` 先转为 .json，再在当前 ORCA 版本转回 .gbw（同时确认 settings.ini 中 orca_2mklpath= 路径正确）。"
                } else {
                    "请确认已在 Multiwfn 安装目录的 settings.ini 中正确配置 orca_2mklpath= 指向与该 .gbw 同版本的 ORCA orca_2mkl 可执行文件；若涉及不同 ORCA 版本间传输，可先用原版本 `orca_2mkl <basename> -molden` 转为 .molden.input，或通过 `orca_2json` 经 .json 格式中转。"
                };
                return Err(format!(
                    "无法通过 Multiwfn 读取 ORCA .gbw 文件 ({file_name})。{extra_guidance}{sibling_hint}{}",
                    if detail.is_empty() { String::new() } else { format!(" 详情: {detail}") }
                ));
            }
            if extension == "chk" {
                let detail = multiwfn_err.unwrap_or_default();
                return Err(format!(
                    "无法通过 Multiwfn 读取 Gaussian .chk 文件 ({file_name})。请确认已在 Multiwfn 安装目录的 settings.ini 中正确配置 formchkpath= 指向 formchk 可执行文件，或先用 formchk 转为 .fchk。{}",
                    if detail.is_empty() { String::new() } else { format!(" 详情: {detail}") }
                ));
            }
            return Err(format!(
                "无法解析有效分子结构或波函数数据: {file_name}（文件可能已损坏、为空或不是受支持的量子化学格式）"
            ));
        }

        {
            let mut cfg = self.config.write().await;
            cfg.add_recent_file(clean_path);
            let _ = cfg.save();
        }

        let bonds = compute_bonds(&atoms);

        Ok(MoleculeInspection {
            file_path: effective_path_str,
            file_name,
            extension,
            file_size,
            atoms,
            bonds,
            summary,
            orbitals,
            raw_output,
        })
    }

    pub async fn run_multiwfn(
        &self,
        input_file: &str,
        commands: &[String],
        task_name: &str,
        timeout_secs: u64,
    ) -> Result<CalculationResult, String> {
        let clean_input = strip_matching_quotes(input_file);
        let clean_input = clean_input.strip_prefix(r"\\?\").unwrap_or(clean_input);
        let cfg = self.config.read().await.clone();
        let mwfn_path = cfg
            .multiwfn_path
            .as_deref()
            .filter(|p| Path::new(p).exists())
            .ok_or_else(|| {
                "未找到 Multiwfn.exe，请在系统设置中配置正确路径或设置 Multiwfnpath 环境变量"
                    .to_string()
            })?;

        if !Path::new(clean_input).exists() {
            return Err(format!("输入文件不存在: {clean_input}"));
        }

        let task_id = Uuid::new_v4().to_string()[..8].to_string();
        let run_dir = PathBuf::from(&cfg.work_dir_root).join(format!("run_{task_id}"));
        fs::create_dir_all(&run_dir).map_err(|e| format!("无法创建计算工作目录: {e}"))?;

        // Copy Multiwfn settings.ini with isilent=1 so CLI runs never block on Dislin GUI popups
        if let Some(mwfn_parent) = Path::new(mwfn_path).parent() {
            let src_ini = mwfn_parent.join("settings.ini");
            if src_ini.exists() {
                if let Ok(ini_text) = fs::read_to_string(&src_ini) {
                    let silent_ini = ini_text.replace("isilent= 0", "isilent= 1");
                    let _ = fs::write(run_dir.join("settings.ini"), silent_ini);
                }
            }
        }

        let started_at = Utc::now().to_rfc3339();
        let task_record = TaskRecord {
            id: task_id.clone(),
            name: task_name.to_string(),
            input_file: clean_input.to_string(),
            commands: commands.to_vec(),
            status: TaskStatus::Running,
            started_at,
            completed_at: None,
            duration_ms: None,
            error: None,
            generated_files: Vec::new(),
        };
        {
            let mut list = self.tasks.write().await;
            list.insert(0, task_record);
            if list.len() > 100 {
                list.truncate(100);
            }
        }

        let start = Instant::now();
        let mut cmd = Command::new(mwfn_path);
        cmd.arg(clean_input)
            .current_dir(&run_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // Ensure Multiwfn locates settings.ini reliably on Linux/macOS/Windows
        if let Some(mwfn_parent) = Path::new(mwfn_path).parent() {
            cmd.env("Multiwfnpath", mwfn_parent);
        }

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            format!("启动 Multiwfn 进程失败: {e}")
        })?;

        let joined = format!("{}\n", commands.join("\n"));
        #[cfg(windows)]
        let stdin_bytes: Vec<u8> = {
            let (encoded, _, _) = GBK.encode(&joined);
            encoded.into_owned()
        };
        #[cfg(not(windows))]
        let stdin_bytes: Vec<u8> = joined.into_bytes();

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(&stdin_bytes).await;
            let _ = stdin.flush().await;
            drop(stdin);
        }

        let wait_res =
            tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
                .await;

        let duration_ms = start.elapsed().as_millis();

        let output = match wait_res {
            Ok(Ok(out)) => out,
            Ok(Err(e)) => {
                let err_msg = format!("等待 Multiwfn 进程失败: {e}");
                self.finish_task_failed(&task_id, duration_ms, &err_msg)
                    .await;
                return Err(err_msg);
            }
            Err(_) => {
                let err_msg = format!("Multiwfn 计算超时（超过 {timeout_secs} 秒）");
                self.finish_task_failed(&task_id, duration_ms, &err_msg)
                    .await;
                return Err(err_msg);
            }
        };

        let stdout = decode_process_bytes(&output.stdout);
        let stderr = decode_process_bytes(&output.stderr);

        let mut generated_files = Vec::new();
        let mut cube_path: Option<String> = None;
        let mut color_cube_path: Option<String> = None;
        if let Ok(entries) = fs::read_dir(&run_dir) {
            let mut cube_candidates: Vec<String> = Vec::new();
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let s = p.to_string_lossy().to_string();
                    let lower = s.to_lowercase();
                    if lower.ends_with(".cub") || lower.ends_with(".cube") {
                        if lower.contains("sl2r") || lower.contains("func1") || lower.contains("totesp") {
                            color_cube_path = Some(s.clone());
                        }
                        cube_candidates.push(s.clone());
                    }
                    generated_files.push(s);
                }
            }
            if !cube_candidates.is_empty() {
                let priority = |p: &str| -> u8 {
                    let name = Path::new(p)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if name.contains("dg_inter") {
                        0
                    } else if name.contains("func2") || name.contains("rdg") || name.contains("density") {
                        1
                    } else if name == "dg.cub" {
                        2
                    } else if name.contains("sl2r") || name.contains("func1") || name.contains("totesp") {
                        9
                    } else {
                        3
                    }
                };
                cube_candidates.sort_by_key(|p| priority(p));
                cube_path = cube_candidates.into_iter().next();
            }
        }

        if !output.status.success() {
            let code = output.status.code().unwrap_or(-1);
            // Multiwfn exits with code 24 (forrtl end-of-file) after cleanly exporting
            // output.txt / .cub in IGM/IGMH workflows (EXPERIENCE E12).
            if !(code == 24 && !generated_files.is_empty()) {
                let tail: String = stdout
                    .lines()
                    .rev()
                    .take(15)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                let err_msg = format!("Multiwfn 非零退出码 ({code}): {stderr}\n{tail}");
                self.finish_task_failed(&task_id, duration_ms, &err_msg)
                    .await;
                return Err(err_msg);
            }
        }

        let mut cube_id: Option<String> = None;
        if let Some(ref cpath) = cube_path {
            if let Ok(cube) = CubeData::from_file(cpath) {
                let cid = format!("cube_{task_id}");
                self.cache_cube(cid.clone(), cube).await;
                cube_id = Some(cid);
            }
        }

        let mut color_cube_id: Option<String> = None;
        if let Some(ref ccpath) = color_cube_path {
            if let Ok(ccube) = CubeData::from_file(ccpath) {
                let ccid = format!("color_{task_id}");
                self.cache_cube(ccid.clone(), ccube).await;
                color_cube_id = Some(ccid);
            }
        }

        self.finish_task_ok(&task_id, duration_ms, generated_files.clone())
            .await;

        Ok(CalculationResult {
            task_id,
            duration_ms,
            stdout,
            stderr,
            run_dir: run_dir.to_string_lossy().to_string(),
            generated_files,
            cube_id,
            cube_path,
            color_cube_id,
            color_cube_path,
        })
    }

    async fn finish_task_ok(&self, task_id: &str, duration_ms: u128, files: Vec<String>) {
        let mut list = self.tasks.write().await;
        if let Some(t) = list.iter_mut().find(|x| x.id == task_id) {
            t.status = TaskStatus::Completed;
            t.completed_at = Some(Utc::now().to_rfc3339());
            t.duration_ms = Some(duration_ms);
            t.generated_files = files;
        }
    }

    async fn finish_task_failed(&self, task_id: &str, duration_ms: u128, err: &str) {
        let mut list = self.tasks.write().await;
        if let Some(t) = list.iter_mut().find(|x| x.id == task_id) {
            t.status = TaskStatus::Failed;
            t.completed_at = Some(Utc::now().to_rfc3339());
            t.duration_ms = Some(duration_ms);
            t.error = Some(err.to_string());
        }
    }
}

fn decode_process_bytes(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        s.to_string()
    } else {
        let (cow, _, _) = GBK.decode(bytes);
        cow.into_owned()
    }
}

fn merge_summary(dst: &mut WavefunctionSummary, src: WavefunctionSummary) {
    if src.formula.is_some() {
        dst.formula = src.formula;
    }
    if src.total_energy_hartree.is_some() {
        dst.total_energy_hartree = src.total_energy_hartree;
    }
    if src.virial_ratio.is_some() {
        dst.virial_ratio = src.virial_ratio;
    }
    if src.num_electrons.is_some() {
        dst.num_electrons = src.num_electrons;
    }
    if src.alpha_electrons.is_some() {
        dst.alpha_electrons = src.alpha_electrons;
    }
    if src.beta_electrons.is_some() {
        dst.beta_electrons = src.beta_electrons;
    }
    if src.num_basis_functions.is_some() {
        dst.num_basis_functions = src.num_basis_functions;
    }
    if src.num_gtfs.is_some() {
        dst.num_gtfs = src.num_gtfs;
    }
    if src.num_atoms.is_some() {
        dst.num_atoms = src.num_atoms;
    }
    if src.net_charge.is_some() {
        dst.net_charge = src.net_charge;
    }
    if src.multiplicity.is_some() {
        dst.multiplicity = src.multiplicity;
    }
    if src.molecular_weight.is_some() {
        dst.molecular_weight = src.molecular_weight;
    }
    if src.point_group.is_some() {
        dst.point_group = src.point_group;
    }
    if src.wavefunction_type.is_some() {
        dst.wavefunction_type = src.wavefunction_type;
    }
    if src.occ_start.is_some() {
        dst.occ_start = src.occ_start;
    }
    if src.occ_end.is_some() {
        dst.occ_end = src.occ_end;
    }
    if src.title.is_some() {
        dst.title = src.title;
    }
    if src.is_unrestricted.is_some() {
        dst.is_unrestricted = src.is_unrestricted;
    }
    if src.core_electrons.is_some() {
        dst.core_electrons = src.core_electrons;
    }
}

/// Quickly check whether a `.json` file looks like an ORCA wavefunction JSON produced by `orca_2json`.
fn looks_like_orca_json(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut buf = vec![0u8; 8192];
    let n = f.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return false;
    }
    let head = String::from_utf8_lossy(&buf[..n]);
    head.contains("\"Molecule\"")
        && (head.contains("\"MolecularOrbitals\"")
            || head.contains("\"Atoms\"")
            || head.contains("\"CoordinateUnits\""))
}

/// Extract `orca_2mklpath=` from Multiwfn's `settings.ini` if present.
fn read_orca_2mkl_from_settings_ini(multiwfn_path: Option<&str>) -> Option<PathBuf> {
    let mwfn = multiwfn_path?;
    let ini = Path::new(mwfn).parent()?.join("settings.ini");
    let content = fs::read_to_string(ini).ok()?;
    for line in content.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("orca_2mklpath=") {
            let raw_val = &trimmed[trimmed.len() - rest.len()..];
            let val = raw_val
                .split("//")
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            if !val.is_empty() {
                let p = PathBuf::from(val);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// Discover all locally installed ORCA utility binaries (`orca_2mkl` or `orca_2json`) across
/// Multiwfn's `settings.ini` (+ sibling ORCA version folders), `ORCA_HOME`/`ORCA_DIR`, `PATH`,
/// and standard system roots — zero personal hardcoded paths.
pub(crate) fn discover_orca_tool_candidates(
    tool_stem: &str,
    multiwfn_path: Option<&str>,
) -> Vec<PathBuf> {
    let exe_name = if cfg!(windows) {
        format!("{tool_stem}.exe")
    } else {
        tool_stem.to_string()
    };
    let mut found: Vec<PathBuf> = Vec::new();
    let mut seen: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();

    fn push_if_file(
        cand: PathBuf,
        found: &mut Vec<PathBuf>,
        seen: &mut std::collections::HashSet<PathBuf>,
    ) {
        if cand.is_file() {
            let key = fs::canonicalize(&cand).unwrap_or_else(|_| cand.clone());
            if seen.insert(key) {
                found.push(cand);
            }
        }
    }

    fn scan_orca_parent(
        orca_dir: &Path,
        exe_name: &str,
        found: &mut Vec<PathBuf>,
        seen: &mut std::collections::HashSet<PathBuf>,
    ) {
        if let Some(parent) = orca_dir.parent() {
            if let Ok(rd) = fs::read_dir(parent) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                        if name.contains("orca") {
                            push_if_file(p.join(exe_name), found, seen);
                        }
                    }
                }
            }
        }
    }

    // 1. Multiwfn settings.ini `orca_2mklpath=` + sibling ORCA versions
    if let Some(ini_mkl) = read_orca_2mkl_from_settings_ini(multiwfn_path) {
        if tool_stem == "orca_2mkl" {
            push_if_file(ini_mkl.clone(), &mut found, &mut seen);
        } else if let Some(dir) = ini_mkl.parent() {
            push_if_file(dir.join(&exe_name), &mut found, &mut seen);
        }
        if let Some(dir) = ini_mkl.parent() {
            scan_orca_parent(dir, &exe_name, &mut found, &mut seen);
        }
    }

    // 2. ORCA_HOME / ORCA_DIR env vars
    for env_key in ["ORCA_HOME", "ORCA_DIR"] {
        if let Some(val) = std::env::var_os(env_key) {
            let dir = PathBuf::from(val);
            push_if_file(dir.join(&exe_name), &mut found, &mut seen);
            scan_orca_parent(&dir, &exe_name, &mut found, &mut seen);
        }
    }

    // 3. All matching directories in PATH (+ sibling ORCA versions next to them)
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            let cand = dir.join(&exe_name);
            if cand.is_file() {
                push_if_file(cand, &mut found, &mut seen);
                scan_orca_parent(&dir, &exe_name, &mut found, &mut seen);
            }
        }
    }

    // 4. Generic OS install roots via env vars (zero hardcoded drive letters)
    let mut generic_roots: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            generic_roots.push(PathBuf::from(pf));
        }
    } else {
        generic_roots.push(PathBuf::from("/opt"));
        generic_roots.push(PathBuf::from("/usr/local"));
        generic_roots.push(PathBuf::from("/usr/bin"));
    }
    for rp in generic_roots {
        if rp.is_dir() {
            push_if_file(rp.join(&exe_name), &mut found, &mut seen);
            if let Ok(rd) = fs::read_dir(&rp) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir()
                        && entry
                            .file_name()
                            .to_string_lossy()
                            .to_ascii_lowercase()
                            .contains("orca")
                    {
                        push_if_file(p.join(&exe_name), &mut found, &mut seen);
                    }
                }
            }
        }
    }

    found
}

async fn run_orca_cli(bin: &Path, args: &[&str], cwd: &Path, timeout_secs: u64) -> Result<String, String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("启动 {} 失败: {e}", bin.display()))?;
    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
        .await
        .map_err(|_| format!("{} 执行超时 ({timeout_secs}s)", bin.display()))?
        .map_err(|e| format!("等待 {} 输出失败: {e}", bin.display()))?;

    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    if output.status.success() {
        Ok(combined)
    } else {
        let snippet: String = combined
            .lines()
            .filter(|l| !l.trim().is_empty())
            .rev()
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        Err(format!(
            "{} 失败 (exit={:?}): {}",
            bin.file_name().and_then(|s| s.to_str()).unwrap_or("orca_tool"),
            output.status.code(),
            snippet
        ))
    }
}

/// Convert an ORCA `.gbw` file to `.molden.input` inside an isolated ASCII-safe workspace directory,
/// automatically trying every locally installed ORCA version's `orca_2mkl`.
async fn convert_orca_gbw_to_molden(
    gbw_path: &Path,
    work_dir_root: &str,
    multiwfn_path: Option<&str>,
) -> Result<PathBuf, String> {
    let candidates = discover_orca_tool_candidates("orca_2mkl", multiwfn_path);
    if candidates.is_empty() {
        return Err("本机未探测到任何 orca_2mkl 可执行文件".to_string());
    }

    let conv_dir = PathBuf::from(work_dir_root)
        .join("orca_converted")
        .join(format!("gbw_{}", &Uuid::new_v4().simple().to_string()[..8]));
    fs::create_dir_all(&conv_dir).map_err(|e| format!("创建 ORCA 转换目录失败: {e}"))?;
    let staged_gbw = conv_dir.join("wavecraft_orca.gbw");
    fs::copy(gbw_path, &staged_gbw).map_err(|e| format!("复制 .gbw 到临时目录失败: {e}"))?;

    let mut errors = Vec::new();
    for mkl_bin in &candidates {
        let out_molden = conv_dir.join("wavecraft_orca.molden.input");
        let _ = fs::remove_file(&out_molden);
        match run_orca_cli(mkl_bin, &["wavecraft_orca", "-molden"], &conv_dir, 45).await {
            Ok(_) if out_molden.is_file() && fs::metadata(&out_molden).map(|m| m.len()).unwrap_or(0) > 64 => {
                let _ = fs::remove_file(&staged_gbw);
                return Ok(out_molden);
            }
            Ok(out) => {
                errors.push(format!(
                    "{} 未生成有效 .molden.input ({})",
                    mkl_bin.display(),
                    out.lines().last().unwrap_or("").trim()
                ));
            }
            Err(e) => {
                errors.push(e);
            }
        }
    }
    let _ = fs::remove_dir_all(&conv_dir);
    Err(errors.join(" ; "))
}

/// Convert a cross-version ORCA `.json` (exported via `orca_2json`) into `.molden.input`
/// by invoking local `orca_2json <base> -gbw` followed by matching `orca_2mkl <base> -molden`.
async fn convert_orca_json_to_molden(
    json_path: &Path,
    work_dir_root: &str,
    multiwfn_path: Option<&str>,
) -> Result<PathBuf, String> {
    let json_bins = discover_orca_tool_candidates("orca_2json", multiwfn_path);
    if json_bins.is_empty() {
        return Err("本机未探测到 orca_2json 可执行文件".to_string());
    }

    let conv_dir = PathBuf::from(work_dir_root)
        .join("orca_converted")
        .join(format!("json_{}", &Uuid::new_v4().simple().to_string()[..8]));
    fs::create_dir_all(&conv_dir).map_err(|e| format!("创建 ORCA JSON 转换目录失败: {e}"))?;
    let staged_json = conv_dir.join("wavecraft_orca.json");
    fs::copy(json_path, &staged_json).map_err(|e| format!("复制 .json 到临时目录失败: {e}"))?;

    let mkl_name = if cfg!(windows) { "orca_2mkl.exe" } else { "orca_2mkl" };
    let mut errors = Vec::new();
    for jbin in &json_bins {
        let out_gbw_copy = conv_dir.join("wavecraft_orca_copy.gbw");
        let out_gbw_plain = conv_dir.join("wavecraft_orca.gbw");
        let _ = fs::remove_file(&out_gbw_copy);
        let _ = fs::remove_file(&out_gbw_plain);

        if let Err(e) = run_orca_cli(jbin, &["wavecraft_orca.json", "-gbw"], &conv_dir, 45).await {
            errors.push(e);
            continue;
        }
        let (gbw_stem, generated_gbw) = if out_gbw_copy.is_file() {
            ("wavecraft_orca_copy", out_gbw_copy)
        } else if out_gbw_plain.is_file() {
            ("wavecraft_orca", out_gbw_plain)
        } else {
            errors.push(format!("{} 未生成 .gbw 文件", jbin.display()));
            continue;
        };
        let out_molden = conv_dir.join(format!("{gbw_stem}.molden.input"));
        let _ = fs::remove_file(&out_molden);

        // Prefer the matching orca_2mkl in the exact same ORCA directory!
        let sibling_mkl = jbin.parent().map(|d| d.join(mkl_name)).filter(|p| p.is_file());
        let mkl_bin = sibling_mkl
            .or_else(|| discover_orca_tool_candidates("orca_2mkl", multiwfn_path).into_iter().next());
        let Some(mkl_bin) = mkl_bin else {
            errors.push("已生成 .gbw 但未找到配套 orca_2mkl".to_string());
            continue;
        };
        match run_orca_cli(&mkl_bin, &[gbw_stem, "-molden"], &conv_dir, 45).await {
            Ok(_) if out_molden.is_file() && fs::metadata(&out_molden).map(|m| m.len()).unwrap_or(0) > 64 => {
                let _ = fs::remove_file(&staged_json);
                let _ = fs::remove_file(&generated_gbw);
                return Ok(out_molden);
            }
            Ok(_) => errors.push("orca_2mkl 未输出有效 .molden.input".to_string()),
            Err(e) => errors.push(e),
        }
    }
    let _ = fs::remove_dir_all(&conv_dir);
    Err(errors.join(" ; "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_real_multiwfn_ch3cl_pipeline() {
        let Ok(example_path_owned) = std::env::var("WAVECRAFT_TEST_FCHK") else {
            return;
        };
        let Ok(mwfn_path) = std::env::var("MULTIWFN_EXE") else {
            return;
        };
        let example_path = example_path_owned.as_str();
        if !Path::new(example_path).exists() || !Path::new(&mwfn_path).exists() {
            return;
        }
        let cfg = WaveCraftConfig {
            multiwfn_path: Some(mwfn_path),
            ..Default::default()
        };
        let engine = MultiwfnEngine::new(cfg);

        let insp = engine
            .inspect_molecule(example_path)
            .await
            .expect("inspect CH3Cl.fchk should succeed");
        assert_eq!(insp.atoms.len(), 5);
        assert_eq!(insp.bonds.len(), 4);
        assert_eq!(insp.orbitals.len(), 40);
        assert!(insp.summary.homo_lumo_gap_ev.is_some());

        let chg_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::charge_commands("ADCH").unwrap(),
                "test_adch",
                60,
            )
            .await
            .expect("ADCH charge calculation should succeed");
        let chg_file = chg_res
            .generated_files
            .iter()
            .find(|f| f.to_lowercase().ends_with(".chg"))
            .expect("ADCH should write .chg file");
        let charges = crate::parser::parse_chg_file(&fs::read_to_string(chg_file).unwrap());
        assert_eq!(charges.len(), 5);

        let orb_comp_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::orbital_composition_commands(13, "Hirshfeld"),
                "test_hirshfeld_orb_comp",
                60,
            )
            .await
            .expect("Hirshfeld orbital composition should succeed");
        let comps = crate::parser::parse_orbital_composition(&orb_comp_res.stdout);
        assert_eq!(comps.len(), 5);

        let aim_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::aim_topology_commands(),
                "test_aim",
                60,
            )
            .await
            .expect("AIM topology should succeed");
        let cps_file = aim_res
            .generated_files
            .iter()
            .find(|f| f.to_lowercase().ends_with("cps.txt"))
            .expect("AIM should produce CPs.txt");
        let cps = crate::parser::parse_critical_points(
            &aim_res.stdout,
            Some(&fs::read_to_string(cps_file).unwrap()),
            None,
        );
        assert!(cps.len() >= 5);

        let nci_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::weak_interaction_commands("NCI", "Coarse", "scatter", None),
                "test_nci_scatter",
                60,
            )
            .await
            .expect("NCI scatter should succeed");
        let nci_file = nci_res
            .generated_files
            .iter()
            .find(|f| f.to_lowercase().ends_with("output.txt"))
            .expect("NCI should produce output.txt");
        let nci_pts = crate::parser::parse_nci_points(&fs::read_to_string(nci_file).unwrap(), 1000);
        assert!(!nci_pts.is_empty());

        for method in ["IGM", "mIGM"] {
            let igm_res = engine
                .run_multiwfn(
                    example_path,
                    &CommandGenerator::weak_interaction_commands_for_wfn(
                        method,
                        "Coarse",
                        "both",
                        Some("1-2"),
                        true,
                    ),
                    &format!("test_{method}_wfn"),
                    60,
                )
                .await
                .unwrap_or_else(|e| panic!("{method} on CH3Cl.fchk should succeed: {e}"));
            let igm_out = igm_res
                .generated_files
                .iter()
                .find(|f| f.to_lowercase().ends_with("output.txt"))
                .unwrap_or_else(|| panic!("{method} should produce output.txt"));
            let igm_pts = crate::parser::parse_nci_points(&fs::read_to_string(igm_out).unwrap(), 1000);
            assert!(
                !igm_pts.is_empty(),
                "{method} scatter_points must not be empty on wavefunction files"
            );
            assert!(
                igm_res.cube_id.is_some(),
                "{method} must produce dg_inter/dg cube"
            );
            assert!(
                igm_res.color_cube_id.is_some(),
                "{method} must produce sl2r color cube"
            );
        }

        let (exp_cmds, exp_name) = CommandGenerator::export_commands("xyz").unwrap();
        let exp_res = engine
            .run_multiwfn(example_path, &exp_cmds, "test_export_xyz", 60)
            .await
            .expect("Export xyz should succeed");
        assert!(Path::new(&exp_res.run_dir).join(exp_name).exists());

        if let Some(ex_dir) = engine.get_config().await.examples_dir {
            let uv_file = Path::new(&ex_dir).join("spectra").join("indigo_TD-B3LYP_water.out");
            if uv_file.exists() {
                let peaks = crate::parser::parse_spectrum_peaks(
                    &fs::read_to_string(&uv_file).unwrap(),
                    "UV-Vis",
                );
                assert!(!peaks.is_empty());
                let curve = crate::parser::build_spectrum_curve(&peaks, "UV-Vis", 20.0, "Gaussian", 200);
                assert_eq!(curve.x_values.len(), 200);
            }

            let ir_file = Path::new(&ex_dir).join("spectra").join("NH3BF3_freq.out");
            if ir_file.exists() {
                let peaks = crate::parser::parse_spectrum_peaks(
                    &fs::read_to_string(&ir_file).unwrap(),
                    "IR",
                );
                assert!(!peaks.is_empty());
                let curve = crate::parser::build_spectrum_curve(&peaks, "IR", 25.0, "Gaussian", 200);
                assert_eq!(curve.x_values.len(), 200);
            }
        }

        let dos_curve = crate::parser::build_dos_curve(&insp.orbitals, 0.6, "Gaussian", 250);
        assert_eq!(dos_curve.points.len(), 250);
        assert!(dos_curve.gap_ev.is_some());

        let examples = engine.get_config().await.list_example_files();
        assert!(
            examples.iter().any(|e| e.name == "NH3BF3_freq.out"),
            "NH3BF3_freq.out should be included in listed examples"
        );
        assert!(
            examples.iter().any(|e| e.name == "indigo_TD-B3LYP_water.out"),
            "indigo_TD-B3LYP_water.out should be included in listed examples"
        );

        // Verify new Line (Menu 3), Fuzzy (Menu 15), CDFT (Menu 22), Multipole (Menu 300-5), and full catalog
        let line_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::line_commands("density", 1, 5).unwrap(),
                "test_line",
                60,
            )
            .await
            .expect("Line profile should succeed");
        let line_file = line_res
            .generated_files
            .iter()
            .find(|f| f.to_lowercase().ends_with("line.txt"))
            .expect("Line should produce *line.txt");
        let line_pts = crate::parser::parse_line_txt(&fs::read_to_string(line_file).unwrap());
        assert!(!line_pts.is_empty());

        let fuzzy_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::fuzzy_commands("li_di"),
                "test_fuzzy",
                60,
            )
            .await
            .expect("Fuzzy LI/DI should succeed");
        let fuzzy = crate::parser::parse_fuzzy_lidi(&fuzzy_res.stdout);
        assert_eq!(fuzzy.li_entries.len(), 5);

        let cdft_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::cdft_commands("ow_fukui"),
                "test_cdft",
                60,
            )
            .await
            .expect("CDFT OW Fukui should succeed");
        assert!(!cdft_res.stdout.is_empty());

        let mp_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::multipole_commands(),
                "test_multipole",
                60,
            )
            .await
            .expect("Multipole should succeed");
        assert!(!mp_res.stdout.is_empty());

        let catalog = crate::menu_catalog::build_full_menu_catalog();
        assert!(catalog.len() >= 25, "Catalog should cover all major Multiwfn menus");

        let cube_res = engine
            .run_multiwfn(
                example_path,
                &CommandGenerator::realspace_cube_commands("density", "Coarse").unwrap(),
                "test_density_cube",
                60,
            )
            .await
            .expect("Density cube generation should succeed");
        let cid = cube_res.cube_id.expect("cube_id must be cached");
        let cube = engine.get_cached_cube(&cid).await.expect("cube in cache");
        let iso = cube.extract_dual_isosurface(0.05);
        assert!(iso.positive.triangle_count > 100);
    }

    #[tokio::test]
    async fn test_inspect_rejects_empty_and_corrupt_files_without_polluting_recent_files() {
        let tmp = std::env::temp_dir().join(format!("wc_inspect_guard_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&tmp).unwrap();
        let empty_f = tmp.join("empty.fchk");
        let corrupt_f = tmp.join("corrupt.fchk");
        fs::write(&empty_f, b"").unwrap();
        fs::write(&corrupt_f, [0x00u8, 0xFF, 0xFE, 0x01, 0x02, 0xAB, 0xCD]).unwrap();

        let cfg = WaveCraftConfig {
            multiwfn_path: None,
            examples_dir: None,
            work_dir_root: tmp.to_string_lossy().to_string(),
            recent_files: Vec::new(),
            ..WaveCraftConfig::default()
        };
        let engine = MultiwfnEngine::new(cfg);

        assert!(engine.inspect_molecule(empty_f.to_str().unwrap()).await.is_err());
        assert!(engine.inspect_molecule(corrupt_f.to_str().unwrap()).await.is_err());
        assert!(
            engine.get_config().await.recent_files.is_empty(),
            "Invalid files must not be recorded in recent_files"
        );

        // .gbw and .chk should fail with explicit settings.ini hints when Multiwfn/orca_2mkl/formchk is unavailable
        let gbw_f = tmp.join("orca_mol.gbw");
        let chk_f = tmp.join("gauss_mol.chk");
        fs::write(&gbw_f, b"ORCA_GBW_BINARY_PLACEHOLDER").unwrap();
        fs::write(&chk_f, b"GAUSSIAN_CHK_BINARY_PLACEHOLDER").unwrap();
        let gbw_err = engine.inspect_molecule(gbw_f.to_str().unwrap()).await.unwrap_err();
        let chk_err = engine.inspect_molecule(chk_f.to_str().unwrap()).await.unwrap_err();
        assert!(gbw_err.contains("orca_2mklpath="), "Unexpected .gbw error: {gbw_err}");
        assert!(chk_err.contains("formchkpath="), "Unexpected .chk error: {chk_err}");

        let orca_json_f = tmp.join("water_orca.json");
        let plain_json_f = tmp.join("config.json");
        fs::write(
            &orca_json_f,
            r#"{"Molecule":{"CoordinateUnits":"Bohrs","Atoms":[{"ElementLabel":"O"}],"MolecularOrbitals":{"MOs":[]}}}"#,
        )
        .unwrap();
        fs::write(&plain_json_f, r#"{"hello":"world"}"#).unwrap();
        assert!(looks_like_orca_json(&orca_json_f));
        assert!(!looks_like_orca_json(&plain_json_f));

        let _ = fs::remove_dir_all(&tmp);
    }
}
