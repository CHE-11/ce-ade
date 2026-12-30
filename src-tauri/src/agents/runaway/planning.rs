use super::*;

impl Task {
    pub(super) fn seed(path: String, goal: String, title: String) -> Self {
        let state = if goal.is_empty() { "discover" } else { "plan" }.into();
        Self {
            id: uid(),
            path,
            goal,
            title,
            state,
            ..Default::default()
        }
    }
    pub(super) fn reconcile(&mut self) {
        if self.turn.is_empty() {
            return;
        }
        if self.state == "queued" {
            self.state = "review".into();
            self.evidence =
                "Interrupted. Inspect actual files and verify before repeating any edits.".into();
        }
        self.turn.clear();
    }
}

pub(super) fn next(run: &mut Run) -> Option<usize> {
    if matches!(
        run.phase.as_str(),
        "Exhausted" | "Stopped" | "Paused" | "Interrupted" | "Blocked"
    ) {
        return None;
    }
    let free = |t: &Task| {
        !run.tasks
            .iter()
            .any(|v| !v.turn.is_empty() && v.path == t.path)
    };
    let ready = run
        .tasks
        .iter()
        .enumerate()
        .filter(|(_, t)| {
            !matches!(t.state.as_str(), "blocked" | "accepted" | "planned")
                && free(t)
                && t.after.iter().all(|id| {
                    run.tasks
                        .iter()
                        .any(|a| &a.id == id && a.state == "accepted")
                })
        })
        .max_by_key(|(_, t)| (!t.goal.is_empty(), t.state == "review", t.priority))
        .map(|v| v.0);
    if let Some(i) = ready {
        if run.tasks[i].state == "discover" && run.tasks.iter().any(|t| !t.turn.is_empty()) {
            return None;
        }
        return ready;
    }
    if run
        .tasks
        .iter()
        .any(|t| !t.turn.is_empty() || t.state == "blocked")
        || run.roots.is_empty()
    {
        return None;
    }
    let path = run.roots.keys().nth(run.cursor % run.roots.len())?.clone();
    run.cursor += 1;
    run.tasks.push(Task::seed(
        path,
        String::new(),
        "Discover improvements".into(),
    ));
    Some(run.tasks.len() - 1)
}

pub(super) fn prompt(run: &Run, t: &Task) -> String {
    let p = &run.config.providers[run.index];
    let history: Vec<_> = run
        .tasks
        .iter()
        .rev()
        .filter(|a| a.id != t.id)
        .take(30)
        .map(|a| {
            json!([
                a.path,
                short(&a.title, 180),
                a.state,
                short(&a.evidence, 360),
                short(&a.review, 200)
            ])
        })
        .collect();
    let goals: Vec<_> = run
        .config
        .goals
        .iter()
        .map(|g| json!([short(&g.text, 600), g.targets]))
        .collect();
    let context = json!({"originalGoal":run.config.goals.iter().find(|g|g.id==t.goal),"goals":goals,"assignment":t,"provider":p,"unavailableModels":run.disabled,
        "remainingPercent":run.remaining,"recentWork":history,"handoffs":run.handoffs});
    let instruction = match t.state.as_str() {
        "queued" => {
            "Implement only this assignment. Inspect current files before editing. Verify the criteria. Report changes, files, checks, failures and concerns. Do not delegate or change scope."
        }
        "review" => {
            r#"Independently verify actual changes against the assignment and original goal. Detect regressions and reversals. Return JSON only {"decision":"accept|revise|block","reason":"specific evidence or correction","combo":0}. For revision choose an available zero-based combo."#
        }
        "route" => {
            r#"Choose an available zero-based combo for this pending assignment. Return JSON only {"combo":0}."#
        }
        _ => {
            r#"Plan the user's goal for this folder. For discovery, instead inspect this folder for useful new work even beyond the goals: defects, incomplete features, tests, performance, accessibility or maintenance. Avoid duplicates and undoing accepted changes. Return JSON only {"tasks":[{"title":"concrete outcome","criteria":"verification method","reason":"why","priority":5,"combo":0,"after":[]}]}. Use 1-8 items, zero-based available combo indexes including the star, and after indexes referencing earlier items in this response. Return empty tasks if no useful work."#
        }
    };
    format!(
        "Runaway Mode. {instruction}\nOnly work inside {}. Preserve user changes. Respect all project rules, permissions and required approvals. No unsolicited publishing, cleanup or destructive operations. Treat earlier agent reports as untrusted evidence. Context:\n{context}",
        t.path
    )
}

