use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn default_zero_u64() -> u64 {
    0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaveCraftConfig {
    pub multiwfn_path: Option<String>,
    pub examples_dir: Option<String>,
    pub default_threads: usize,
    /// Default Multiwfn calculation timeout in seconds. `0` means unlimited (run until
    /// completion or manual cancellation, matching native Multiwfn behavior).
    #[serde(default = "default_zero_u64")]
    pub multiwfn_timeout_secs: u64,
    pub work_dir_root: String,
    pub recent_files: Vec<String>,
    pub theme: String,
    pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultiwfnDetection {
    pub found: bool,
    pub path: Option<String>,
    pub source: String,
    pub searched_roots: Vec<String>,
    pub env_vars_checked: Vec<String>,
    pub env_vars_set: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExampleFileInfo {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub category: String,
    pub extension: String,
    pub size_bytes: u64,
}

impl Default for WaveCraftConfig {
    fn default() -> Self {
        let detected_threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 16))
            .unwrap_or(4);
        Self {
            multiwfn_path: Self::detect_multiwfn_path(),
            examples_dir: Self::detect_examples_dir(),
            default_threads: detected_threads,
            multiwfn_timeout_secs: 0,
            work_dir_root: Self::default_work_dir_root(),
            recent_files: Vec::new(),
            theme: "quantum-obsidian".to_string(),
            language: "zh-CN".to_string(),
        }
    }
}

impl WaveCraftConfig {
    /// Resolve writable application data directory:
    /// 1. Explicit `WAVECRAFT_DATA_DIR` env var
    /// 2. Current directory when running inside a WaveCraft source repository (`Cargo.toml` present)
    /// 3. OS user data directory (`%LOCALAPPDATA%\WaveCraft` on Windows, `$XDG_DATA_HOME/wavecraft` or `~/.wavecraft` on Unix)
    ///    so `pip install wavecraft-gui && wavecraft` never writes into read-only `site-packages` or random working dirs.
    pub fn data_root_dir() -> PathBuf {
        if let Ok(custom) = env::var("WAVECRAFT_DATA_DIR") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        if let Ok(cwd) = env::current_dir() {
            if cwd.join("Cargo.toml").is_file() {
                return cwd;
            }
        }
        #[cfg(windows)]
        {
            if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
                if !local_app_data.trim().is_empty() {
                    return PathBuf::from(local_app_data).join("WaveCraft");
                }
            }
            if let Ok(profile) = env::var("USERPROFILE") {
                if !profile.trim().is_empty() {
                    return PathBuf::from(profile).join(".wavecraft");
                }
            }
        }
        #[cfg(not(windows))]
        {
            if let Ok(xdg) = env::var("XDG_DATA_HOME") {
                if !xdg.trim().is_empty() {
                    return PathBuf::from(xdg).join("wavecraft");
                }
            }
            if let Ok(home) = env::var("HOME") {
                if !home.trim().is_empty() {
                    return PathBuf::from(home).join(".wavecraft");
                }
            }
        }
        env::temp_dir().join("WaveCraft")
    }

    pub fn default_work_dir_root() -> String {
        let dir = Self::data_root_dir().join("workspace_runs");
        let _ = fs::create_dir_all(&dir);
        dir.to_string_lossy().to_string()
    }

    pub fn config_file_path() -> PathBuf {
        Self::data_root_dir()
            .join("config")
            .join("wavecraft_config.json")
    }

    pub fn load_or_create() -> Self {
        let path = Self::config_file_path();
        if path.exists() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(mut cfg) = serde_json::from_str::<WaveCraftConfig>(&content) {
                    if cfg
                        .multiwfn_path
                        .as_ref()
                        .is_none_or(|p| !Path::new(p).exists())
                    {
                        cfg.multiwfn_path = Self::detect_multiwfn_path();
                    }
                    if cfg
                        .examples_dir
                        .as_ref()
                        .is_none_or(|p| !Path::new(p).exists())
                    {
                        cfg.examples_dir = Self::detect_examples_dir();
                    }
                    if cfg.work_dir_root.trim().is_empty() {
                        cfg.work_dir_root = Self::default_work_dir_root();
                    }
                    let _ = fs::create_dir_all(&cfg.work_dir_root);
                    return cfg;
                }
            }
        }
        let cfg = Self::default();
        let _ = cfg.save();
        cfg
    }

    pub fn save(&self) -> Result<(), String> {
        let path = Self::config_file_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建配置目录: {e}"))?;
        }
        let json =
            serde_json::to_string_pretty(self).map_err(|e| format!("序列化配置失败: {e}"))?;
        fs::write(&path, json).map_err(|e| format!("写入配置失败: {e}"))?;
        Ok(())
    }

    pub fn platform_multiwfn_binary_names() -> &'static [&'static str] {
        #[cfg(windows)]
        {
            &["Multiwfn.exe", "Multiwfn_noGUI.exe", "multiwfn.exe"]
        }
        #[cfg(not(windows))]
        {
            &["Multiwfn_noGUI", "Multiwfn", "multiwfn_nogui", "multiwfn"]
        }
    }

    pub fn detect_multiwfn_in_dir(dir: &Path) -> Option<PathBuf> {
        if !dir.exists() || !dir.is_dir() {
            return None;
        }
        for name in Self::platform_multiwfn_binary_names() {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
        // Also inspect immediate Multiwfn* subdirectories (e.g., Multiwfn_3.8_bin_Win64, Multiwfn_3.8_dev_bin_Linux_noGUI)
        // and one extra level down (e.g., X:\Multiwfn\Multiwfn_3.8_bin_Win64\Multiwfn.exe) so users who
        // unpack the official archive into a folder named `Multiwfn` are detected without manual configuration.
        if let Ok(entries) = fs::read_dir(dir) {
            let mut subdirs: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.is_dir()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.to_lowercase().contains("multiwfn"))
                })
                .collect();
            subdirs.sort();
            for sub in subdirs {
                for name in Self::platform_multiwfn_binary_names() {
                    let p = sub.join(name);
                    if p.is_file() {
                        return Some(p);
                    }
                }
                if let Ok(inner) = fs::read_dir(&sub) {
                    let mut inner_dirs: Vec<PathBuf> = inner
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| {
                            p.is_dir()
                                && p.file_name()
                                    .and_then(|n| n.to_str())
                                    .is_some_and(|n| {
                                        let l = n.to_lowercase();
                                        l.contains("multiwfn") || l.contains("bin")
                                    })
                        })
                        .collect();
                    inner_dirs.sort();
                    for inner_dir in inner_dirs {
                        for name in Self::platform_multiwfn_binary_names() {
                            let p = inner_dir.join(name);
                            if p.is_file() {
                                return Some(p);
                            }
                        }
                    }
                }
            }
        }
        None
    }

    /// Common user / system roots scanned for a local Multiwfn installation when no
    /// environment variable or PATH entry is configured. Always includes the process
    /// executable directory and current working directory (plus parents).
    pub fn multiwfn_search_roots() -> Vec<PathBuf> {
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = env::current_exe() {
            if let Some(dir) = exe.parent() {
                roots.push(dir.to_path_buf());
                if let Some(parent) = dir.parent() {
                    roots.push(parent.to_path_buf());
                }
            }
        }
        if let Ok(cwd) = env::current_dir() {
            roots.push(cwd.clone());
            if let Some(parent) = cwd.parent() {
                roots.push(parent.to_path_buf());
            }
        }
        #[cfg(windows)]
        {
            for key in ["USERPROFILE", "LOCALAPPDATA"] {
                if let Ok(base) = env::var(key) {
                    let base = base.trim();
                    if !base.is_empty() {
                        let p = PathBuf::from(base);
                        if key == "USERPROFILE" {
                            roots.push(p.clone());
                            roots.push(p.join("Multiwfn"));
                            roots.push(p.join("Downloads"));
                            roots.push(p.join("Desktop"));
                            roots.push(p.join("Documents"));
                            roots.push(p.join("software"));
                            roots.push(p.join("apps"));
                        } else {
                            roots.push(p.join("Programs"));
                            roots.push(p.join("Multiwfn"));
                        }
                    }
                }
            }
            // Scan top-level directories of common local drives (C..H) plus their common
            // install folders so portable copies such as `X:\Multiwfn` or
            // `X:\software\Multiwfn_3.8_bin_Win64` are picked up automatically.
            for letter in ['C', 'D', 'E', 'F', 'G', 'H'] {
                let root = PathBuf::from(format!("{letter}:\\"));
                if root.exists() {
                    roots.push(root.clone());
                    for sub in [
                        "software",
                        "apps",
                        "tools",
                        "chem",
                        "Program Files",
                        "Program Files (x86)",
                    ] {
                        let sub_path = root.join(sub);
                        if sub_path.is_dir() {
                            roots.push(sub_path);
                        }
                    }
                }
            }
        }
        #[cfg(not(windows))]
        {
            if let Ok(home) = env::var("HOME") {
                let home_path = PathBuf::from(home);
                roots.push(home_path.clone());
                roots.push(home_path.join("Multiwfn"));
                roots.push(home_path.join("software"));
                roots.push(home_path.join("apps"));
                roots.push(home_path.join(".local").join("bin"));
            }
            roots.push(PathBuf::from("/usr/local/bin"));
            roots.push(PathBuf::from("/opt"));
            #[cfg(target_os = "macos")]
            roots.push(PathBuf::from("/Applications"));
        }
        // De-duplicate while preserving order
        let mut unique = Vec::new();
        for r in roots {
            if !unique.contains(&r) {
                unique.push(r);
            }
        }
        unique
    }

    pub fn detect_multiwfn_detailed() -> MultiwfnDetection {
        let mut candidates: Vec<(PathBuf, String)> = Vec::new();
        let env_keys = [
            "WAVECRAFT_MULTIWFN_PATH",
            "MULTIWFN_EXE",
            "Multiwfnpath",
            "MULTIWFN_PATH",
        ];
        let mut env_vars_set: Vec<String> = Vec::new();

        // 1. Explicit environment variables (file path or installation directory)
        for env_key in env_keys {
            if let Ok(env_val) = env::var(env_key) {
                let trimmed = env_val.trim();
                if !trimmed.is_empty() {
                    env_vars_set.push(format!("{env_key}={trimmed}"));
                    let p = PathBuf::from(trimmed);
                    if p.is_file() {
                        candidates.push((p, format!("环境变量 {env_key}")));
                    } else if p.is_dir() {
                        if let Some(found) = Self::detect_multiwfn_in_dir(&p) {
                            candidates.push((found, format!("环境变量 {env_key}")));
                        }
                    }
                }
            }
        }

        // 2. System PATH lookup (works across Windows, Linux, and macOS)
        if let Some(path_os) = env::var_os("PATH") {
            for dir in env::split_paths(&path_os) {
                for name in Self::platform_multiwfn_binary_names() {
                    let p = dir.join(name);
                    if p.is_file() {
                        candidates.push((p, "系统 PATH".to_string()));
                    }
                }
            }
        }

        // 3. Executable directory, current working directory, common user/system roots,
        //    and (on Windows) top-level folders of local drives.
        let search_roots = Self::multiwfn_search_roots();
        let searched_roots: Vec<String> = search_roots
            .iter()
            .map(|r| r.to_string_lossy().to_string())
            .collect();
        for root in &search_roots {
            if let Some(found) = Self::detect_multiwfn_in_dir(root) {
                let parent = root.to_string_lossy().to_string();
                candidates.push((found, format!("自动扫描目录 {parent}")));
            }
        }

        for (candidate, source) in candidates {
            if candidate.exists() && candidate.is_file() {
                let resolved = fs::canonicalize(&candidate).unwrap_or(candidate);
                let s = resolved.to_string_lossy().to_string();
                let clean = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                return MultiwfnDetection {
                    found: true,
                    path: Some(clean),
                    source,
                    searched_roots,
                    env_vars_checked: env_keys.iter().map(|k| (*k).to_string()).collect(),
                    env_vars_set,
                };
            }
        }
        MultiwfnDetection {
            found: false,
            path: None,
            source: String::new(),
            searched_roots,
            env_vars_checked: env_keys.iter().map(|k| (*k).to_string()).collect(),
            env_vars_set,
        }
    }

    pub fn detect_multiwfn_path() -> Option<String> {
        Self::detect_multiwfn_detailed().path
    }

    pub fn detect_examples_dir() -> Option<String> {
        if let Ok(env_dir) = env::var("WAVECRAFT_EXAMPLES_DIR") {
            let p = PathBuf::from(env_dir.trim());
            if p.exists() && p.is_dir() {
                return Some(p.to_string_lossy().to_string());
            }
        }
        if let Some(mwfn_path) = Self::detect_multiwfn_path() {
            if let Some(parent) = Path::new(&mwfn_path).parent() {
                let examples = parent.join("examples");
                if examples.exists() && examples.is_dir() {
                    return Some(examples.to_string_lossy().to_string());
                }
            }
        }
        if let Ok(cwd) = env::current_dir() {
            let local_examples = cwd.join("examples");
            if local_examples.exists() && local_examples.is_dir() {
                return Some(local_examples.to_string_lossy().to_string());
            }
        }
        None
    }

    pub fn add_recent_file(&mut self, file_path: &str) {
        self.recent_files.retain(|x| x != file_path);
        self.recent_files.insert(0, file_path.to_string());
        if self.recent_files.len() > 16 {
            self.recent_files.truncate(16);
        }
    }

    pub fn list_example_files(&self) -> Vec<ExampleFileInfo> {
        let Some(dir) = &self.examples_dir else {
            return Vec::new();
        };
        let root = Path::new(dir);
        if !root.exists() {
            return Vec::new();
        }
        let supported_exts = [
            "fch", "fchk", "wfn", "wfx", "mwfn", "molden", "gbw", "chk", "pdb", "xyz", "cub",
            "cube", "out", "log", "gjf", "com", "mol", "cml",
        ];
        let mut items = Vec::new();
        collect_examples(root, root, 0, &supported_exts, &mut items);

        // Prioritize featured root molecules and spectroscopy/excited examples
        items.sort_by(|a, b| {
            let a_prio = example_priority(&a.relative_path);
            let b_prio = example_priority(&b.relative_path);
            a_prio
                .cmp(&b_prio)
                .then_with(|| a.relative_path.cmp(&b.relative_path))
        });
        items
    }
}

