// Keep routing tests runnable independently of the desktop runtime.
#[allow(dead_code)]
#[path = "../src/agents/swarm/routing.rs"]
mod routing;
#[allow(dead_code)]
#[path = "../src/agents/swarm/checkpoint.rs"]
mod checkpoint;
#[allow(dead_code)]
#[path = "../src/agents/swarm/draft.rs"]
mod draft;
#[allow(dead_code)]
#[path = "../src/agents/swarm/workspace.rs"]
mod workspace;
#[path = "../src/agents/swarm/worktree_types.rs"]
mod worktree;
