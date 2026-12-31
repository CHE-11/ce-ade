//! Project code and language servers stay on the host. Only a saved, authorized
//! document may be opened. No remote command, server configuration or URI.
use super::*;
use crate::{app_settings, lsp};
use serde::Deserialize;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Tool {
    Outline,
    Diagnostics,
    Format,
}

pub(super) fn inspect(root: &Path, path: &str, revision: &str, tool: Tool) -> Result<Value, String> {
    let file = files::open(root, path)?;
    if file["revision"] != revision { return Err("File changed. Refresh on the host first.".into()); }
    let text = file["text"].as_str().ok_or(DENIED)?;
    if tool == Tool::Outline {
        return Ok(json!({"items":crate::code_graph::outline(path, text)?}));
    }
    let language = match path.rsplit_once('.').map(|(_, ext)| ext) {
        Some("ts" | "tsx" | "mts" | "cts") => "typescript",
        Some("js" | "jsx" | "mjs" | "cjs") => "javascript",
        Some("rs") => "rust",
        Some("go") => "go",
        Some("py") => "python",
        Some("c") => "c",
        Some("cpp" | "cc" | "h" | "hpp") => "cpp",
        _ => return Err("No host language server for this file.".into()),
    };
    let server = app_settings::default_language_servers().into_iter()
        .find(|s| s.languages.iter().any(|id| id == language)).ok_or(DENIED)?;
    analyze(root, path, revision, tool, text, language, &server)
}

fn analyze(
    root: &Path, path: &str, revision: &str, tool: Tool,
    text: &str, language: &str, server: &app_settings::LanguageServerConfig,
) -> Result<Value, String> {
    let project = root.to_str().ok_or(DENIED)?;
    let uri = url::Url::from_file_path(root.join(path)).map_err(|_| DENIED)?.to_string();
    let id = lsp::start_session(None, project, server)
        .map_err(|_| format!("Install {} on the host and check its PATH.", server.label))?.id;
    let protocol = lsp::protocol(id)?;
    let result = (|| {
        let info = protocol.initialize("en")?;
        protocol.document_open(uri.clone(), language.into(), 1, text.to_string())?;
        if tool == Tool::Format {
            let edits = protocol.request("textDocument/formatting", json!({
                "textDocument":{"uri":uri}, "options":{"tabSize":4,"insertSpaces":true}
            }), None, Some(6000))?;
            if edits.as_array().is_none_or(|a| a.len() > 4096) || edits.to_string().len() > 256 * 1024 {
                return Err("This formatter did not return a bounded set of edits.".into());
            }
            return Ok(json!({"edits":edits}));
        }
        let diagnostics = if !info.capabilities["diagnosticProvider"].is_null()
            && info.capabilities["diagnosticProvider"] != false {
            protocol.request("textDocument/diagnostic", json!({"textDocument":{"uri":uri}}),
                None, Some(6000))?["items"].take()
        } else {
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(list) = protocol.take_diagnostics(&uri) { break list; }
                if Instant::now() >= until { break Value::Null; }
                std::thread::sleep(Duration::from_millis(60));
            }
        };
        let items: Vec<_> = diagnostics.as_array().ok_or("No diagnostics received from the host.")?
            .iter().take(100).map(|d| json!({
                "line":d["range"]["start"]["line"].as_u64().unwrap_or_default().saturating_add(1),
                "label":clipped(d["message"].as_str().unwrap_or_default(), 500),
            })).collect();
        Ok(json!({"items":items}))
    })();
    let _ = protocol.document_close(uri);
    lsp::stop(id);
    // A formatter may be slow. Never offer a result for an older version.
    if files::open(root, path)?["revision"] != revision { return Err("File changed during analysis.".into()); }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headless_analysis_is_revision_bound_and_only_returns_a_preview() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let text = "// 😀\r\nfn sample() {}\r\n";
        let path = "probe.rs";
        std::fs::write(root.join(path), text).unwrap();
        let saved = files::open(root, path).unwrap();
        let revision = saved["revision"].as_str().unwrap();
        assert!(inspect(root, path, "old", Tool::Diagnostics).is_err());
        let outline = inspect(root, path, revision, Tool::Outline).unwrap();
        assert_eq!(outline["items"][0]["line"], 2);
        let script = r#"
            let input = Buffer.alloc(0);
            process.stdin.on("data", chunk => {
                input = Buffer.concat([input, chunk]);
                for (;;) {
                    const end = input.indexOf("\r\n\r\n");
                    if (end < 0) return;
                    const limit = end + 4 + Number(/Content-Length: (\d+)/i.exec(input.subarray(0,end))[1]);
                    if (input.length < limit) return;
                    const {method, id} = JSON.parse(input.subarray(end + 4, limit));
                    input = input.subarray(limit);
                    if (id == null) continue;
                    const start = {line:1, character:0}, range = {start, end:start};
                    const result = method === "initialize"
                        ? {capabilities:{diagnosticProvider:{}, documentFormattingProvider:true}}
                        : method === "textDocument/diagnostic"
                        ? {kind:"full", items:[{message:"check", range}]}
                        : [{newText:"pub ", range}];
                    const body = JSON.stringify({jsonrpc:"2.0", id, result});
                    process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
                }
            });
        "#;
        let server = app_settings::LanguageServerConfig {
            id: "test".into(), label: "Fixture".into(), languages: vec!["rust".into()],
            command: vec!["node".into(), "-e".into(), script.into()], enabled: true,
        };
        let run = |tool| analyze(root, path, revision, tool, text, "rust", &server).unwrap();
        assert_eq!(run(Tool::Diagnostics)["items"][0], json!({"label":"check","line":2}));
        assert_eq!(run(Tool::Format)["edits"][0]["newText"], "pub ");
        assert_eq!(files::open(root, path).unwrap(), saved);
    }
}
