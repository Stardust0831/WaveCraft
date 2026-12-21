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
    parse_xyz_text, quick_inspect_file, scan_format_markers, Atom3D, BondLink,
    FormatCapabilities, FormatMarkers, OrbitalInfo, WavefunctionSummary,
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
    #[serde(default)]
    pub capabilities: FormatCapabilities,
}

fn format_family_for(ext: &str) -> &'static str {
    match ext {
        "fch" | "fchk" => "Gaussian 格式化检查点波函数 (.fchk/.fch)",
        "wfn" => "Gaussian WFN 波函数 (.wfn)",
        "wfx" => "Extended Wavefunction 波函数 (.wfx)",
        "mwfn" => "Multiwfn 原生波函数 (.mwfn)",
        "molden" => "Molden 波函数 (.molden / .molden.input)",
        "gbw" => "ORCA 波函数 (.gbw)",
        "chk" => "Gaussian 检查点 (.chk)",
        "json" => "ORCA JSON 波函数 (.json)",
        "xyz" => "XYZ 几何坐标 (.xyz)",
        "pdb" => "PDB 结构文件 (.pdb)",
        "cif" => "CIF 晶体结构 (.cif)",
        "vasp" => "VASP 晶体结构 (POSCAR/CONTCAR)",
        "gjf" | "com" => "Gaussian 输入文件 (.gjf/.com)",
        "cub" | "cube" => "Gaussian cube 三维格点 (.cube)",
        "out" | "log" => "Gaussian / ORCA 文本输出日志 (.log/.out)",
        "mol" => "MDL Mol 结构文件 (.mol)",
        "cml" => "CML 结构文件 (.cml)",
        _ => "其他 / 未知格式",
    }
}

