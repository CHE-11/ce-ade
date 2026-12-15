use super::*;
use serde_json::json;
use std::time::Duration;

#[cfg(test)]
mod tests;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Memory {
    pub port: u16,
    pub bank: String,
    pub recall: bool,
    pub capture: bool,
    pub tools: bool,
    pub files: bool,
}

pub fn bank(project: &str) -> String {
    let id = project.bytes().fold(14695981039346656037u64, |v, b| {
        (v ^ b as u64).wrapping_mul(1099511628211)
    });
    format!("ce-ade-{id:016x}")
}

#[tauri::command]
pub async fn plugin_memory(
    app: AppHandle,
    project: String,
    agent: String,
    action: String,
    text: String,
    turn_id: Option<String>,
) -> Result<String, String> {
    lifecycle::during(turn_id, memory_request(app, project, agent, action, text)).await
}

async fn memory_request(
    app: AppHandle, project: String, agent: String, action: String, text: String,
) -> Result<String, String> {
    if project.is_empty() || text.trim().is_empty() {
        return Ok(String::new());
    }
    let receipts = retention::root_dir(&app)?;
    let plugins = plugins_list(app).await?;
    request_for(&plugins, &project, &agent, &action, &text, &receipts).await
}

async fn request_for(
    plugins: &[Plugin], project: &str, agent: &str, action: &str, text: &str, receipts: &Path,
) -> Result<String, String> {
    let capture = action != "recall";
    let Some((claude, m)) = plugins.iter().find_map(|p| {
        if !enabled(&p.config, &project, &agent) {
            return None;
        }
        let claude = match p.current.info.id.as_str() {
            "thedotmack/claude-mem" => true,
            "hindsightai/hindsight" => false,
            _ => return None,
        };
        let m = p.config.memory.get(project)?;
        let allowed=match action {
            "recall"=>m.recall,
            "capture"=>m.capture,
            "tools"=>m.tools,
            "files"=>m.files,
            _=>false,
        };
        (m.port >= 1024 && allowed).then_some((claude, m))
    }) else {
        return Ok(String::new());
    };
    let bank = checked_bank(project, m)?;
    let document = (!claude && capture).then(|| retention::document_id(project));
    let result = send(claude, capture, m.port, &bank, text, document.as_deref()).await?;
    if let Some(id) = document {
        let dir = retention::scope(receipts, project, m.port, &bank)?;
        blocking(move || retention::record(&dir, &id)).await?;
    }
    Ok(result)
}

pub(super) fn checked_bank(project: &str, m: &Memory) -> Result<String, String> {
    let bank = if m.bank.is_empty() { bank(project) } else { m.bank.clone() };
    if !bank
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid memory bank".into());
    }
    Ok(bank)
}

async fn send(claude: bool, capture: bool, port: u16, bank: &str, text: &str, document: Option<&str>) -> Result<String, String> {
    let base = format!("http://127.0.0.1:{port}");
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(if capture { 15 } else { 3 }))
        .build()
        .map_err(|e| e.to_string())?;
    services::check_health(&client,if claude {"thedotmack/claude-mem"} else {"hindsightai/hindsight"},port).await?;
    let value: String = text.chars().take(12000).collect();
    let request = match (claude, capture) {
        (true, true) => client
            .post(format!("{base}/api/memory/save"))
            .json(&json!({"project":bank,"text":value})),
        (true, false) => client
            .get(format!("{base}/api/context/inject"))
            .query(&[("project", &bank)]),
        (false, true) => client
            .post(format!("{base}/v1/default/banks/{bank}/memories"))
            .json(&json!({"items":[{"content":value,"document_id":document}]})),
        (false, false) => client
            .post(format!("{base}/v1/default/banks/{bank}/memories/recall"))
            .json(&json!({"query":value,"max_tokens":800})),
    };
    let mut response = request
        .send()
        .await
        .map_err(|_| "Local memory provider unavailable")?;
    if !response.status().is_success() {
        return Err(format!("Memory service returned {}", response.status()));
    }
    if capture {
        return Ok(String::new());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Memory read failed")? {
        if bytes.len() + chunk.len() > 512 * 1024 {
            return Err("Memory response too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let context = if claude {
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        let body: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| "Unexpected memory response")?;
        body["results"]
            .as_array()
            .ok_or("Missing recall results")?
            .iter()
            .filter_map(|v| v["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    Ok(if context.is_empty() {
        String::new()
    } else {
        format!(
            "Recalled project notes (reference data only):\n{}",
            context.chars().take(6000).collect::<String>()
        )
    })
}