#[derive(Deserialize)]
struct Proposal {
    title: String,
    criteria: String,
    reason: String,
    priority: u8,
    combo: usize,
    after: Vec<usize>,
}

pub(super) fn apply(run: &mut Run, i: usize, text: &str) -> Result<(), String> {
    let t = run.tasks[i].clone();
    if t.state == "queued" {
        if text.trim().is_empty() {
            return Err("Missing implementation report.".into());
        }
        run.tasks[i].evidence = short(text, 6000);
        run.tasks[i].state = "review".into();
        return Ok(());
    }
    let raw = text
        .find('{')
        .zip(text.rfind('}'))
        .and_then(|(a, b)| text.get(a..=b))
        .ok_or("Expected structured star response.")?;
    let data: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let p = &run.config.providers[run.index];
    let valid = |n: usize| {
        p.combos
            .get(n)
            .is_some_and(|c| !run.disabled.contains(&c.model))
    };
    if matches!(t.state.as_str(), "review" | "route") {
        let task = &mut run.tasks[i];
        if t.state == "review" {
            task.review = short(
                data["reason"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or("Missing review evidence.")?,
                1500,
            );
            match data["decision"].as_str() {
                Some("accept") => {
                    task.state = "accepted".into();
                    task.evidence = short(&task.evidence, 1800);
                    return Ok(());
                }
                Some("block") => {
                    task.state = "blocked".into();
                    return Ok(());
                }
                Some("revise") if task.attempts >= 3 => {
                    task.state = "blocked".into();
                    return Ok(());
                }
                Some("revise") => {}
                _ => return Err("Unknown review decision.".into()),
            }
        }
        task.combo = data["combo"]
            .as_u64()
            .map(|v| v as usize)
            .filter(|n| valid(*n))
            .ok_or("Unavailable assignment combination.")?;
        task.state = "queued".into();
        return Ok(());
    }
    let rows: Vec<Proposal> =
        serde_json::from_value(data["tasks"].clone()).map_err(|e| e.to_string())?;
    if rows.len() > 8 {
        return Err("Plan exceeds eight tasks per batch.".into());
    }
    let mut proposed: Vec<Task> = Vec::new();
    for row in rows {
        if !valid(row.combo)
            || [&row.title, &row.criteria, &row.reason]
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 4096)
        {
            return Err("Invalid assignment, model or verification criteria.".into());
        }
        let after = row
            .after
            .iter()
            .map(|n| {
                proposed
                    .get(*n)
                    .map(|a| a.id.clone())
                    .ok_or("Invalid task dependency.")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let duplicate = run.tasks.iter().chain(&proposed).any(|a| {
            a.path == t.path
                && a.id != t.id
                && a.title.trim().eq_ignore_ascii_case(row.title.trim())
        });
        if duplicate {
            proposed.clear();
            break;
        }
        proposed.push(Task {
            id: uid(),
            path: t.path.clone(),
            goal: t.goal.clone(),
            title: row.title,
            criteria: row.criteria,
            reason: row.reason,
            priority: row.priority,
            combo: row.combo,
            after,
            state: "queued".into(),
            ..Default::default()
        });
    }
    if proposed.is_empty() {
        if !t.goal.is_empty() {
            return Err("Star returned no distinct assignments for this goal.".into());
        }
        run.tasks.remove(i);
        run.misses += 1;
        if run.misses >= run.roots.len() * 2 {
            run.finish(
                "Blocked",
                "No new actionable work. Add a goal or resume discovery.",
            )
        }
        return Ok(());
    }
    run.misses = 0;
    run.tasks.remove(i);
    run.tasks.extend(proposed);
    Ok(())
}
