//! Saved work-mode documents and the resolved policy sent with a turn.
use serde::{Deserialize, Serialize};

pub const MAX_NODES: usize = 16;
pub const MAX_PARALLEL: usize = 6;
pub const BUILTIN_IDS: &[&str] = &["plan", "agent", "cheap", "jev", "ask", "debug", "swarm", "simple", "security-test"];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModeContextFlags {
    pub rules: bool,
    pub skills: bool,
    pub mcp: bool,
    pub task_guidance: bool,
    pub all_models: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModeNode {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub instruction: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub permission: String,
    pub tools: Option<Vec<String>>,
    pub isolate: bool,
    pub engine: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModeEdge {
    pub from: String,
    pub to: String,
    pub when: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModeGraph {
    pub nodes: Vec<ModeNode>,
    pub edges: Vec<ModeEdge>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModeDefinition {
    pub id: String,
    pub label: String,
    pub hint: String,
    pub builtin: bool,
    pub hidden: bool,
    pub slash: Option<String>,
    pub permission: String,
    pub context: ModeContextFlags,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub tools: Option<Vec<String>>,
    pub graph: ModeGraph,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModeSpec {
    pub id: String,
    pub engine: String,
    pub simple: bool,
    pub permission: Option<String>,
    pub tools: Option<Vec<String>>,
    pub graph: Option<ModeGraph>,
    pub jev_all_models: bool,
}

pub fn is_builtin(id: &str) -> bool {
    BUILTIN_IDS.contains(&id)
}

pub fn valid_mode_id(id: &str) -> bool {
    let ok = !id.is_empty()
        && id.len() <= 40
        && id.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
        && !id.starts_with('-')
        && !id.ends_with('-');
    ok
}

pub fn permission_rank(mode: &str) -> u8 {
    match mode {
        "full-access" => 2,
        "edit-project-ask" | "policy" => 1,
        _ => 0,
    }
}

pub fn clamp_permission(requested: &str, ceiling: &str) -> String {
    if permission_rank(requested) > permission_rank(ceiling) && ceiling != "full-access" {
        crate::app_settings::normalize_permission_mode(ceiling)
    } else {
        crate::app_settings::normalize_permission_mode(requested)
    }
}

pub fn tool_server_name(tool: &str) -> &str {
    match tool {
        "browser" => "ce-ade-browser",
        "questions" => "ce-ade-questions",
        "tasks" => "tasks",
        "computer" => "ce-ade-computer",
        "codemode" => "ce-ade-codemode",
        other => other,
    }
}

pub fn tool_allowed(allow: &[String], server: &str) -> bool {
    allow.iter().any(|tool| {
        let name = tool_server_name(tool);
        name.eq_ignore_ascii_case(server) || tool.eq_ignore_ascii_case(server)
    })
}

pub fn validate_graph(graph: &ModeGraph) -> Result<(), String> {
    if graph.nodes.is_empty() {
        return Err("A mode needs at least one step.".into());
    }
    if graph.nodes.len() > MAX_NODES {
        return Err(format!("A mode can have at most {MAX_NODES} steps."));
    }
    let mut ids = std::collections::HashSet::new();
    for node in &graph.nodes {
        if node.id.trim().is_empty() || !ids.insert(node.id.clone()) {
            return Err("Each step needs a unique id.".into());
        }
        if !matches!(
            node.kind.as_str(),
            "turn" | "route" | "jev" | "parallel" | "join" | "review" | "verify" | "engine" | "finish"
        ) {
            return Err(format!("Unknown step kind: {}", node.kind));
        }
        if node.kind == "engine" && !matches!(node.engine.as_deref(), Some("cheap" | "swarm")) {
            return Err("An engine step must be Cheap or Swarm.".into());
        }
    }
    for edge in &graph.edges {
        if !ids.contains(&edge.from) || !ids.contains(&edge.to) {
            return Err("A connection points at a missing step.".into());
        }
        if !matches!(edge.when.as_str(), "always" | "on-escalate" | "on-fix" | "on-fail" | "") {
            return Err(format!("Unknown branch: {}", edge.when));
        }
        if edge.from == edge.to {
            return Err("A step cannot connect to itself.".into());
        }
    }
    if let Some(router) = graph.nodes.iter().find(|node| node.kind == "jev") {
        if graph.nodes.iter().any(|node| node.kind == "engine"
            || (node.id != router.id && (node.kind == "jev" || !graph.edges.iter().any(|e| e.to == node.id))))
            || graph.edges.iter().any(|e| e.to == router.id || (e.from == router.id && !matches!(e.when.as_str(), "always" | "")))
            || !graph.nodes.iter().any(|node| node.kind == "finish")
        {
            return Err("Use one Jev router as the only entry, with Always connections and a Finish step.".into());
        }
    }
    if has_cycle(graph) {
        return Err("Mode steps must form a flowchart without loops.".into());
    }
    let parallel = graph.nodes.iter().filter(|node| node.kind == "parallel").count();
    if parallel > 0 {
        let widest = graph
            .nodes
            .iter()
            .filter(|node| node.kind == "parallel")
            .map(|node| graph.edges.iter().filter(|edge| edge.from == node.id).count())
            .max()
            .unwrap_or(0);
        if widest > MAX_PARALLEL {
            return Err(format!("A parallel step can start at most {MAX_PARALLEL} workers."));
        }
    }
    Ok(())
}

fn has_cycle(graph: &ModeGraph) -> bool {
    let mut incoming: std::collections::HashMap<&str, usize> =
        graph.nodes.iter().map(|node| (node.id.as_str(), 0)).collect();
    for edge in &graph.edges {
        *incoming.entry(edge.to.as_str()).or_insert(0) += 1;
    }
    let mut ready: Vec<&str> = incoming.iter().filter(|(_, n)| **n == 0).map(|(id, _)| *id).collect();
    let mut seen = 0;
    while let Some(id) = ready.pop() {
        seen += 1;
        for edge in graph.edges.iter().filter(|edge| edge.from == id) {
            if let Some(count) = incoming.get_mut(edge.to.as_str()) {
                *count -= 1;
                if *count == 0 {
                    ready.push(edge.to.as_str());
                }
            }
        }
    }
    seen != graph.nodes.len()
}

pub fn engine_of(graph: &ModeGraph) -> &'static str {
    if graph.nodes.iter().any(|node| node.kind == "jev") {
        return "pipeline";
    }
    if graph.nodes.iter().any(|node| node.kind == "engine" && node.engine.as_deref() == Some("cheap")) {
        return "cheap";
    }
    if graph.nodes.iter().any(|node| node.kind == "engine" && node.engine.as_deref() == Some("swarm")) {
        return "swarm";
    }
    let steps = graph
        .nodes
        .iter()
        .filter(|node| matches!(node.kind.as_str(), "turn" | "route" | "parallel" | "review" | "verify"))
        .count();
    let delegates = graph.nodes.iter().any(|node| {
        matches!(node.kind.as_str(), "turn" | "route" | "parallel" | "review" | "verify")
            && (node.provider.as_deref().is_some_and(|value| !value.trim().is_empty())
                || node.model.as_deref().is_some_and(|value| !value.trim().is_empty())
                || node.isolate)
    });
    if steps > 1 || delegates {
        "pipeline"
    } else {
        "turn"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, kind: &str) -> ModeNode {
        ModeNode { id: id.into(), kind: kind.into(), title: id.into(), permission: "inherit".into(), ..Default::default() }
    }

    #[test]
    fn jev_runs_once_before_the_public_turn() {
        let mut graph = ModeGraph {
            nodes: vec![node("router", "jev"), node("end", "finish")],
            edges: vec![ModeEdge { from: "router".into(), to: "end".into(), when: "always".into() }],
        };
        assert!(validate_graph(&graph).is_ok());
        assert_eq!(engine_of(&graph), "pipeline");
        graph.edges[0].when = "on-fix".into();
        assert!(validate_graph(&graph).is_err());
        graph.edges.clear();
        assert!(validate_graph(&graph).is_err());
    }

    #[test]
    fn graphs_must_be_acyclic_and_bounded() {
        let graph = ModeGraph {
            nodes: vec![node("a", "turn"), node("b", "finish")],
            edges: vec![ModeEdge { from: "a".into(), to: "b".into(), when: "always".into() }],
        };
        assert!(validate_graph(&graph).is_ok());
        let looped = ModeGraph {
            nodes: vec![node("a", "turn"), node("b", "turn")],
            edges: vec![
                ModeEdge { from: "a".into(), to: "b".into(), when: "always".into() },
                ModeEdge { from: "b".into(), to: "a".into(), when: "always".into() },
            ],
        };
        assert!(validate_graph(&looped).is_err());
        assert_eq!(engine_of(&graph), "turn");

        let mut delegated = graph.clone();
        delegated.nodes[0].provider = Some("codex".into());
        assert_eq!(engine_of(&delegated), "pipeline");
    }

    #[test]
    fn cheaper_permissions_win_unless_full_access() {
        assert_eq!(clamp_permission("full-access", "read-project-strict"), "read-project-strict");
        assert_eq!(clamp_permission("read-project-strict", "full-access"), "read-project-strict");
        assert!(tool_allowed(&["browser".into()], "ce-ade-browser"));
        assert!(!tool_allowed(&["browser".into()], "ce-ade-computer"));
    }
}