pub fn build_format_capabilities(
    source_ext: &str,
    effective_ext: &str,
    converted_from: Option<String>,
    summary: &WavefunctionSummary,
    orbitals: &[OrbitalInfo],
    atoms: &[Atom3D],
    markers: &FormatMarkers,
) -> FormatCapabilities {
    let wavefunction_exts = ["fch", "fchk", "wfn", "wfx", "mwfn", "molden"];
    let has_geometry = !atoms.is_empty() || summary.num_atoms.unwrap_or(0) > 0;
    let has_energy = summary.total_energy_hartree.is_some();
    let has_orbital_energies = !orbitals.is_empty();
    let has_homo_lumo =
        summary.homo_energy_ev.is_some() && summary.lumo_energy_ev.is_some();
    let has_wavefunction = wavefunction_exts.contains(&effective_ext)
        || (source_ext == "json" && converted_from.is_some());
    let has_vibrational_frequencies = markers.vibrational;
    let has_excited_states = markers.excited;
    let has_thermochemistry = markers.thermochemistry;

    let mut supported: Vec<String> = Vec::new();
    let mut limitations: Vec<String> = Vec::new();
    let mut remediation: Vec<String> = Vec::new();

    if has_geometry {
        supported.push("三维分子结构预览".to_string());
    }
    if has_energy {
        supported.push("电子能量".to_string());
    }
    if has_orbital_energies {
        supported.push("轨道能级 / TDOS / PDOS".to_string());
    }
    if has_homo_lumo {
        supported.push("HOMO-LUMO 能隙".to_string());
    }
    if has_wavefunction {
        supported.push("HOMO/LUMO 轨道与 NTO 等值面".to_string());
        supported.push("原子电荷 (Hirshfeld/ADCH/CM5/RESP)".to_string());
        supported.push("键级 (Mayer/Wiberg/Fuzzy/IBSI)".to_string());
        supported.push("ESP 表面 / AIM 拓扑".to_string());
        supported.push("弱相互作用 (IGMH/RDG/NCI)".to_string());
    }
    if has_vibrational_frequencies {
        supported.push("IR / Raman / VCD 振动光谱".to_string());
    }
    if has_excited_states {
        supported.push("UV-Vis / ECD 电子光谱".to_string());
    }
    if has_thermochemistry {
        supported.push("热化学修正 (ZPE / G / H / S)".to_string());
    }

    let wavefunction_note = if has_wavefunction {
        "包含完整波函数（基组与分子轨道系数），可供 Multiwfn 执行轨道等值面、电荷、键级、ESP、AIM、IGMH 等全部基于波函数的分析。".to_string()
    } else if has_orbital_energies && matches!(source_ext, "log" | "out") {
        "已从日志中解析出打印的轨道本征值，可用于 HOMO-LUMO 能隙、能级阶梯与 DOS/PDOS 展示；但轨道等值面、ESP、AIM、电荷、键级与 IGMH 等需要波函数系数的分析仍不可用。".to_string()
    } else {
        "当前文件不包含可由 Multiwfn 读取的波函数系数，仅能使用上方列出的项目。".to_string()
    };

    if !has_wavefunction {
        match source_ext {
            "log" | "out" => {
                limitations.push(
                    "文本日志不含基组与 MO 系数，无法计算轨道等值面、ESP、AIM、原子电荷、键级、IGMH/RESP 等基于波函数的分析。".to_string(),
                );
                remediation.push(
                    "Gaussian：在含 chk 的任务结束后运行 `formchk job.chk job.fchk`（或在 Multiwfn 的 settings.ini 配置 formchkpath=）；ORCA：运行 `orca_2mkl job -molden` 生成 job.molden.input。随后载入生成的 .fchk / .molden.input 即可解锁全部波函数分析。".to_string(),
                );
            }
            "cif" | "vasp" => {
                limitations.push(
                    "周期性晶体结构（含晶胞参数）：已支持 3D 晶胞框与结构预览；PBC 能带、态密度与周期性波函数分析正在本地开发中。".to_string(),
                );
            }
            "xyz" | "pdb" | "mol" | "cml" => {
                limitations.push(
                    "仅含原子坐标，不含电子结构/波函数，无法直接做轨道、电荷、能级、弱相互作用或光谱分析。".to_string(),
                );
                remediation.push(
                    "在 Gaussian（如 `#p B3LYP/def2SVP pop=full`）或 ORCA（`! B3LYP def2-SVP`）中对同一结构做单点计算，并保存 .fchk（formchk）或 .molden.input（orca_2mkl -molden）后载入。".to_string(),
                );
            }
            "gjf" | "com" => {
                limitations.push(
                    "仅为 Gaussian 输入文件，尚未运行计算，不含能量、轨道、频率或激发态数据。".to_string(),
                );
                remediation.push(
                    "用 Gaussian 运行该输入（按需加入 `freq` / `td`），保存 .chk 后执行 `formchk job.chk job.fchk` 再载入 WaveCraft。".to_string(),
                );
            }
            "cub" | "cube" => {
                limitations.push(
                    "仅含三维空间格点数据，不含分子轨道系数与基函数信息。".to_string(),
                );
                remediation.push(
                    "载入生成该 cube 的原始波函数文件（.fchk / .molden.input / .wfn）以进行轨道、电荷与弱相互作用分析。".to_string(),
                );
            }
            _ => {}
        }
    } else if !has_orbital_energies {
        limitations.push("已识别为波函数文件，但本次未能解析出分子轨道能量（可能尚未配置 Multiwfn 或文件结构异常）。请确认 Multiwfn 路径配置正确后重新加载，或检查文件是否完整。".to_string());
        remediation.push("在首页「Multiwfn 核心配置」中确认可执行文件路径有效，然后重新载入该波函数文件。".to_string());
    }
    if !has_vibrational_frequencies && matches!(source_ext, "log" | "out") {
        remediation.push("如需 IR/Raman 光谱，请在 Gaussian 输入中加入 `freq`（或 ORCA `! Freq`）并载入对应的 .log/.out 输出文件。".to_string());
    }
    if !has_excited_states && matches!(source_ext, "log" | "out") {
        remediation.push("如需 UV-Vis/ECD 光谱，请运行含 TD-DFT 的任务（Gaussian `# td` 或 ORCA `%tddft`）并载入其 .log/.out。".to_string());
    }

    FormatCapabilities {
        source_extension: source_ext.to_string(),
        format_family: format_family_for(if source_ext == "json" { effective_ext } else { source_ext }).to_string(),
        converted_from,
        has_geometry,
        has_energy,
        has_wavefunction,
        has_orbital_energies,
        has_homo_lumo,
        has_vibrational_frequencies,
        has_excited_states,
        has_thermochemistry,
        wavefunction_note,
        supported_analyses: supported,
        limitations,
        remediation,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MultiwfnVersionInfo {
    pub version: Option<String>,
    pub release_date: Option<String>,
    pub banner_line: Option<String>,
}

impl MultiwfnVersionInfo {
    /// Returns true when the detected Multiwfn version is `2026.12` or newer
    /// (supporting Menu 7 -> 27 HLY, 28 MMFF94, 29 AM1-BCC, 30 ABCG2).
    pub fn supports_2026_12_charges(&self) -> bool {
        let Some(ver) = self.version.as_deref() else {
            return false;
        };
        let parts: Vec<&str> = ver.trim().split('.').collect();
        if parts.len() >= 2 {
            if let (Ok(year), Ok(month)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
                if year >= 2026 {
                    return (year, month) >= (2026, 12);
                }
            }
        }
        false
    }

    pub fn display_label(&self) -> String {
        match (self.version.as_deref(), self.release_date.as_deref()) {
            (Some(v), Some(d)) if v != d => format!("{v} ({d})"),
            (Some(v), _) => v.to_string(),
            (None, Some(d)) => d.to_string(),
            (None, None) => "unknown".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelfTestCheck {
    pub id: String,
    pub name: String,
    pub passed: bool,
    pub duration_ms: u64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelfTestReport {
    pub ok: bool,
    pub multiwfn_version: MultiwfnVersionInfo,
    pub sample_file: String,
    pub passed: usize,
    pub total: usize,
    pub duration_ms: u64,
    pub checks: Vec<SelfTestCheck>,
}

#[derive(Debug, Clone)]
pub struct PromptStep {
    pub expect_any: Vec<String>,
    pub send: String,
    pub optional: bool,
    pub timeout_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveTaskProgress {
    pub task_id: String,
    pub name: String,
    pub input_file: String,
    pub started_at: String,
    pub elapsed_ms: u64,
    pub latest_line: String,
    pub progress_pct: Option<f32>,
    pub low_mem_retry: bool,
}

pub struct ActiveTaskSlot {
    pub progress: ActiveTaskProgress,
    pub started_instant: Instant,
    pub cancel_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedFileInfo {
    pub name: String,
    pub path: String,
    pub extension: String,
    pub size_bytes: u64,
    pub task_name: String,
    pub task_id: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub molecule_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InteractivePollResponse {
    pub session_id: String,
    pub alive: bool,
    pub exit_code: Option<i32>,
    pub chunk: String,
    pub next_cursor: usize,
    pub work_dir: String,
    pub input_file: String,
    pub command_history: Vec<String>,
    pub generated_files: Vec<GeneratedFileInfo>,
}

pub struct InteractiveBuffer {
    pub text: String,
    pub alive: bool,
    pub exit_code: Option<i32>,
    pub command_history: Vec<String>,
}

pub struct InteractiveSessionHandle {
    pub session_id: String,
    pub input_file: String,
    pub work_dir: PathBuf,
    pub stdin_tx: tokio::sync::mpsc::UnboundedSender<String>,
    pub kill_tx: Option<tokio::sync::oneshot::Sender<()>>,
    pub buffer: Arc<tokio::sync::Mutex<InteractiveBuffer>>,
}

pub struct MultiwfnEngine {
    pub config: RwLock<WaveCraftConfig>,
    pub tasks: RwLock<Vec<TaskRecord>>,
    pub cube_cache: RwLock<HashMap<String, Arc<CubeData>>>,
    pub version_cache: RwLock<Option<(String, MultiwfnVersionInfo)>>,
    pub active_runs: Arc<RwLock<HashMap<String, ActiveTaskSlot>>>,
    pub interactive_sessions: RwLock<HashMap<String, InteractiveSessionHandle>>,
}

/// RAII guard that guarantees an entry inserted into `active_runs` is removed even if
/// the owning request Future is cancelled/dropped mid-flight (e.g. browser reload or
/// client disconnect) or panics.
struct ActiveRunGuard {
    active_runs: Arc<RwLock<HashMap<String, ActiveTaskSlot>>>,
    task_id: String,
    cleared: bool,
}

impl ActiveRunGuard {
    fn new(active_runs: Arc<RwLock<HashMap<String, ActiveTaskSlot>>>, task_id: String) -> Self {
        Self {
            active_runs,
            task_id,
            cleared: false,
        }
    }

    async fn remove_now(&mut self) {
        if !self.cleared {
            self.cleared = true;
            self.active_runs.write().await.remove(&self.task_id);
        }
    }
}

impl Drop for ActiveRunGuard {
    fn drop(&mut self) {
        if !self.cleared {
            self.cleared = true;
            if let Ok(mut guard) = self.active_runs.try_write() {
                guard.remove(&self.task_id);
            } else if let Ok(handle) = tokio::runtime::Handle::try_current() {
                let map = Arc::clone(&self.active_runs);
                let id = std::mem::take(&mut self.task_id);
                handle.spawn(async move {
                    map.write().await.remove(&id);
                });
            }
        }
    }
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
            version_cache: RwLock::new(None),
            active_runs: Arc::new(RwLock::new(HashMap::new())),
            interactive_sessions: RwLock::new(HashMap::new()),
        }
    }

    pub async fn list_active_tasks(&self) -> Vec<ActiveTaskProgress> {
        let guard = self.active_runs.read().await;
        guard
            .values()
            .map(|slot| {
                let mut p = slot.progress.clone();
                p.elapsed_ms = slot.started_instant.elapsed().as_millis() as u64;
                p
            })
            .collect()
    }

    pub async fn cancel_active_task(&self, task_id: &str) -> bool {
        let mut guard = self.active_runs.write().await;
        if let Some(slot) = guard.get_mut(task_id) {
            if let Some(tx) = slot.cancel_tx.take() {
                let _ = tx.send(());
                return true;
            }
        }
        false
    }

    pub async fn register_task_artifact(&self, task_id: &str, file_path: String) {
        let mut list = self.tasks.write().await;
        if let Some(t) = list.iter_mut().find(|x| x.id == task_id) {
            if !t.generated_files.contains(&file_path) {
                t.generated_files.push(file_path);
            }
        }
    }

    pub async fn record_synthetic_task_artifact(
        &self,
        name: &str,
        input_file: &str,
        file_path: String,
    ) {
        let task_id = format!("art_{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = Utc::now().to_rfc3339();
        let rec = TaskRecord {
            id: task_id,
            name: name.to_string(),
            input_file: input_file.to_string(),
            commands: Vec::new(),
            status: TaskStatus::Completed,
            started_at: now.clone(),
            completed_at: Some(now),
            duration_ms: Some(0),
            error: None,
            generated_files: vec![file_path],
        };
        let mut list = self.tasks.write().await;
        list.insert(0, rec);
        if list.len() > 150 {
            list.truncate(150);
        }
    }

    pub async fn list_all_generated_files(&self) -> Vec<GeneratedFileInfo> {
        let mut out: Vec<GeneratedFileInfo> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let tasks_snap = self.tasks.read().await.clone();
        for t in tasks_snap {
            let mol_name = Path::new(&t.input_file)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            let ts = t.completed_at.clone().unwrap_or_else(|| t.started_at.clone());
            for f in &t.generated_files {
                let p = Path::new(f);
                if !p.is_file() || !seen.insert(f.clone()) {
                    continue;
                }
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(f)
                    .to_string();
                if name.eq_ignore_ascii_case("settings.ini") || name.eq_ignore_ascii_case("wavecraft_geom.xyz") {
                    continue;
                }
                let extension = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let size_bytes = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
                out.push(GeneratedFileInfo {
                    name,
                    path: f.clone(),
                    extension,
                    size_bytes,
                    task_name: t.name.clone(),
                    task_id: t.id.clone(),
                    created_at: ts.clone(),
                    molecule_name: mol_name.clone(),
                });
            }
        }
        let sessions_snap: Vec<(String, PathBuf, String)> = {
            let guard = self.interactive_sessions.read().await;
            guard
                .values()
                .map(|s| (s.session_id.clone(), s.work_dir.clone(), s.input_file.clone()))
                .collect()
        };
        for (sid, dir, inp) in sessions_snap {
            let mol_name = Path::new(&inp)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            for mut f in scan_workdir_files(&dir, "交互式 Multiwfn 终端", &sid) {
                if seen.insert(f.path.clone()) {
                    f.molecule_name = mol_name.clone();
                    out.push(f);
                }
            }
        }
        // Sort reverse-chronologically (newest first)
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| a.name.cmp(&b.name)));
        out
    }

    pub async fn start_interactive_session(
        &self,
        input_file: &str,
        initial_commands: &[String],
    ) -> Result<InteractivePollResponse, String> {
        use tokio::io::AsyncReadExt;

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

        // Stop existing old sessions if more than 3 are open to prevent zombie buildup
        {
            let mut sessions = self.interactive_sessions.write().await;
            if sessions.len() >= 3 {
                let oldest_keys: Vec<String> = sessions.keys().take(sessions.len() - 2).cloned().collect();
                for k in oldest_keys {
                    if let Some(mut old) = sessions.remove(&k) {
                        if let Some(tx) = old.kill_tx.take() {
                            let _ = tx.send(());
                        }
                    }
                }
            }
        }

        let session_id = format!("int_{}", &Uuid::new_v4().simple().to_string()[..8]);
        let work_dir = PathBuf::from(&cfg.work_dir_root).join(format!("run_{session_id}"));
        fs::create_dir_all(&work_dir).map_err(|e| format!("无法创建交互工作目录: {e}"))?;
        write_safe_settings_ini(
            mwfn_path,
            &work_dir,
            cfg.default_threads,
            false,
            false,
            &MultiwfnSettingsOverrides::default(),
        );

        let mut cmd = Command::new(mwfn_path);
        cmd.arg(clean_input)
            .current_dir(&work_dir)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(mwfn_parent) = Path::new(mwfn_path).parent() {
            cmd.env("Multiwfnpath", mwfn_parent);
        }
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 Multiwfn 交互终端失败: {e}"))?;
        let mut child_stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法连接 Multiwfn 标准输入".to_string())?;
        let mut child_stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法连接 Multiwfn 标准输出".to_string())?;
        let mut child_stderr = child.stderr.take();

        let (stdin_tx, mut stdin_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let (kill_tx, mut kill_rx) = tokio::sync::oneshot::channel::<()>();
        let buffer = Arc::new(tokio::sync::Mutex::new(InteractiveBuffer {
            text: String::new(),
            alive: true,
            exit_code: None,
            command_history: Vec::new(),
        }));

        // Reader task for stdout
        let buf_out = buffer.clone();
        tokio::spawn(async move {
            let mut chunk = [0u8; 4096];
            loop {
                match child_stdout.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let decoded = decode_process_bytes(&chunk[..n]);
                        let mut b = buf_out.lock().await;
                        b.text.push_str(&decoded);
                        if b.text.len() > 2 * 1024 * 1024 {
                            let trim_at = b.text.len() - 1024 * 1024;
                            let safe_at = b.text.ceil_char_boundary(trim_at);
                            b.text.drain(..safe_at);
                        }
                    }
                }
            }
        });

        // Reader task for stderr
        if let Some(mut se) = child_stderr.take() {
            let buf_err = buffer.clone();
            tokio::spawn(async move {
                let mut chunk = [0u8; 2048];
                loop {
                    match se.read(&mut chunk).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let decoded = decode_process_bytes(&chunk[..n]);
                            let mut b = buf_err.lock().await;
                            b.text.push_str(&decoded);
                        }
                    }
                }
            });
        }

        // Writer + lifecycle supervisor task
        let buf_life = buffer.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    maybe_line = stdin_rx.recv() => {
                        match maybe_line {
                            Some(line) => {
                                let payload = format!("{line}\n");
                                #[cfg(windows)]
                                let bytes: Vec<u8> = {
                                    let (enc, _, _) = GBK.encode(&payload);
                                    enc.into_owned()
                                };
                                #[cfg(not(windows))]
                                let bytes: Vec<u8> = payload.into_bytes();
                                if child_stdin.write_all(&bytes).await.is_err() {
                                    break;
                                }
                                let _ = child_stdin.flush().await;
                            }
                            None => break,
                        }
                    }
                    _ = &mut kill_rx => {
                        Self::terminate_child_tree(&mut child).await;
                        break;
                    }
                    status = child.wait() => {
                        let code = status.ok().and_then(|s| s.code());
                        let mut b = buf_life.lock().await;
                        b.alive = false;
                        b.exit_code = code;
                        return;
                    }
                }
            }
            let code = child.wait().await.ok().and_then(|s| s.code());
            let mut b = buf_life.lock().await;
            b.alive = false;
            b.exit_code = code;
        });

        // Feed optional template prefix commands (stripping trailing 'q' so session stays alive!)
        let mut prefix_cmds: Vec<String> = initial_commands.to_vec();
        while prefix_cmds
            .last()
            .is_some_and(|c| c.trim().eq_ignore_ascii_case("q") || c.trim().is_empty())
        {
            prefix_cmds.pop();
        }
        if !prefix_cmds.is_empty() {
            tokio::time::sleep(Duration::from_millis(350)).await;
            for line in &prefix_cmds {
                {
                    let mut b = buffer.lock().await;
                    b.command_history.push(line.clone());
                    b.text.push_str(&format!("\n>>> [模板注入] {line}\n"));
                }
                let _ = stdin_tx.send(line.clone());
                tokio::time::sleep(Duration::from_millis(180)).await;
            }
        } else {
            tokio::time::sleep(Duration::from_millis(280)).await;
        }

        let handle = InteractiveSessionHandle {
            session_id: session_id.clone(),
            input_file: clean_input.to_string(),
            work_dir: work_dir.clone(),
            stdin_tx,
            kill_tx: Some(kill_tx),
            buffer: buffer.clone(),
        };
        {
            let mut sessions = self.interactive_sessions.write().await;
            sessions.insert(session_id.clone(), handle);
        }

        self.poll_interactive_session(&session_id, 0).await
    }

    pub async fn send_interactive_input(&self, session_id: &str, input: &str) -> Result<(), String> {
        if input.len() > 512 || input.contains('\0') {
            return Err("输入指令包含非法字符或超过 512 字符限制".to_string());
        }
        let (tx, buf) = {
            let guard = self.interactive_sessions.read().await;
            let Some(sess) = guard.get(session_id) else {
                return Err("交互式 Multiwfn 会话不存在或已关闭".to_string());
            };
            (sess.stdin_tx.clone(), sess.buffer.clone())
        };
        {
            let mut b = buf.lock().await;
            if !b.alive {
                return Err("当前 Multiwfn 进程已退出，请点击「启动/重启交互窗口」".to_string());
            }
            b.command_history.push(input.to_string());
            b.text.push_str(&format!("\n>>> {input}\n"));
        }
        tx.send(input.to_string())
            .map_err(|_| "向 Multiwfn 发送指令失败（通道已断开）".to_string())
    }

    pub async fn poll_interactive_session(
        &self,
        session_id: &str,
        cursor: usize,
    ) -> Result<InteractivePollResponse, String> {
        let (buf, work_dir, input_file) = {
            let guard = self.interactive_sessions.read().await;
            let Some(sess) = guard.get(session_id) else {
                return Err("交互式 Multiwfn 会话不存在".to_string());
            };
            (
                sess.buffer.clone(),
                sess.work_dir.clone(),
                sess.input_file.clone(),
            )
        };
        let (chunk, next_cursor, alive, exit_code, command_history) = {
            let b = buf.lock().await;
            let len = b.text.len();
            let start = if cursor <= len {
                b.text.ceil_char_boundary(cursor)
            } else {
                0
            };
            (
                b.text[start..].to_string(),
                len,
                b.alive,
                b.exit_code,
                b.command_history.clone(),
            )
        };
        let generated_files = scan_workdir_files(&work_dir, "交互式 Multiwfn 终端", session_id);
        Ok(InteractivePollResponse {
            session_id: session_id.to_string(),
            alive,
            exit_code,
            chunk,
            next_cursor,
            work_dir: work_dir.to_string_lossy().to_string(),
            input_file,
            command_history,
            generated_files,
        })
    }

    pub async fn stop_interactive_session(&self, session_id: &str) -> Result<(), String> {
        let mut guard = self.interactive_sessions.write().await;
        if let Some(sess) = guard.get_mut(session_id) {
            let _ = sess.stdin_tx.send("q".to_string());
            if let Some(tx) = sess.kill_tx.take() {
                let _ = tx.send(());
            }
            let mut b = sess.buffer.lock().await;
            b.alive = false;
            return Ok(());
        }
        Err("未找到对应的交互式会话".to_string())
    }

    /// Probe and cache Multiwfn's startup banner (`Version 3.8, update date: YYYY-Mon-D`).
    pub async fn probe_multiwfn_version(&self) -> MultiwfnVersionInfo {
        let mwfn_path = {
            let cfg = self.config.read().await;
            cfg.multiwfn_path.clone()
        };
        let Some(mwfn_path) = mwfn_path.filter(|p| Path::new(p).is_file()) else {
            return MultiwfnVersionInfo::default();
        };
        {
            let guard = self.version_cache.read().await;
            if let Some((cached_path, info)) = guard.as_ref() {
                if cached_path == &mwfn_path {
                    return info.clone();
                }
            }
        }
        let info = probe_multiwfn_banner_exe(Path::new(&mwfn_path)).await;
        let mut guard = self.version_cache.write().await;
        *guard = Some((mwfn_path, info.clone()));
        info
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
        let format_markers = scan_format_markers(path);

        let mut multiwfn_err: Option<String> = None;
        let mut orca_conv_err: Option<String> = None;
        let mut converted_from: Option<String> = None;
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
                    converted_from = Some("ORCA .gbw → .molden.input（orca_2mkl 自动转换）".to_string());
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
                                converted_from = Some("ORCA .gbw 同目录 .json → .molden.input（orca_2mkl 自动转换）".to_string());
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
        } else if extension == "chk" {
            let cfg_snap = self.config.read().await.clone();
            match convert_gaussian_chk_to_fchk(
                path,
                &cfg_snap.work_dir_root,
                cfg_snap.multiwfn_path.as_deref(),
            )
            .await
            {
                Ok(fchk_path) => {
                    effective_path_buf = fchk_path;
                    effective_ext = "fchk".to_string();
                    converted_from = Some("Gaussian .chk → .fchk（formchk 自动转换）".to_string());
                }
                Err(chk_e) => {
                    orca_conv_err = Some(chk_e);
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
                    converted_from = Some("ORCA .json → .molden.input（orca_2mkl 自动转换）".to_string());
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
                let detail = match (orca_conv_err.as_deref(), multiwfn_err.as_deref()) {
                    (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => format!("{a} | Multiwfn: {b}"),
                    (Some(a), _) if !a.is_empty() => a.to_string(),
                    (_, Some(b)) => b.to_string(),
                    _ => String::new(),
                };
                return Err(format!(
                    "无法通过 Multiwfn 读取 Gaussian .chk 文件 ({file_name})。请确认已在 Multiwfn 安装目录的 settings.ini 中正确配置 formchkpath= 指向 formchk 可执行文件（或将 formchk 加入系统 PATH / GAUSS_EXEDIR），或先用 formchk 转为 .fchk。{}",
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
        if summary.homo_lumo_gap_ev.is_none() && !orbitals.is_empty() {
            enrich_homo_lumo(&mut summary, &orbitals);
        }
        let capabilities = build_format_capabilities(
            &extension,
            &effective_ext,
            converted_from,
            &summary,
            &orbitals,
            &atoms,
            &format_markers,
        );

        Ok(MoleculeInspection {
            file_path: effective_path_str,
            file_name,
            extension: extension.clone(),
            file_size,
            atoms,
            bonds,
            summary,
            orbitals,
            raw_output,
            capabilities,
        })
    }

    /// Validate raw/custom Multiwfn command sequences before spawning a subprocess.
    pub fn validate_raw_commands(commands: &[String]) -> Result<(), String> {
        if commands.is_empty() || commands.iter().all(|c| c.trim().is_empty()) {
            return Err("命令序列不能为空，请输入至少一条有效的 Multiwfn 菜单指令。".to_string());
        }
        if commands.len() > 200 {
            return Err(format!(
                "命令序列行数 ({}) 超过安全上限（最多 200 行），请精简后重试。",
                commands.len()
            ));
        }
        for (idx, line) in commands.iter().enumerate() {
            if line.len() > 512 {
                return Err(format!(
                    "第 {} 行命令长度超过 512 字符上限，已拒绝执行。",
                    idx + 1
                ));
            }
            if line.contains('\0')
                || line.chars().any(|ch| ch.is_control() && ch != '\t')
            {
                return Err(format!(
                    "第 {} 行命令包含非法控制字符或空字节，已拒绝执行。",
                    idx + 1
                ));
            }
        }
        Ok(())
    }

    /// Prune oldest `run_*` working directories beyond `keep_latest` to prevent disk bloat.
    fn prune_old_run_dirs(work_dir_root: &str, keep_latest: usize) {
        let Ok(entries) = fs::read_dir(work_dir_root) else {
            return;
        };
        let mut runs: Vec<(std::time::SystemTime, PathBuf)> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if !p.is_dir() {
                    return None;
                }
                let name = p.file_name()?.to_str()?;
                if !name.starts_with("run_") {
                    return None;
                }
                let mtime = e
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or(std::time::UNIX_EPOCH);
                Some((mtime, p))
            })
            .collect();
        if runs.len() <= keep_latest {
            return;
        }
        runs.sort_by_key(|a| std::cmp::Reverse(a.0));
        for (_, old_dir) in runs.into_iter().skip(keep_latest) {
            let _ = fs::remove_dir_all(old_dir);
        }
    }

    /// Run a Multiwfn command sequence.
    ///
    /// `timeout_secs == 0` means unlimited: the process runs to completion (or until the user
    /// cancels it via `/api/tasks/{id}/cancel`), matching native Multiwfn behavior. Any positive
    /// value enforces a wall-clock timeout in seconds.
    pub async fn run_multiwfn(
        &self,
        input_file: &str,
        commands: &[String],
        task_name: &str,
        timeout_secs: u64,
    ) -> Result<CalculationResult, String> {
        self.run_multiwfn_with_settings(
            input_file,
            commands,
            task_name,
            timeout_secs,
            &MultiwfnSettingsOverrides::default(),
        )
        .await
    }

    /// Like [`Self::run_multiwfn`], but applies optional per-run `settings.ini` overrides.
    ///
    /// Used by the ESP-mapped surface path to enable Multiwfn's native `ESPrhoiso` isosurface-shell
    /// acceleration without changing general realspace/quantitative ESP runs.
    pub async fn run_multiwfn_with_settings(
        &self,
        input_file: &str,
        commands: &[String],
        task_name: &str,
        timeout_secs: u64,
        settings_overrides: &MultiwfnSettingsOverrides,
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
        Self::prune_old_run_dirs(&cfg.work_dir_root, 50);

        let started_at = Utc::now().to_rfc3339();
        let task_record = TaskRecord {
            id: task_id.clone(),
            name: task_name.to_string(),
            input_file: clean_input.to_string(),
            commands: commands.to_vec(),
            status: TaskStatus::Running,
            started_at: started_at.clone(),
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
        let mut disable_cubegen = false;
        let mut low_mem_mode = false;
        let mut retry_reason: Option<&'static str> = None;
        // When cubegen is used, Multiwfn forwards the `nthreads` setting to it. cubegen
        // reserves per-thread memory before computing the ESP at fitting points, so start with
        // a conservative thread budget (4) and drop to 2 on the first cubegen OOM failure.
        let mut cubegen_thread_cap: usize = 4;

        let (stdout, stderr, exit_code, success) = loop {
            let eff_threads = if disable_cubegen && !low_mem_mode {
                cfg.default_threads.clamp(1, 8)
            } else if !disable_cubegen && !low_mem_mode && !settings_overrides.force_internal_esp {
                cfg.default_threads.min(cubegen_thread_cap)
            } else {
                cfg.default_threads
            };
            write_safe_settings_ini(
                mwfn_path,
                &run_dir,
                eff_threads,
                disable_cubegen,
                low_mem_mode,
                settings_overrides,
            );

            let (cancel_tx, mut cancel_rx) = tokio::sync::oneshot::channel::<()>();
            {
                let mut active = self.active_runs.write().await;
                active.insert(
                    task_id.clone(),
                    ActiveTaskSlot {
                        progress: ActiveTaskProgress {
                            task_id: task_id.clone(),
                            name: task_name.to_string(),
                            input_file: clean_input.to_string(),
                            started_at: started_at.clone(),
                            elapsed_ms: start.elapsed().as_millis() as u64,
                            latest_line: if low_mem_mode {
                                "检测到内存受限 (forrtl 41)，已自动切换低内存引擎 (iESPcode=1) 重新计算中...".to_string()
                            } else if disable_cubegen {
                                "检测到外部 cubegen 内存受限，已自动切换 Multiwfn 内置快速 Libreta 引擎重新计算中...".to_string()
                            } else {
                                "正在启动 Multiwfn 引擎并读取波函数...".to_string()
                            },
                            progress_pct: None,
                            low_mem_retry: low_mem_mode || disable_cubegen,
                        },
                        started_instant: start,
                        cancel_tx: Some(cancel_tx),
                    },
                );
            }

            let mut active_guard = ActiveRunGuard::new(Arc::clone(&self.active_runs), task_id.clone());

            let exec_res = self
                .spawn_and_stream_multiwfn(
                    mwfn_path,
                    clean_input,
                    &run_dir,
                    commands,
                    &task_id,
                    timeout_secs,
                    &mut cancel_rx,
                )
                .await;

            active_guard.remove_now().await;

            let (out_str, err_str, code, ok) = match exec_res {
                Ok(v) => v,
                Err(err_msg) => {
                    let duration_ms = start.elapsed().as_millis();
                    self.finish_task_failed(&task_id, duration_ms, &err_msg)
                        .await;
                    return Err(err_msg);
                }
            };

            let combined_lower = format!("{out_str}\n{err_str}").to_ascii_lowercase();
            let nouseout_lower = fs::read_to_string(run_dir.join("nouseout"))
                .unwrap_or_default()
                .to_ascii_lowercase();
            let is_cubegen_oom = nouseout_lower.contains("galloc")
                || nouseout_lower.contains("could not allocate memory")
                || combined_lower.contains("galloc: could not allocate memory")
                || (combined_lower.contains("cubegen")
                    && (combined_lower.contains("espresult.cub") || code == 29))
            || nouseout_lower.contains("out-of-memory error in routine")
            || nouseout_lower.contains("use %mem");
            let is_libreta_oom = code == 41
                || combined_lower.contains("forrtl: severe (41)")
                || combined_lower.contains("insufficient virtual memory");

            if is_cubegen_oom && !disable_cubegen {
                if cubegen_thread_cap > 2 {
                    // cubegen ran out of memory with the initial thread budget; retry once
                    // with a smaller thread budget (2) while keeping the external cubegen.
                    cubegen_thread_cap = 2;
                    if let Ok(entries) = fs::read_dir(&run_dir) {
                        for entry in entries.flatten() {
                            let _ = fs::remove_file(entry.path());
                        }
                    }
                    continue;
                }
                disable_cubegen = true;
                retry_reason = Some("cubegen");
                if let Ok(entries) = fs::read_dir(&run_dir) {
                    for entry in entries.flatten() {
                        let _ = fs::remove_file(entry.path());
                    }
                }
                continue;
            }
            if is_libreta_oom && !low_mem_mode {
                disable_cubegen = true;
                low_mem_mode = true;
                retry_reason = Some("libreta_oom");
                if let Ok(entries) = fs::read_dir(&run_dir) {
                    for entry in entries.flatten() {
                        let _ = fs::remove_file(entry.path());
                    }
                }
                continue;
            }

            let final_stdout = if ok {
                match retry_reason {
                    Some("libreta_oom") => format!(
                        "[WaveCraft 自动容错] 检测到 LIBRETA 虚拟内存不足 (forrtl 41)，已自动切换低内存 ESP 引擎 (cubegenpath=none, iESPcode=1, ompstacksize=64MB) 并计算成功。\n{out_str}"
                    ),
                    Some("cubegen") => format!(
                        "[WaveCraft 自动容错] 检测到外部 cubegen 空间分配受限，已自动切换 Multiwfn 内置快速 Libreta ESP 引擎 (cubegenpath=none, iESPcode=2) 并计算成功。\n{out_str}"
                    ),
                    _ => out_str,
                }
            } else {
                out_str
            };
            break (final_stdout, err_str, code, ok);
        };

        let duration_ms = start.elapsed().as_millis();

        let mut generated_files = Vec::new();
        let mut cube_path: Option<String> = None;
        let mut color_cube_path: Option<String> = None;
        if let Ok(entries) = fs::read_dir(&run_dir) {
            let mut cube_candidates: Vec<String> = Vec::new();
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if fname.eq_ignore_ascii_case("settings.ini") {
                        continue;
                    }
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

        let combined_lower = format!("{stdout}\n{stderr}").to_ascii_lowercase();
        let has_forrtl_syntax = combined_lower.contains("forrtl: severe (59)")
            || combined_lower.contains("list-directed i/o syntax error");
        let has_forrtl_eof = combined_lower.contains("forrtl: severe (24)")
            || combined_lower.contains("end-of-file during read");
        let has_forrtl_oom = exit_code == 41
            || combined_lower.contains("forrtl: severe (41)")
            || combined_lower.contains("insufficient virtual memory");
        let has_unrecognized_cmd = combined_lower.contains("unable to recognize the command")
            || combined_lower.contains("error: invalid input");
        let has_mkl_error = combined_lower.contains("intel mkl error:");

        if !success
            || has_unrecognized_cmd
            || has_mkl_error
            || (generated_files.is_empty() && (has_forrtl_syntax || has_forrtl_eof))
        {
            let code = exit_code;
            // Multiwfn exits with code 24 (forrtl end-of-file) after cleanly exporting
            // real output files (output.txt / .cub, excluding settings.ini) in IGM/IGMH workflows.
            if !(code == 24
                && !generated_files.is_empty()
                && !has_forrtl_syntax
                && !has_unrecognized_cmd
                && !has_mkl_error)
            {
                let tail: String = stdout
                    .lines()
                    .rev()
                    .take(15)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                let err_msg = if has_forrtl_oom {
                    format!("系统可用虚拟内存不足 (forrtl 41)：WaveCraft 已自动尝试切换低内存引擎 (iESPcode=1) 仍内存不足，请关闭部分高内存程序或将并行线程数调低至 2 后重试。\n{stderr}\n{tail}")
                } else if has_mkl_error {
                    format!("Multiwfn 底层数值库报错 (Intel MKL ERROR)：当前输入文件可能缺少波函数系数（如直接使用了 .log/.out/.xyz/.pdb）或与该分析模式不兼容。请改用 .fchk/.fch/.wfn/.wfx/.molden.input 波函数文件重试。\n{stderr}\n{tail}")
                } else if has_unrecognized_cmd {
                    format!("Multiwfn 无法识别输入命令（Error: Unable to recognize the command），请检查菜单编号或命令拼写。\n{tail}")
                } else if has_forrtl_syntax {
                    format!("Multiwfn 输入格式错误 (forrtl 59)：命令参数类型与当前菜单要求不匹配，请检查指令行内容。\n{stderr}\n{tail}")
                } else if has_forrtl_eof || code == 24 {
                    format!("Multiwfn 提前遇到输入结束 (forrtl 24)：命令序列不完整、菜单号错误或缺少退出指令 q。\n{stderr}\n{tail}")
                } else {
                    format!("Multiwfn 非零退出码 ({code}): {stderr}\n{tail}")
                };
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

    /// Kill a Multiwfn child process together with any subprocesses it spawned (e.g. Gaussian
    /// `cubegen` during ESP/RESP evaluation). On Windows `Child::kill` only terminates the direct
    /// child, which would otherwise leave `cubegen` running after a manual cancel or timeout.
    async fn terminate_child_tree(child: &mut tokio::process::Child) {
        #[cfg(windows)]
        if let Some(pid) = child.id() {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let mut tk = Command::new("taskkill");
            tk.args(["/F", "/T", "/PID", &pid.to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW);
            let _ = tk.status().await;
        }
        let _ = child.kill().await;
    }

    #[allow(clippy::too_many_arguments)]
    async fn spawn_and_stream_multiwfn(
        &self,
        mwfn_path: &str,
        clean_input: &str,
        run_dir: &Path,
        commands: &[String],
        task_id: &str,
        timeout_secs: u64,
        cancel_rx: &mut tokio::sync::oneshot::Receiver<()>,
    ) -> Result<(String, String, i32, bool), String> {
        use tokio::io::AsyncReadExt;

        let mut cmd = Command::new(mwfn_path);
        cmd.arg(clean_input)
            .current_dir(run_dir)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(mwfn_parent) = Path::new(mwfn_path).parent() {
            cmd.env("Multiwfnpath", mwfn_parent);
        }

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 Multiwfn 进程失败: {e}"))?;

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

        let mut child_stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法接管 Multiwfn stdout".to_string())?;
        let mut child_stderr = child.stderr.take();

        const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
        let mut stdout_buf: Vec<u8> = Vec::with_capacity(8192);
        let mut stdout_truncated = false;
        let stderr_arc = Arc::new(tokio::sync::Mutex::new(Vec::<u8>::new()));
        let stderr_clone = stderr_arc.clone();
        let stderr_task = tokio::spawn(async move {
            if let Some(mut se) = child_stderr.take() {
                let mut tmp = [0u8; 2048];
                while let Ok(n) = se.read(&mut tmp).await {
                    if n == 0 {
                        break;
                    }
                    let mut g = stderr_clone.lock().await;
                    if g.len() < MAX_OUTPUT_BYTES {
                        let take = (MAX_OUTPUT_BYTES - g.len()).min(n);
                        g.extend_from_slice(&tmp[..take]);
                    }
                }
            }
        });

        // `timeout_secs == 0` = unlimited (native Multiwfn style), only manual cancellation stops it.
        let deadline = (timeout_secs > 0)
            .then(|| tokio::time::Instant::now() + Duration::from_secs(timeout_secs));
        let mut chunk = [0u8; 4096];
        let mut timed_out = false;
        let mut cancelled = false;

        loop {
            let read_res: std::io::Result<usize> = if let Some(dl) = deadline {
                let rem = dl.saturating_duration_since(tokio::time::Instant::now());
                if rem.is_zero() {
                    timed_out = true;
                    break;
                }
                tokio::select! {
                    _ = &mut *cancel_rx => {
                        cancelled = true;
                        break;
                    }
                    res = tokio::time::timeout(rem, child_stdout.read(&mut chunk)) => match res {
                        Ok(v) => v,
                        Err(_) => {
                            timed_out = true;
                            break;
                        }
                    }
                }
            } else {
                tokio::select! {
                    _ = &mut *cancel_rx => {
                        cancelled = true;
                        break;
                    }
                    res = child_stdout.read(&mut chunk) => res,
                }
            };

            match read_res {
                Ok(0) => break,
                Ok(n) => {
                    if stdout_buf.len() < MAX_OUTPUT_BYTES {
                        let take = (MAX_OUTPUT_BYTES - stdout_buf.len()).min(n);
                        stdout_buf.extend_from_slice(&chunk[..take]);
                        if take < n {
                            stdout_truncated = true;
                        }
                    } else {
                        stdout_truncated = true;
                    }
                    let decoded_chunk = decode_process_bytes(&chunk[..n]);
                    if let Some(last_meaningful) = decoded_chunk
                        .split(['\r', '\n'])
                        .map(str::trim)
                        .rfind(|s| !s.is_empty() && s.len() > 2)
                    {
                        let pct = extract_progress_pct(last_meaningful);
                        let mut active = self.active_runs.write().await;
                        if let Some(slot) = active.get_mut(task_id) {
                            slot.progress.latest_line = last_meaningful.chars().take(160).collect();
                            if pct.is_some() {
                                slot.progress.progress_pct = pct;
                            }
                        }
                    }
                }
                Err(_) => break,
            }
        }

        if cancelled {
            Self::terminate_child_tree(&mut child).await;
            let _ = child.wait().await;
            return Err("用户已手动中止当前 Multiwfn 计算任务。".to_string());
        }
        if timed_out {
            Self::terminate_child_tree(&mut child).await;
            let _ = child.wait().await;
            return Err(format!("Multiwfn 计算超时（超过 {timeout_secs} 秒），可减小网格精度或点击取消重跑。"));
        }

        let status = tokio::time::timeout(Duration::from_secs(15), child.wait())
            .await
            .map_err(|_| "等待 Multiwfn 退出超时".to_string())?
            .map_err(|e| format!("等待 Multiwfn 进程失败: {e}"))?;
        let _ = tokio::time::timeout(Duration::from_secs(3), stderr_task).await;

        let mut stdout = decode_process_bytes(&stdout_buf);
        if stdout_truncated {
            stdout.push_str("\n\n...[WaveCraft: 标准输出超过 4 MB 安全上限，已自动截断]...");
        }
        let stderr = decode_process_bytes(&stderr_arc.lock().await);
        Ok((stdout, stderr, status.code().unwrap_or(-1), status.success()))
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
    /// Prompt-Aware interactive state-machine runner for Multiwfn menus that may vary across
    /// Multiwfn 3.8(dev) release dates (e.g. Menu 20 optional `which kind of sign(lambda2)rho?`).
    /// Reads stdout incrementally and only sends each command when its expected prompt appears,
    /// cleanly skipping `optional: true` steps if the next step's prompt appears first.
    ///
    /// `total_timeout_secs == 0` disables the overall wall-clock deadline while preserving
    /// each step's own prompt timeout. Positive values cap the whole interaction.
    pub async fn run_multiwfn_interactive(
        &self,
        input_file: &str,
        steps: &[PromptStep],
        task_name: &str,
        total_timeout_secs: u64,
    ) -> Result<CalculationResult, String> {
        use tokio::io::AsyncReadExt;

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

        let task_id = Uuid::new_v4().simple().to_string()[..8].to_string();
        let run_dir = PathBuf::from(&cfg.work_dir_root).join(format!("run_{task_id}"));
        fs::create_dir_all(&run_dir).map_err(|e| format!("无法创建任务工作目录: {e}"))?;

        let mut ini_content = String::new();
        if let Some(mwfn_dir) = Path::new(mwfn_path).parent() {
            let orig_ini = mwfn_dir.join("settings.ini");
            if orig_ini.is_file() {
                if let Ok(orig) = fs::read_to_string(&orig_ini) {
                    ini_content = orig;
                }
            }
        }
        if !ini_content.is_empty() {
            ini_content.push('\n');
        }
        ini_content.push_str(&format!(
            "isilent= 1\nnthreads= {}\niloadasxyz= 0\n",
            cfg.default_threads.clamp(1, 32)
        ));
        let _ = fs::write(run_dir.join("settings.ini"), ini_content);

        let started = Instant::now();
        let mut cmd = Command::new(mwfn_path);
        cmd.arg(clean_input)
            .current_dir(&run_dir)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("KMP_STACKSIZE", "200000000")
            .env("OMP_NUM_THREADS", cfg.default_threads.clamp(1, 32).to_string());

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 Multiwfn 交互进程失败: {e}"))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法接管 Multiwfn stdin".to_string())?;
        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法接管 Multiwfn stdout".to_string())?;

        let mut all_bytes: Vec<u8> = Vec::with_capacity(16384);
        let mut scan_offset: usize = 0;
        let mut step_idx: usize = 0;
        let mut buf = [0u8; 4096];

        let deadline = (total_timeout_secs > 0)
            .then(|| tokio::time::Instant::now() + Duration::from_secs(total_timeout_secs));

        while step_idx < steps.len() {
            let step = &steps[step_idx];
            let prompt_deadline =
                tokio::time::Instant::now() + Duration::from_secs(step.timeout_secs.max(5));
            let step_deadline = match deadline {
                Some(dl) => std::cmp::min(dl, prompt_deadline),
                None => prompt_deadline,
            };

            let matched_idx: Option<usize> = loop {
                let tail = decode_process_bytes(&all_bytes[scan_offset..]);
                let tail_lower = tail.to_ascii_lowercase();

                if step.expect_any.is_empty()
                    || step
                        .expect_any
                        .iter()
                        .any(|pat| tail_lower.contains(&pat.to_ascii_lowercase()))
                {
                    break Some(step_idx);
                }

                // If current step is optional, check whether a subsequent step's prompt already arrived!
                if step.optional {
                    let mut skipped_to = None;
                    for (next_i, next_step) in steps.iter().enumerate().skip(step_idx + 1) {
                        if next_step
                            .expect_any
                            .iter()
                            .any(|pat| tail_lower.contains(&pat.to_ascii_lowercase()))
                        {
                            skipped_to = Some(next_i);
                            break;
                        }
                        if !next_step.optional {
                            break;
                        }
                    }
                    if let Some(target_i) = skipped_to {
                        break Some(target_i);
                    }
                }

                let now = tokio::time::Instant::now();
                if now >= step_deadline {
                    break None;
                }
                match tokio::time::timeout(step_deadline - now, stdout.read(&mut buf)).await {
                    Ok(Ok(0)) => break None, // EOF
                    Ok(Ok(n)) => all_bytes.extend_from_slice(&buf[..n]),
                    Ok(Err(_)) | Err(_) => break None,
                }
            };

            match matched_idx {
                Some(idx) => {
                    let line = format!("{}\n", steps[idx].send);
                    stdin
                        .write_all(line.as_bytes())
                        .await
                        .map_err(|e| format!("向 Multiwfn 交互写入指令失败: {e}"))?;
                    let _ = stdin.flush().await;
                    scan_offset = all_bytes.len();
                    step_idx = idx + 1;
                }
                None => {
                    if step.optional {
                        step_idx += 1;
                        continue;
                    }
                    Self::terminate_child_tree(&mut child).await;
                    let _ = child.wait().await;
                    let recent_txt = decode_process_bytes(&all_bytes[all_bytes.len().saturating_sub(600)..]);
                    return Err(format!(
                        "Multiwfn 交互状态机在步骤 #{} ({task_name}) 未匹配到预期提示 {:?}（可能是新版 Multiwfn 菜单变更）。最后输出: {}",
                        step_idx + 1,
                        step.expect_any,
                        recent_txt.trim()
                    ));
                }
            }
        }

        // Send graceful exit and drain remaining stdout
        let _ = stdin.write_all(b"q\n").await;
        let _ = stdin.shutdown().await;
        drop(stdin);

        let drain_cap = match deadline {
            Some(dl) => dl
                .saturating_duration_since(tokio::time::Instant::now())
                .max(Duration::from_secs(5)),
            None => Duration::from_secs(30),
        };
        let _ = tokio::time::timeout(drain_cap, async {
            while let Ok(n) = stdout.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                all_bytes.extend_from_slice(&buf[..n]);
            }
        })
        .await;

        let exit_status = tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await
            .ok()
            .and_then(|r| r.ok());
        let _ = exit_status;
        let stdout_text = decode_process_bytes(&all_bytes);

        let mut generated_files = Vec::new();
        if let Ok(entries) = fs::read_dir(&run_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                    if name != "settings.ini" {
                        generated_files.push(p.to_string_lossy().to_string());
                    }
                }
            }
        }

        Ok(CalculationResult {
            task_id,
            run_dir: run_dir.to_string_lossy().to_string(),
            stdout: stdout_text,
            stderr: String::new(),
            duration_ms: started.elapsed().as_millis(),
            generated_files,
            cube_id: None,
            cube_path: None,
            color_cube_id: None,
            color_cube_path: None,
        })
    }

    /// Built-in Multiwfn Contract Self-Test (Contract Smoke):
    /// Verifies that the installed Multiwfn binary still matches WaveCraft's menu sequences & parsers
    /// across 8 core scientific modules in ~10-20s.
    pub async fn run_contract_self_test(&self, custom_sample: Option<&str>) -> SelfTestReport {
        use crate::parser::{
            build_dos_curve, parse_aromaticity, parse_bond_orders, parse_charges,
            parse_critical_points, parse_mpp_planarity, parse_nci_points_packed,
        };

        let t_total = Instant::now();
        let version_info = self.probe_multiwfn_version().await;
        let cfg = self.config.read().await.clone();

        // Pick built-in benzene.fch or CH3Cl.fchk unless custom sample provided
        let sample_path = if let Some(s) = custom_sample.filter(|x| Path::new(x).is_file()) {
            s.to_string()
        } else if let Some(ref ex) = cfg.examples_dir {
            let ex_p = Path::new(ex);
            let candidates = [ex_p.join("benzene.fch"), ex_p.join("CH3Cl.fchk")];
            candidates
                .into_iter()
                .find(|p| p.is_file())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default()
        } else {
            String::new()
        };

        let mut checks: Vec<SelfTestCheck> = Vec::new();
        if sample_path.is_empty() {
            checks.push(SelfTestCheck {
                id: "sample_discovery".to_string(),
                name: "内置示例波函数探测".to_string(),
                passed: false,
                duration_ms: 0,
                detail: "未找到 benzene.fch 或 CH3Cl.fchk，请在设置中配置 Multiwfn examples 目录或指定测试文件".to_string(),
            });
            return SelfTestReport {
                ok: false,
                multiwfn_version: version_info,
                sample_file: sample_path,
                passed: 0,
                total: 1,
                duration_ms: t_total.elapsed().as_millis() as u64,
                checks,
            };
        }

        // 1. Inspect wavefunction
        let t0 = Instant::now();
        let mut insp_orbitals = Vec::new();
        match self.inspect_molecule(&sample_path).await {
            Ok(insp) => {
                let ok = !insp.atoms.is_empty() && !insp.orbitals.is_empty();
                let atom_count = insp.atoms.len();
                let orb_count = insp.orbitals.len();
                insp_orbitals = insp.orbitals;
                checks.push(SelfTestCheck {
                    id: "inspect".to_string(),
                    name: "波函数加载与前线轨道解析".to_string(),
                    passed: ok,
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("atoms={atom_count} orbitals={orb_count}"),
                });
            }
            Err(e) => checks.push(SelfTestCheck {
                id: "inspect".to_string(),
                name: "波函数加载与前线轨道解析".to_string(),
                passed: false,
                duration_ms: t0.elapsed().as_millis() as u64,
                detail: e,
            }),
        }

        // 2. Menu 7: Hirshfeld charges
        let t0 = Instant::now();
        if let Ok(cmds) = CommandGenerator::charge_commands("Hirshfeld") {
            match self.run_multiwfn(&sample_path, &cmds, "自检: Hirshfeld 电荷", 60).await {
                Ok(res) => {
                    let chg = parse_charges(&res.stdout);
                    checks.push(SelfTestCheck {
                        id: "charges_hirshfeld".to_string(),
                        name: "Menu 7 · Hirshfeld 原子电荷".to_string(),
                        passed: !chg.is_empty(),
                        duration_ms: t0.elapsed().as_millis() as u64,
                        detail: format!("parsed_atoms={}", chg.len()),
                    });
                }
                Err(e) => checks.push(SelfTestCheck {
                    id: "charges_hirshfeld".to_string(),
                    name: "Menu 7 · Hirshfeld 原子电荷".to_string(),
                    passed: false,
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: e,
                }),
            }
        }

        // 3. Menu 9: Mayer bond orders
        let t0 = Instant::now();
        if let Ok(cmds) = CommandGenerator::bond_order_commands("Mayer") {
            match self.run_multiwfn(&sample_path, &cmds, "自检: Mayer 键级", 60).await {
                Ok(res) => {
                    let bos = parse_bond_orders(&res.stdout);
                    checks.push(SelfTestCheck {
                        id: "bonds_mayer".to_string(),
                        name: "Menu 9 · Mayer 键级".to_string(),
                        passed: !bos.is_empty(),
                        duration_ms: t0.elapsed().as_millis() as u64,
                        detail: format!("parsed_bonds={}", bos.len()),
                    });
                }
                Err(e) => checks.push(SelfTestCheck {
                    id: "bonds_mayer".to_string(),
                    name: "Menu 9 · Mayer 键级".to_string(),
                    passed: false,
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: e,
                }),
            }
        }

        // 4. Menu 5: Orbital Cube + Marching Cubes
        let t0 = Instant::now();
        let orb_cmds = CommandGenerator::orbital_cube_commands(1, "Coarse");
        match self.run_multiwfn(&sample_path, &orb_cmds, "自检: MO Cube", 60).await {
            Ok(res) => {
                let mut tris = 0usize;
                if let Some(ref cid) = res.cube_id {
                    if let Some(cube) = self.get_cached_cube(cid).await {
                        let iso = cube.extract_dual_isosurface(0.05);
                        tris = iso.positive.triangle_count
                            + iso.negative.as_ref().map(|m| m.triangle_count).unwrap_or(0);
                    }
                }
                checks.push(SelfTestCheck {
                    id: "cube_mo".to_string(),
                    name: "Menu 5 · MO Cube 导出与 Marching Cubes".to_string(),
                    passed: res.cube_id.is_some() && tris > 0,
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("cube_id={:?} triangles={tris}", res.cube_id),
                });
            }
            Err(e) => checks.push(SelfTestCheck {
                id: "cube_mo".to_string(),
                name: "Menu 5 · MO Cube 导出与 Marching Cubes".to_string(),
                passed: false,
                duration_ms: t0.elapsed().as_millis() as u64,
                detail: e,
            }),
        }

        // 5. Menu 2: QTAIM topology CPprop.txt
        let t0 = Instant::now();
        let aim_cmds = CommandGenerator::aim_topology_commands();
        match self.run_multiwfn(&sample_path, &aim_cmds, "自检: QTAIM 临界点", 60).await {
            Ok(res) => {
                let mut cps_opt = None;
                let mut cpprop_opt = None;
                for gf in &res.generated_files {
                    let lower = gf.to_ascii_lowercase();
                    if lower.ends_with("cps.txt") {
                        cps_opt = fs::read_to_string(gf).ok();
                    } else if lower.ends_with("cpprop.txt") {
                        cpprop_opt = fs::read_to_string(gf).ok();
                    }
                }
                let cps =
                    parse_critical_points(&res.stdout, cps_opt.as_deref(), cpprop_opt.as_deref());
                let has_rho = cps.iter().any(|c| c.rho.is_some());
                checks.push(SelfTestCheck {
                    id: "qtaim_aim".to_string(),
                    name: "Menu 2 · QTAIM 临界点与 CPprop.txt".to_string(),
                    passed: !cps.is_empty() && has_rho,
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("critical_points={} has_rho={has_rho}", cps.len()),
                });
            }
            Err(e) => checks.push(SelfTestCheck {
                id: "qtaim_aim".to_string(),
                name: "Menu 2 · QTAIM 临界点与 CPprop.txt".to_string(),
                passed: false,
                duration_ms: t0.elapsed().as_millis() as u64,
                detail: e,
            }),
        }

        // 6. Menu 200/21: MPP Planarity
        let t0 = Instant::now();
        let mpp_cmds = CommandGenerator::mpp_planarity_commands(true);
        match self.run_multiwfn(&sample_path, &mpp_cmds, "自检: MPP 平面性", 60).await {
            Ok(res) => {
                let mpp = parse_mpp_planarity(&res.stdout);
                checks.push(SelfTestCheck {
                    id: "planarity_mpp".to_string(),
                    name: "Menu 200/21 · MPP/SDP 平面性".to_string(),
                    passed: mpp.mpp_angstrom.is_some(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("mpp={:?} sdp={:?}", mpp.mpp_angstrom, mpp.sdp_angstrom),
                });
            }
            Err(e) => checks.push(SelfTestCheck {
                id: "planarity_mpp".to_string(),
                name: "Menu 200/21 · MPP/SDP 平面性".to_string(),
                passed: false,
                duration_ms: t0.elapsed().as_millis() as u64,
                detail: e,
            }),
        }

        // 7. TDOS curve built from inspected orbitals
        let t0 = Instant::now();
        let dos = build_dos_curve(&insp_orbitals, 0.6, "Gaussian", 200);
        checks.push(SelfTestCheck {
            id: "tdos".to_string(),
            name: "TDOS 态密度曲线构建".to_string(),
            passed: !dos.points.is_empty(),
            duration_ms: t0.elapsed().as_millis() as u64,
            detail: format!("points={} gap_ev={:?}", dos.points.len(), dos.gap_ev),
        });

        // 8. Menu 20 (Prompt-Aware Interactive): NCI / RDG scatter
        let t0 = Instant::now();
        let nci_steps = vec![
            PromptStep {
                expect_any: vec!["main function menu".into(), "please select".into()],
                send: "20".into(),
                optional: false,
                timeout_secs: 15,
            },
            PromptStep {
                expect_any: vec!["visual study of weak interaction".into(), "nci".into()],
                send: "1".into(),
                optional: false,
                timeout_secs: 15,
            },
            PromptStep {
                expect_any: vec!["grid".into(), "spacing".into(), "quality".into()],
                send: "1".into(),
                optional: false,
                timeout_secs: 15,
            },
            PromptStep {
                expect_any: vec!["output".into(), "scatter".into(), "0 return".into()],
                send: "2".into(),
                optional: false,
                timeout_secs: 45,
            },
            PromptStep {
                expect_any: vec!["0 return".into(), "output".into()],
                send: "0".into(),
                optional: true,
                timeout_secs: 15,
            },
        ];
        match self
            .run_multiwfn_interactive(&sample_path, &nci_steps, "自检: Menu 20 交互式 NCI", 90)
            .await
        {
            Ok(res) => {
                let out_txt = Path::new(&res.run_dir).join("output.txt");
                let packed_cnt = if out_txt.is_file() {
                    fs::read_to_string(&out_txt)
                        .map(|t| parse_nci_points_packed(&t, 1000, 10000).packed_xy.len() / 2)
                        .unwrap_or(0)
                } else {
                    0
                };
                checks.push(SelfTestCheck {
                    id: "weak_nci_interactive".to_string(),
                    name: "Menu 20 · Prompt-Aware 交互式 NCI/RDG".to_string(),
                    passed: packed_cnt > 100,
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("packed_points={packed_cnt}"),
                });
            }
            Err(e) => checks.push(SelfTestCheck {
                id: "weak_nci_interactive".to_string(),
                name: "Menu 20 · Prompt-Aware 交互式 NCI/RDG".to_string(),
                passed: false,
                duration_ms: t0.elapsed().as_millis() as u64,
                detail: e,
            }),
        }

        // Optional 9. Aromaticity HOMA (if benzene.fch)
        if sample_path.to_ascii_lowercase().contains("benzene") {
            let t0 = Instant::now();
            if let Ok(cmds) = CommandGenerator::aromaticity_commands("HOMA", "1,2,3,4,5,6") {
                match self.run_multiwfn(&sample_path, &cmds, "自检: 苯环 HOMA", 60).await {
                    Ok(res) => {
                        let arom = parse_aromaticity(&res.stdout);
                        let ok = arom.homa.is_some_and(|v| (v - 0.987).abs() < 0.05);
                        checks.push(SelfTestCheck {
                            id: "aromaticity_homa".to_string(),
                            name: "Menu 25 · 芳香性 HOMA (苯环)".to_string(),
                            passed: ok,
                            duration_ms: t0.elapsed().as_millis() as u64,
                            detail: format!("homa={:?}", arom.homa),
                        });
                    }
                    Err(e) => checks.push(SelfTestCheck {
                        id: "aromaticity_homa".to_string(),
                        name: "Menu 25 · 芳香性 HOMA (苯环)".to_string(),
                        passed: false,
                        duration_ms: t0.elapsed().as_millis() as u64,
                        detail: e,
                    }),
                }
            }
        }

        let passed = checks.iter().filter(|c| c.passed).count();
        let total = checks.len();
        SelfTestReport {
            ok: passed == total && total > 0,
            multiwfn_version: version_info,
            sample_file: sample_path,
            passed,
            total,
            duration_ms: t_total.elapsed().as_millis() as u64,
            checks,
        }
    }
}

/// Parse Multiwfn's startup banner:
/// - legacy: `Version 3.8, update date: 2026-Jan-7`
/// - 2026.12+: `Version 2026.12.11 (release date is the same as version name)`
pub fn parse_multiwfn_banner(output: &str) -> MultiwfnVersionInfo {
    for line in output.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("version ") {
            let after_ver = trimmed[8..].trim();
            if lower.contains("release date is the same as version") {
                let ver_tok = after_ver
                    .split_whitespace()
                    .next()
                    .map(|s| s.trim_end_matches(',').to_string())
                    .filter(|s| !s.is_empty());
                return MultiwfnVersionInfo {
                    version: ver_tok.clone(),
                    release_date: ver_tok,
                    banner_line: Some(trimmed.to_string()),
                };
            }
            let mut parts = after_ver.splitn(2, ',');
            let version = parts
                .next()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let release_date = parts.next().and_then(|rest| {
                let r_lower = rest.to_ascii_lowercase();
                for marker in ["update date:", "release date:", "date:"] {
                    if let Some(idx) = r_lower.find(marker) {
                        let d = rest[idx + marker.len()..].trim();
                        if !d.is_empty() {
                            return Some(d.to_string());
                        }
                    }
                }
                None
            });
            return MultiwfnVersionInfo {
                version,
                release_date,
                banner_line: Some(trimmed.to_string()),
            };
        }
    }
    MultiwfnVersionInfo::default()
}

async fn probe_multiwfn_banner_exe(mwfn_exe: &Path) -> MultiwfnVersionInfo {
    let mut cmd = Command::new(mwfn_exe);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = mwfn_exe.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(child) = cmd.spawn() else {
        return MultiwfnVersionInfo::default();
    };
    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output()).await
    else {
        return MultiwfnVersionInfo::default();
    };
    let text = decode_process_bytes(&out.stdout);
    parse_multiwfn_banner(&text)
}

/// Discover locally installed Gaussian `formchk` executables across Multiwfn's `settings.ini`,
/// `GAUSS_EXEDIR`, `PATH`, and standard OS roots (zero hardcoded personal paths).
pub(crate) fn discover_gaussian_formchk_candidates(multiwfn_path: Option<&str>) -> Vec<PathBuf> {
    let exe_name = if cfg!(windows) { "formchk.exe" } else { "formchk" };
    let mut found: Vec<PathBuf> = Vec::new();
    let mut seen: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();

    let mut push_if_file = |cand: PathBuf| {
        if cand.is_file() {
            let key = fs::canonicalize(&cand).unwrap_or_else(|_| cand.clone());
            if seen.insert(key) {
                found.push(cand);
            }
        }
    };

    // 1. Multiwfn settings.ini `formchkpath=`
    if let Some(mwfn) = multiwfn_path {
        if let Some(ini) = Path::new(mwfn).parent().map(|d| d.join("settings.ini")) {
            if let Ok(content) = fs::read_to_string(ini) {
                for line in content.lines() {
                    let trimmed = line.trim();
                    let lower = trimmed.to_ascii_lowercase();
                    if let Some(rest) = lower.strip_prefix("formchkpath=") {
                        let raw_val = &trimmed[trimmed.len() - rest.len()..];
                        let val = raw_val
                            .split("//")
                            .next()
                            .unwrap_or("")
                            .trim()
                            .trim_matches('"')
                            .trim_matches('\'');
                        if !val.is_empty() {
                            push_if_file(PathBuf::from(val));
                        }
                    }
                }
            }
        }
    }

    // 2. GAUSS_EXEDIR / G16ROOT env vars
    for env_key in ["GAUSS_EXEDIR", "G16ROOT", "G09ROOT"] {
        if let Some(val) = std::env::var_os(env_key) {
            for dir in std::env::split_paths(&val) {
                push_if_file(dir.join(exe_name));
                push_if_file(dir.join("g16").join(exe_name));
            }
        }
    }

    // 3. PATH
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            push_if_file(dir.join(exe_name));
        }
    }

    found
}

/// Convert a Gaussian `.chk` binary checkpoint file into an ASCII-safe `.fchk` inside an isolated workspace dir.
async fn convert_gaussian_chk_to_fchk(
    chk_path: &Path,
    work_dir_root: &str,
    multiwfn_path: Option<&str>,
) -> Result<PathBuf, String> {
    let candidates = discover_gaussian_formchk_candidates(multiwfn_path);
    if candidates.is_empty() {
        return Err("本机未探测到 formchk 可执行文件".to_string());
    }

    let conv_dir = PathBuf::from(work_dir_root)
        .join("gaussian_converted")
        .join(format!("chk_{}", &Uuid::new_v4().simple().to_string()[..8]));
    fs::create_dir_all(&conv_dir).map_err(|e| format!("创建 formchk 转换目录失败: {e}"))?;
    let staged_chk = conv_dir.join("wavecraft_g16.chk");
    let out_fchk = conv_dir.join("wavecraft_g16.fchk");
    fs::copy(chk_path, &staged_chk).map_err(|e| format!("复制 .chk 到临时目录失败: {e}"))?;

    let mut errors = Vec::new();
    for fchk_bin in &candidates {
        let _ = fs::remove_file(&out_fchk);
        match run_orca_cli(fchk_bin, &["wavecraft_g16.chk", "wavecraft_g16.fchk"], &conv_dir, 60).await {
            Ok(_) if out_fchk.is_file() && fs::metadata(&out_fchk).map(|m| m.len()).unwrap_or(0) > 64 => {
                let _ = fs::remove_file(&staged_chk);
                return Ok(out_fchk);
            }
            Ok(out) => errors.push(format!(
                "{} 未生成有效 .fchk ({})",
                fchk_bin.display(),
                out.lines().last().unwrap_or("").trim()
            )),
            Err(e) => errors.push(e),
        }
    }
    let _ = fs::remove_dir_all(&conv_dir);
    Err(errors.join(" ; "))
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
        .kill_on_drop(true)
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

/// Optional per-run Multiwfn `settings.ini` overrides.
#[derive(Debug, Clone, Default)]
pub struct MultiwfnSettingsOverrides {
    /// Value for Multiwfn's `ESPrhoiso`: evaluate ESP only on grid layers around the electron
    /// density isosurface of this value (exact at isosurface vertices when paired with `esprhonlay=1`).
    pub esprhoiso: Option<f64>,
    /// Value for `ESPrhonlay` (number of boundary grid layers around the isosurface).
    pub esprhonlay: Option<u32>,
    /// Force `cubegenpath= none` so Multiwfn's built-in ESP evaluator (and `ESPrhoiso`) is used.
    pub force_internal_esp: bool,
}

/// Safely rewrite Multiwfn's `settings.ini` for headless CLI execution and virtual-memory protection.
///
/// - Forces `isilent= 1` so Dislin GUI popups never block.
/// - Applies `nthreads` (capped to `<= 4` in `low_mem_mode`).
/// - Caps `ompstacksize` to `100_000_000` (100 MB/thread) normally or `64_000_000` (64 MB/thread)
///   in `low_mem_mode` so 8+ threads never reserve multi-GB virtual stack upfront.
/// - In `low_mem_mode` (triggered automatically after `forrtl: severe (41)`), forces `iESPcode= 1`
///   (Multiwfn internal non-LIBRETA ESP code) to eliminate LIBRETA multi-GB GTF-pair allocation.
pub fn patch_settings_ini_text(ini_text: &str, threads: usize, low_mem_mode: bool) -> String {
    patch_settings_ini_text_with_overrides(
        ini_text,
        threads,
        low_mem_mode,
        &MultiwfnSettingsOverrides::default(),
    )
}

/// Same as [`patch_settings_ini_text`], plus optional per-run overrides.
pub fn patch_settings_ini_text_with_overrides(
    ini_text: &str,
    threads: usize,
    low_mem_mode: bool,
    overrides: &MultiwfnSettingsOverrides,
) -> String {
    let eff_threads = if low_mem_mode {
        threads.clamp(1, 4)
    } else {
        threads.clamp(1, 32)
    };
    let max_stack: u64 = if low_mem_mode { 64_000_000 } else { 100_000_000 };
    let mut saw_silent = false;
    let mut saw_threads = false;
    let mut saw_stack = false;
    let mut saw_iesp = false;
    let mut saw_cubegen = false;
    let mut saw_esprhoiso = false;
    let mut saw_esprhonlay = false;
    let internal_esp = low_mem_mode || overrides.force_internal_esp;

    let mut out_lines: Vec<String> = Vec::new();
    for line in ini_text.lines() {
        let trimmed = line.trim_start();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("isilent=") {
            saw_silent = true;
            out_lines.push("  isilent= 1".to_string());
        } else if lower.starts_with("nthreads=") {
            saw_threads = true;
            out_lines.push(format!("  nthreads= {eff_threads}"));
        } else if lower.starts_with("ompstacksize=") {
            saw_stack = true;
            let current_val = trimmed
                .split_once('=')
                .and_then(|(_, rhs)| rhs.split("//").next())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(400_000_000);
            let safe_val = current_val.min(max_stack).max(16_000_000);
            out_lines.push(format!("  ompstacksize= {safe_val}"));
        } else if lower.starts_with("iespcode=") && low_mem_mode {
            saw_iesp = true;
            out_lines.push("  iESPcode= 1".to_string());
        } else if lower.starts_with("cubegenpath=") && internal_esp {
            saw_cubegen = true;
            out_lines.push("  cubegenpath= none".to_string());
        } else if lower.starts_with("esprhoiso=") {
            if let Some(v) = overrides.esprhoiso {
                saw_esprhoiso = true;
                out_lines.push(format!("  ESPrhoiso= {v}"));
            } else {
                out_lines.push(line.to_string());
            }
        } else if lower.starts_with("esprhonlay=") {
            if let Some(n) = overrides.esprhonlay {
                saw_esprhonlay = true;
                out_lines.push(format!("  ESPrhonlay= {n}"));
            } else {
                out_lines.push(line.to_string());
            }
        } else {
            out_lines.push(line.to_string());
        }
    }

    if !saw_silent {
        out_lines.push("  isilent= 1".to_string());
    }
    if !saw_threads {
        out_lines.push(format!("  nthreads= {eff_threads}"));
    }
    if !saw_stack {
        out_lines.push(format!("  ompstacksize= {max_stack}"));
    }
    if low_mem_mode && !saw_iesp {
        out_lines.push("  iESPcode= 1".to_string());
    }
    if internal_esp && !saw_cubegen {
        out_lines.push("  cubegenpath= none".to_string());
    }
    if let Some(v) = overrides.esprhoiso {
        if !saw_esprhoiso {
            out_lines.push(format!("  ESPrhoiso= {v}"));
        }
    }
    if let Some(n) = overrides.esprhonlay {
        if !saw_esprhonlay {
            out_lines.push(format!("  ESPrhonlay= {n}"));
        }
    }
    out_lines.join("\n") + "\n"
}

/// Dynamically discover Gaussian `cubegen` binary at runtime (via `GAUSS_EXEDIR` or `PATH`, zero hardcoded paths).
fn discover_cubegen_exe() -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "cubegen.exe" } else { "cubegen" };
    if let Ok(gdir) = std::env::var("GAUSS_EXEDIR") {
        let p = PathBuf::from(gdir.trim()).join(exe_name);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn write_safe_settings_ini(
    mwfn_path: &str,
    run_dir: &Path,
    threads: usize,
    disable_cubegen: bool,
    low_mem_mode: bool,
    overrides: &MultiwfnSettingsOverrides,
) {
    let orig_text = Path::new(mwfn_path)
        .parent()
        .map(|p| p.join("settings.ini"))
        .filter(|p| p.is_file())
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_default();
    // Multiwfn forwards the `nthreads` setting to the Gaussian cubegen utility, and cubegen
    // reserves per-thread memory before computing the ESP at fitting points. Large thread
    // counts make cubegen fail with an out-of-memory error (routine ShPair-CalcS2-2), so cap
    // the thread count when cubegen is going to be used.
    let mut eff_threads = threads;
    if !disable_cubegen
        && !low_mem_mode
        && !overrides.force_internal_esp
        && discover_cubegen_exe().is_some()
    {
        eff_threads = eff_threads.min(4);
    }
    let mut patched =
        patch_settings_ini_text_with_overrides(&orig_text, eff_threads, low_mem_mode, overrides);
    if disable_cubegen {
        let mut saw = false;
        let mut replaced_lines = Vec::new();
        for line in patched.lines() {
            if line.trim_start().to_ascii_lowercase().starts_with("cubegenpath=") {
                saw = true;
                replaced_lines.push("  cubegenpath= none".to_string());
            } else {
                replaced_lines.push(line.to_string());
            }
        }
        if !saw {
            replaced_lines.push("  cubegenpath= none".to_string());
        }
        patched = replaced_lines.join("\n") + "\n";
    } else if !low_mem_mode
        && !overrides.force_internal_esp
        && patched.to_ascii_lowercase().contains("cubegenpath= none")
    {
        // If settings.ini has `cubegenpath= none` and Gaussian cubegen is in GAUSS_EXEDIR/PATH, wire it automatically for faster ESP
        if let Some(cg) = discover_cubegen_exe() {
            let cg_str = cg.to_string_lossy();
            let mut replaced_lines = Vec::new();
            for line in patched.lines() {
                if line.trim_start().to_ascii_lowercase().starts_with("cubegenpath=") {
                    replaced_lines.push(format!("  cubegenpath= \"{cg_str}\""));
                } else {
                    replaced_lines.push(line.to_string());
                }
            }
            patched = replaced_lines.join("\n") + "\n";
        }
    }
    let _ = fs::write(run_dir.join("settings.ini"), patched);
}

fn scan_workdir_files(dir: &Path, task_name: &str, task_id: &str) -> Vec<GeneratedFileInfo> {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return files;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        if name.is_empty() || name.eq_ignore_ascii_case("settings.ini") {
            continue;
        }
        let extension = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let meta = fs::metadata(&p).ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let created_at = meta
            .and_then(|m| m.modified().ok())
            .map(|st| chrono::DateTime::<Utc>::from(st).to_rfc3339())
            .unwrap_or_else(|| Utc::now().to_rfc3339());
        files.push(GeneratedFileInfo {
            name,
            path: p.to_string_lossy().to_string(),
            extension,
            size_bytes,
            task_name: task_name.to_string(),
            task_id: task_id.to_string(),
            created_at,
            molecule_name: String::new(),
        });
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    files
}

/// Extract numeric percentage (0.0..=100.0) from Multiwfn progress output lines like `Progress: [###...] 45.2 %`.
pub fn extract_progress_pct(line: &str) -> Option<f32> {
    let pct_idx = line.rfind('%')?;
    let prefix = &line[..pct_idx];
    let num_str: String = prefix
        .chars()
        .rev()
        .skip_while(|c| c.is_whitespace())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if num_str.is_empty() {
        return None;
    }
    let val = num_str.parse::<f32>().ok()?;
    if (0.0..=100.0).contains(&val) {
        Some(val)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_patch_settings_ini_low_mem_and_progress_parser() {
        let sample = "  isilent= 0 // silent\n  nthreads= 8 // parallel\n  ompstacksize= 400000000 // stack\n  cubegenpath= \"/opt/g16/cubegen\"\n  iESPcode= 2 // Libreta\n";
        let normal = patch_settings_ini_text(sample, 8, false);
        assert!(normal.contains("isilent= 1"));
        assert!(normal.contains("nthreads= 8"));
        assert!(normal.contains("ompstacksize= 100000000"));
        assert!(normal.contains("iESPcode= 2"));
        assert!(normal.contains("cubegenpath= \"/opt/g16/cubegen\""));

        let low_mem = patch_settings_ini_text(sample, 8, true);
        assert!(low_mem.contains("isilent= 1"));
        assert!(low_mem.contains("nthreads= 4"));
        assert!(low_mem.contains("ompstacksize= 64000000"));
        assert!(low_mem.contains("iESPcode= 1"));
        assert!(low_mem.contains("cubegenpath= none"));

        assert_eq!(extract_progress_pct("Progress: [#####-----]   48.5 %"), Some(48.5));
        assert_eq!(extract_progress_pct("Completed 100%"), Some(100.0));
        assert_eq!(extract_progress_pct("Normal text without percent"), None);
    }

    #[test]
    fn test_patch_settings_ini_esprhoiso_and_internal_esp_overrides() {
        let sample = "  isilent= 0 // silent\n  nthreads= 8 // parallel\n  ompstacksize= 400000000 // stack\n  cubegenpath= \"/opt/g16/cubegen\"\n  iESPcode= 2 // Libreta\n  ESPrhoiso= 0 // shell\n  ESPrhonlay= 1 // layers\n";
        let overrides = MultiwfnSettingsOverrides {
            esprhoiso: Some(0.001),
            esprhonlay: Some(1),
            force_internal_esp: true,
        };
        let out = patch_settings_ini_text_with_overrides(sample, 8, false, &overrides);
        assert!(out.contains("cubegenpath= none"));
        assert!(out.contains("ESPrhoiso= 0.001"));
        assert!(out.contains("ESPrhonlay= 1"));
        assert!(out.contains("iESPcode= 2"));
        assert!(out.contains("nthreads= 8"));

        // Low-memory retry still keeps the shell override and switches to iESPcode=1.
        let low_mem = patch_settings_ini_text_with_overrides(sample, 8, true, &overrides);
        assert!(low_mem.contains("iESPcode= 1"));
        assert!(low_mem.contains("nthreads= 4"));
        assert!(low_mem.contains("ESPrhoiso= 0.001"));
        assert!(low_mem.contains("ESPrhonlay= 1"));
        assert!(low_mem.contains("cubegenpath= none"));

        // Missing keys are appended so Multiwfn still sees the override.
        let appended = patch_settings_ini_text_with_overrides("  isilent= 0\n", 8, false, &overrides);
        assert!(appended.contains("ESPrhoiso= 0.001"));
        assert!(appended.contains("ESPrhonlay= 1"));
        assert!(appended.contains("cubegenpath= none"));

        // Default overrides must not alter the user's existing settings.ini values.
        let unchanged = patch_settings_ini_text_with_overrides(
            sample,
            8,
            false,
            &MultiwfnSettingsOverrides::default(),
        );
        assert!(unchanged.contains("ESPrhoiso= 0"));
        assert!(unchanged.contains("cubegenpath= \"/opt/g16/cubegen\""));
        assert!(unchanged.contains("iESPcode= 2"));
    }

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

        let b1 = parse_multiwfn_banner(" Multiwfn -- A Multifunctional Wavefunction Analyzer\n Version 3.8, update date: 2026-Jan-7\n");
        assert_eq!(b1.version.as_deref(), Some("3.8"));
        assert_eq!(b1.release_date.as_deref(), Some("2026-Jan-7"));

        let b2 = parse_multiwfn_banner(" Multiwfn -- A Multifunctional Wavefunction Analyzer\n Version 2026.12.11 (release date is the same as version name)\n");
        assert_eq!(b2.version.as_deref(), Some("2026.12.11"));
        assert_eq!(b2.release_date.as_deref(), Some("2026.12.11"));

        let b2 = parse_multiwfn_banner(" Version 3.8(dev), release date: 2024-Oct-15\n");
        assert_eq!(b2.version.as_deref(), Some("3.8(dev)"));
        assert_eq!(b2.release_date.as_deref(), Some("2024-Oct-15"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_active_run_guard_cleans_up_on_drop() {
        let engine = MultiwfnEngine::new(WaveCraftConfig::default());
        let (tx, _rx) = tokio::sync::oneshot::channel();
        {
            let mut active = engine.active_runs.write().await;
            active.insert(
                "ghost_task_1".to_string(),
                ActiveTaskSlot {
                    progress: ActiveTaskProgress {
                        task_id: "ghost_task_1".to_string(),
                        name: "test".to_string(),
                        input_file: "mol.fchk".to_string(),
                        started_at: "now".to_string(),
                        elapsed_ms: 0,
                        latest_line: "running".to_string(),
                        progress_pct: None,
                        low_mem_retry: false,
                    },
                    started_instant: Instant::now(),
                    cancel_tx: Some(tx),
                },
            );
        }
        assert_eq!(engine.list_active_tasks().await.len(), 1);
        {
            // Simulate Axum dropping an in-flight handler future on browser reload/disconnect
            let _guard = ActiveRunGuard::new(Arc::clone(&engine.active_runs), "ghost_task_1".to_string());
        }
        assert_eq!(
            engine.list_active_tasks().await.len(),
            0,
            "ActiveRunGuard Drop must remove cancelled task from active_runs"
        );
    }
}
