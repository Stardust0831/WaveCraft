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
            }
        }
        None
    }

    pub fn detect_multiwfn_path() -> Option<String> {
        let mut candidates: Vec<PathBuf> = Vec::new();

        // 1. Explicit environment variables (file path or installation directory)
        for env_key in ["WAVECRAFT_MULTIWFN_PATH", "MULTIWFN_EXE", "Multiwfnpath", "MULTIWFN_PATH"] {
            if let Ok(env_val) = env::var(env_key) {
                let trimmed = env_val.trim();
                if !trimmed.is_empty() {
                    let p = PathBuf::from(trimmed);
                    if p.is_file() {
                        candidates.push(p);
                    } else if p.is_dir() {
                        if let Some(found) = Self::detect_multiwfn_in_dir(&p) {
                            candidates.push(found);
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
                        candidates.push(p);
                    }
                }
            }
        }

        // 3. Executable directory, current working directory, and parent directory
        let mut search_roots: Vec<PathBuf> = Vec::new();
        if let Ok(exe_dir) = env::current_exe() {
            if let Some(dir) = exe_dir.parent() {
                search_roots.push(dir.to_path_buf());
                if let Some(parent) = dir.parent() {
                    search_roots.push(parent.to_path_buf());
                }
            }
        }
        if let Ok(cwd) = env::current_dir() {
            search_roots.push(cwd.clone());
            if let Some(parent) = cwd.parent() {
                search_roots.push(parent.to_path_buf());
            }
        }

        // 4. Standard Unix / macOS user & system installation directories
        #[cfg(not(windows))]
        {
            if let Ok(home) = env::var("HOME") {
                let home_path = PathBuf::from(home);
                search_roots.push(home_path.clone());
                search_roots.push(home_path.join("software"));
                search_roots.push(home_path.join("apps"));
                search_roots.push(home_path.join(".local").join("bin"));
            }
            search_roots.push(PathBuf::from("/usr/local/bin"));
            search_roots.push(PathBuf::from("/opt"));
            #[cfg(target_os = "macos")]
            search_roots.push(PathBuf::from("/Applications"));
        }

        for root in search_roots {
            if let Some(found) = Self::detect_multiwfn_in_dir(&root) {
                candidates.push(found);
            }
        }

        for candidate in candidates {
            if candidate.exists() && candidate.is_file() {
                let resolved = fs::canonicalize(&candidate).unwrap_or(candidate);
                let s = resolved.to_string_lossy().to_string();
                let clean = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                return Some(clean);
            }
        }
        None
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
}
