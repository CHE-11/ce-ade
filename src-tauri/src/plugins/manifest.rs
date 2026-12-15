use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all="camelCase")]
pub struct Manifest {
    pub path: String,
    pub platform: String,
    pub root: String,
    pub name: String,
    pub version: String,
    pub capabilities: Vec<String>,
    pub requirements: Vec<String>,
    #[serde(default)]
    pub events: Vec<String>,
    pub error: Option<String>,
}

const FORMATS: &[(&str,&str)]=&[
    (".claude-plugin/plugin.json","Claude Code"),
    (".claude-plugin/marketplace.json","Claude marketplace"),
    (".codex-plugin/plugin.json","Codex"),
    ("plugin.yaml","Hermes"),
    ("plugin.yml","Hermes"),
    ("ce-ade-plugin.json","ce-ade"),
    ("hooks/hooks.json","Hooks"),
    (".mcp.json","MCP"),
    ("mcp.json","MCP"),
    ("server.json","MCP registry"),
];

pub fn format(path:&str)->Option<(&'static str,&'static str)>{
    FORMATS.iter().copied().find(|(file,_)|path.strip_suffix(file).is_some_and(|p|p.is_empty()||p.ends_with('/')))
}

fn names(value:&Value)->Vec<String>{
    match value {
        Value::Array(items)=>items.iter().filter_map(|v|v.as_str().or_else(||v["name"].as_str())).map(String::from).collect(),
        Value::Object(items)=>items.keys().cloned().collect(),
        Value::String(name)=>vec![name.clone()],
        _=>vec![]
    }
}

pub fn parse(path:&str,bytes:&[u8])->Option<Manifest>{
    let (file,platform)=format(path)?;
    let root=path.strip_suffix(file)?.trim_end_matches('/');
    let mut item=Manifest{path:path.into(),root:root.into(),platform:platform.into(),name:root.split('/').next_back().unwrap_or("").into(),version:String::new(),capabilities:vec![],requirements:vec![],events:vec![],error:None};
    let parsed:Option<Value>=if bytes.len()>128*1024 {None}
        else if platform=="Hermes"{serde_yaml::from_slice(bytes).ok()}
        else{serde_json::from_slice(bytes).ok()};
    let Some(doc)=parsed.filter(Value::is_object) else {
        item.error=Some("Cannot read this manifest (invalid, unavailable or over 128 KiB).".into());
        return Some(item);
    };
    if let Some(name)=doc["name"].as_str(){item.name=name.into();}
    item.version=doc["version"].as_str().unwrap_or("").into();
    for (key,cap) in [("skills","skills"),("commands","commands"),("hooks","hooks"),("agents","agents"),("mcpServers","mcp"),("mcp","mcp"),("tools","tools"),("plugins","collection")]{
        if !doc[key].is_null() {item.capabilities.push(cap.into());}
    }
    if platform=="Hooks" {item.capabilities.push("hooks".into());}
    // Only persist event names. A repository cannot register executable callbacks.
    if let Some(events) = doc["hooks"].as_object() {
        item.events = events.keys().filter(|k| k.len() <= 64 && k.bytes().all(|b|
            b.is_ascii_alphanumeric() || b == b'_' || b == b'-')).take(64).cloned().collect();
    }
    if platform.starts_with("MCP"){item.capabilities.push("mcp".into());}
    for key in ["dependencies","requires","requirements","permissions","packages"] {
        for name in names(&doc[key]) {
            // Skip URLs, command lines and embedded credentials.
            if name.len()<120 && name.bytes().all(|c|c.is_ascii_alphanumeric()||b"-_.@/[]<>=^~".contains(&c)){
                item.requirements.push(format!("{key}: {name}"));
            }
        }
    }
    for cap in names(&doc["provides"]).into_iter().chain(names(&doc["capabilities"])) {
        if matches!(cap.as_str(),"skills"|"tools"|"commands"|"mcp"|"hooks"|"memory"|"agents"|"service"|"runtime"|"proxy"|"instructions"){
            item.capabilities.push(cap);
        }
    }
    item.capabilities.sort();
    item.capabilities.dedup();
    Some(item)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn formats_and_nested_roots(){
        for (file,platform,body,cap) in [
            (".claude-plugin/plugin.json","Claude Code",r#"{"hooks":"./hooks/hooks.json"}"#,"hooks"),
            (".codex-plugin/plugin.json","Codex",r#"{"skills":"./skills/"}"#,"skills"),
            ("plugin.yaml","Hermes","name: demo\nprovides: [tools]","tools"),
            ("ce-ade-plugin.json","ce-ade",r#"{"capabilities":["memory"]}"#,"memory"),
            (".mcp.json","MCP",r#"{"mcpServers":{"demo":{"env":{"TOKEN":"secret"}}}}"#,"mcp"),
            (".claude-plugin/marketplace.json","Claude marketplace",r#"{"plugins":[{"source":"./demo"}]}"#,"collection"),
        ]{
            let parsed=parse(&format!("plugins/demo/{file}"),body.as_bytes()).unwrap();
            assert_eq!(parsed.root,"plugins/demo");
            assert_eq!(parsed.platform,platform);
            assert!(parsed.capabilities.contains(&cap.to_string()));
            assert!(!format!("{parsed:?}").contains("secret"));
        }
        assert!(parse("not-plugin.yaml",b"{}").is_none());
        assert!(parse("plugin.yaml",b"[bad").unwrap().error.is_some());
    }
}
