use axum::http::StatusCode;
use std::fs;
use std::net::{IpAddr, SocketAddr};
use std::path::{Component, Path, PathBuf};

pub(crate) fn strip_matching_outer_quotes(s: &str) -> &str {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].trim()
    } else {
        t
    }
}

pub(crate) fn validate_multiwfn_executable(path_str: &str) -> Result<(), String> {
    let clean = strip_matching_outer_quotes(path_str);
    let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
    let path = Path::new(clean);
    if !path.exists() || !path.is_file() {
        return Err("指定的 Multiwfn 可执行文件不存在或不是普通文件".to_string());
    }
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed = matches!(
        fname.as_str(),
        "multiwfn" | "multiwfn.exe" | "multiwfn_nogui" | "multiwfn_nogui.exe"
    );
    if !allowed {
        return Err(
            "安全拦截: multiwfn_path 仅允许指向 Multiwfn / Multiwfn_noGUI 可执行文件".to_string(),
        );
    }
    Ok(())
}

pub(crate) fn is_allowed_local_host(host_hdr: &str, port: u16) -> bool {
    let h = host_hdr.trim().to_ascii_lowercase();
    let (host_only, port_opt) = if let Some(rest) = h.strip_prefix('[') {
        let Some((ipv6, tail)) = rest.split_once(']') else {
            return false;
        };
        let p = match tail.strip_prefix(':') {
            Some(ps) => match ps.parse::<u16>() {
                Ok(v) => Some(v),
                Err(_) => return false,
            },
            None if tail.is_empty() => None,
            None => return false,
        };
        (ipv6, p)
    } else if let Some((host, ps)) = h.rsplit_once(':') {
        match ps.parse::<u16>() {
            Ok(v) => (host, Some(v)),
            Err(_) => return false,
        }
    } else {
        (h.as_str(), None)
    };
    if !matches!(host_only, "127.0.0.1" | "localhost" | "::1") {
        return false;
    }
    match port_opt {
        Some(p) => {
            #[cfg(debug_assertions)]
            {
                p == port || p == 5173
            }
            #[cfg(not(debug_assertions))]
            {
                p == port
            }
        }
        None => port == 80,
    }
}

pub(crate) fn is_allowed_local_origin(origin_hdr: &str, port: u16) -> bool {
    let o = origin_hdr.trim().to_ascii_lowercase();
    if o == format!("http://127.0.0.1:{port}") || o == format!("http://localhost:{port}") {
        return true;
    }
    #[cfg(debug_assertions)]
    {
        if o == "http://127.0.0.1:5173" || o == "http://localhost:5173" {
            return true;
        }
    }
    false
}

pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub(crate) fn verify_download_within_workdir(
    work_dir_root: &str,
    requested_path: &str,
) -> Result<PathBuf, StatusCode> {
    if requested_path.trim().is_empty() || requested_path.contains('\0') {
        return Err(StatusCode::BAD_REQUEST);
    }
    let root_canon = fs::canonicalize(work_dir_root).map_err(|_| StatusCode::FORBIDDEN)?;
    let target = PathBuf::from(requested_path);
    if !target.exists() || !target.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    let target_canon = fs::canonicalize(&target).map_err(|_| StatusCode::FORBIDDEN)?;
    if !target_canon.starts_with(&root_canon) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(target_canon)
}

pub(crate) fn sanitize_report_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
    {
        return Err("安全拦截: 自定义报告文件名包含非法路径分隔符或路径穿越序列".to_string());
    }
    let ext = Path::new(trimmed)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "md" | "html" | "txt") {
        return Err("安全拦截: 自定义报告仅允许导出为 .md / .html / .txt 格式".to_string());
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_export_target_dir(dir: &Path) -> Result<(), String> {
    let raw = dir.to_string_lossy();
    if raw.contains('\0') {
        return Err("目标保存路径包含非法空字节".to_string());
    }
    for comp in dir.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("安全拦截: 目标保存目录不允许包含路径穿越 (..)".to_string());
        }
        if let Component::Normal(seg) = comp {
            let s = seg.to_string_lossy().to_ascii_lowercase();
            if matches!(s.as_str(), ".git" | ".ssh" | "system32" | "etc") {
                return Err(format!("安全拦截: 禁止写入敏感系统/配置目录 ({s})"));
            }
        }
    }
    Ok(())
}

pub(crate) fn is_disallowed_llm_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback() {
                return false;
            }
            v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 0b0100_0000)
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return false;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_llm_ip(IpAddr::V4(mapped));
            }
            v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

pub(crate) async fn build_safe_llm_client(
    endpoint_url: &str,
    timeout_secs: u64,
) -> Result<(reqwest::Client, reqwest::Url), String> {
    let parsed = reqwest::Url::parse(endpoint_url)
        .map_err(|e| format!("无效的 LLM API URL 格式: {e}"))?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("安全拦截: LLM API URL 仅允许 http:// 或 https:// 协议".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("安全拦截: LLM API URL 禁止内嵌凭据".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "无效的 LLM API URL: 缺少主机名".to_string())?
        .to_string();
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "无效的 LLM API URL: 无法解析端口".to_string())?;

    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none());

    let trimmed_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip_lit) = trimmed_host.parse::<IpAddr>() {
        if is_disallowed_llm_ip(ip_lit) {
            return Err(format!(
                "安全拦截 (SSRF 防护): 禁止请求内网/链路本地/元数据地址 ({ip_lit})"
            ));
        }
        if scheme == "http" && !ip_lit.is_loopback() {
            return Err("安全拦截: 非本机回环 LLM 接口必须使用 https:// 加密传输".to_string());
        }
    } else {
        let lower_host = host.to_ascii_lowercase();
        if lower_host == "metadata.google.internal" || lower_host.ends_with(".internal") {
            return Err("安全拦截 (SSRF 防护): 禁止访问云元数据内部域名".to_string());
        }
        let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| format!("安全拦截: LLM 域名 DNS 解析失败 (Fail-Closed): {e}"))?
            .collect();
        if addrs.is_empty() {
            return Err("安全拦截: LLM 域名未返回有效 IP 地址".to_string());
        }
        for sa in &addrs {
            if is_disallowed_llm_ip(sa.ip()) {
                return Err(format!(
                    "安全拦截 (SSRF 防护): 域名 {host} 解析到受限内网/元数据地址 ({})",
                    sa.ip()
                ));
            }
            if scheme == "http" && !sa.ip().is_loopback() {
                return Err("安全拦截: 远程 LLM 域名必须使用 https:// 加密传输".to_string());
            }
        }
        builder = builder.resolve(&host, addrs[0]);
    }

    let client = builder
        .build()
        .map_err(|e| format!("HTTP Client 构造失败: {e}"))?;
    Ok((client, parsed))
}
