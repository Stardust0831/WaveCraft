use axum::{
    extract::State,
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use wavecraft_core::commands::CommandGenerator;
use wavecraft_core::parser::{parse_nci_points, parse_nci_points_raw_xy};

use crate::routes::docs::{discover_sobko_chunks_path, search_builtin_manual_snippets};
use crate::security::build_safe_llm_client;
use crate::state::{err_resp, resolve_timeout_value, ApiError, AppState};

fn normalize_base_url(u: &str) -> String {
    u.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub(crate) fn resolve_llm_defaults(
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

#[derive(Deserialize)]
pub(crate) struct AgentModelsReq {
    api_url: Option<String>,
    api_key: Option<String>,
}

pub(crate) async fn agent_models_handler(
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

pub(crate) async fn agent_bridges_handler() -> Json<serde_json::Value> {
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
pub(crate) fn resolve_windows_npm_cmd_shim(cmd_path: &Path) -> Option<(PathBuf, PathBuf)> {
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
pub(crate) struct CliBridgeResult {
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
pub(crate) struct AgentBridgeTestReq {
    provider: String,
    timeout_secs: Option<u64>,
    prompt: Option<String>,
}

pub(crate) async fn agent_bridge_test_handler(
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
pub(crate) struct AgentChatReq {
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

pub(crate) async fn agent_chat_handler(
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