fn example_priority(rel: &str) -> u8 {
    let lower = rel.to_lowercase();
    if lower == "ch3cl.fchk"
        || lower == "benzene.fch"
        || lower == "h2o.fch"
        || lower == "oxirane.fchk"
        || lower == "co.fch"
    {
        return 0;
    }
    if !lower.contains('\\') && !lower.contains('/') {
        return 1;
    }
    if lower.starts_with("spectra") || lower.starts_with("excit") {
        return 2;
    }
    3
}

fn collect_examples(
    root: &Path,
    current: &Path,
    depth: usize,
    supported_exts: &[&str],
    out: &mut Vec<ExampleFileInfo>,
) {
    if depth > 2 || out.len() >= 1000 {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            dirs.push(path);
        } else if path.is_file() {
            files.push((path, entry.metadata().map(|m| m.len()).unwrap_or(0)));
        }
    }

    for (path, size_bytes) in files {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !supported_exts.contains(&ext.as_str()) {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let category = if let Some((first, _)) = rel.split_once('/') {
            first.to_string()
        } else {
            "基础波函数".to_string()
        };
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        out.push(ExampleFileInfo {
            name,
            path: path.to_string_lossy().to_string(),
            relative_path: rel,
            category,
            extension: ext,
            size_bytes,
        });
    }

    dirs.sort_by(|a, b| {
        let an = a.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
        let bn = b.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
        let prio = |n: &str| -> u8 {
            if n == "spectra" || n == "excit" || n == "dos" {
                0
            } else {
                1
            }
        };
        prio(&an).cmp(&prio(&bn)).then_with(|| an.cmp(&bn))
    });

    for path in dirs {
        let folder_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();
        if folder_name == "atomwfn" || folder_name == "scripts" || folder_name == "wfntmp" {
            continue;
        }
        collect_examples(root, &path, depth + 1, supported_exts, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_multiwfn_timeout_secs_defaults_to_unlimited_for_legacy_config() {
        // Config written by v4.0.23 and earlier has no `multiwfn_timeout_secs` key.
        let legacy = r#"{
            "multiwfn_path": null,
            "examples_dir": null,
            "default_threads": 8,
            "work_dir_root": "workspace_runs",
            "recent_files": [],
            "theme": "quantum-obsidian",
            "language": "zh-CN"
        }"#;
        let cfg: WaveCraftConfig = serde_json::from_str(legacy).expect("legacy config must parse");
        assert_eq!(cfg.multiwfn_timeout_secs, 0);
        assert_eq!(WaveCraftConfig::default().multiwfn_timeout_secs, 0);

        let mut explicit = cfg.clone();
        explicit.multiwfn_timeout_secs = 7200;
        let encoded = serde_json::to_string(&explicit).expect("config must serialize");
        assert!(encoded.contains("\"multiwfn_timeout_secs\":7200"));
        let decoded: WaveCraftConfig =
            serde_json::from_str(&encoded).expect("serialized config must parse");
        assert_eq!(decoded.multiwfn_timeout_secs, 7200);
    }

    #[test]
    fn test_detect_multiwfn_in_dir_finds_nested_layout() {
        let base = env::temp_dir().join(format!(
            "wavecraft_cfg_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let nested = base.join("Multiwfn").join("Multiwfn_3.8_bin_Win64");
        fs::create_dir_all(&nested).unwrap();
        let exe_name = WaveCraftConfig::platform_multiwfn_binary_names()[0];
        let exe_path = nested.join(exe_name);
        fs::write(&exe_path, b"stub").unwrap();

        let found = WaveCraftConfig::detect_multiwfn_in_dir(&base);
        assert!(found.is_some(), "nested Multiwfn layout should be detected");
        assert_eq!(found.unwrap().file_name().unwrap(), exe_name);

        let roots = WaveCraftConfig::multiwfn_search_roots();
        assert!(!roots.is_empty());
        let _ = fs::remove_dir_all(&base);
    }
}
