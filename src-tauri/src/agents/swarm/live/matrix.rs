//! Matched author and independent reviewer sessions. Score exact migration
//! contracts in memory. Never write, compile or execute provider output.
use super::*;

struct Scenario {
    name: &'static str,
    goal: &'static str,
    // Each file has one golden replacement. The model sees only the source and goal.
    files: [(&'static str, &'static str, &'static str, &'static str); 3],
}

const CASES: [Scenario; 2] = [
    Scenario {
        name: "delivery",
        goal: "Add a priority shipping option to the checkout API, rate table and UI labels. Append priority after express in the union and each mapping. Charge 1599 cents and label it Priority (next day). Match existing punctuation, spacing and quote style exactly. Preserve everything else.",
        files: [
            (
                "delivery.ts",
                "export type Delivery = 'standard' | 'express';\nexport type Basket = { cents: number; delivery: Delivery };\n",
                "'express';",
                "'express' | 'priority';",
            ),
            (
                "rates.ts",
                "import type { Basket, Delivery } from './delivery';\nconst fee: Record<Delivery, number> = { standard: 0, express: 899 };\nexport const total = (b: Basket) => b.cents + fee[b.delivery];\n",
                "express: 899",
                "express: 899, priority: 1599",
            ),
            (
                "labels.ts",
                "import type { Delivery } from './delivery';\nexport const labels: Record<Delivery, string> = { standard: 'Standard', express: 'Express' };\n",
                "express: 'Express'",
                "express: 'Express', priority: 'Priority (next day)'",
            ),
        ],
    },
    Scenario {
        name: "migration",
        goal: "Rename the internal Invoice field customerId to accountId across the domain type, wire decoder and exporter. Keep customerId on the wire in both directions, preserve the CSV header and keep all other text and formatting byte-for-byte unchanged.",
        files: [
            (
                "invoice.ts",
                "export interface Invoice { id: string; customerId: string; cents: number }\n",
                "customerId",
                "accountId",
            ),
            (
                "decode.ts",
                "import type { Invoice } from './invoice';\nexport function decode(row: { id: string; customerId: string; cents: number }): Invoice {\n  return { id: row.id, customerId: row.customerId.trim(), cents: row.cents };\n}\n",
                "customerId: row.",
                "accountId: row.",
            ),
            (
                "export.ts",
                "import type { Invoice } from './invoice';\nexport const csvHeader = 'id,customerId,cents';\nexport const encode = (i: Invoice) => ({ id: i.id, customerId: i.customerId, cents: i.cents });\n",
                "i.customerId",
                "i.accountId",
            ),
        ],
    },
];

fn models(root: &Path) -> Result<[String; 2], String> {
    let probe = request(root, "catalog");
    session_command(&probe.project, "codex", "new", &probe.session, &[])?;
    let advertised = advertised_config(&probe.project, "codex", &probe.session);
    let _ = close_session(&probe.project, "codex", &probe.session);
    let config = advertised
        .unwrap_or_default()
        .into_iter()
        .find(|o| o.id == "model")
        .ok_or("No model catalog")?;
    eprintln!(
        "Codex default {:?}, choices {:?}",
        config.current, config.values
    );
    let primary = config.current.ok_or("Missing default model")?;
    let alternate = config
        .values
        .into_iter()
        .filter(|m| m != &primary && !m.is_empty())
        .min_by_key(|m| (!m.contains("mini"), !m.contains("nano")))
        .ok_or("This account did not advertise a second model")?;
    Ok([primary, alternate])
}

type Usage = Arc<Mutex<HashMap<String, u64>>>;

fn session(
    app: &AppHandle,
    root: &Path,
    label: &str,
    model: &str,
    body: String,
    usage: &Usage,
) -> Result<(String, u64), String> {
    let mut req = request(root, label);
    req.model = Some(model.into());
    req.thinking = Some("medium".into());
    let id = req.turn_id.clone();
    let report = execute(app, req, body)?;
    let tokens = usage.lock().unwrap().remove(&id).ok_or("Missing usage")?;
    eprintln!(
        "{label} requested={model} reported={:?} thinking={:?} tokens={tokens}",
        report.model, report.effort
    );
    if report.model.as_deref() != Some(model) || tokens == 0 {
        return Err("Cannot attribute usage to requested model".into());
    }
    Ok((report.text, tokens))
}

fn trial(
    app: &AppHandle,
    root: &Path,
    case: &Scenario,
    author: &str,
    reviewer: &str,
    usage: &Usage,
    index: usize,
) -> Result<(), String> {
    let overlay = case
        .files
        .iter()
        .map(|(file, source, _, _)| (file.to_string(), Some(source.to_string())))
        .collect();
    let label = format!("{}-{index}", case.name);
    let prompt = workspace::draft_prompt(&overlay, case.goal);
    let start = Instant::now();
    let (reply, author_tokens) = session(app, root, &label, author, prompt, usage)?;
    let elapsed = start.elapsed();
    let (_, drafts) = workspace::prepare(&label, overlay, &reply)?;
    let score = drafts
        .iter()
        .zip(case.files)
        .filter(|(p, (_, source, from, to))| p.draft.output == source.replacen(from, to, 1))
        .count();
    eprintln!(
        "{} author={author} exact files={score}/3 elapsed={elapsed:?}",
        case.name
    );
    let prompt = draft::review_prompt(
        case.goal,
        drafts.iter().map(|p| (p.file.as_str(), &p.draft)),
    );
    let (review, review_tokens) = session(
        app,
        root,
        &format!("{label}-review"),
        reviewer,
        prompt,
        usage,
    )?;
    if review.trim().starts_with("BLOCKED:") {
        return Err("Review blocked".into());
    }
    eprintln!(
        "{} {author} + {reviewer}: {score}/3 exact, {} tokens, {:?} including review",
        case.name,
        author_tokens + review_tokens,
        start.elapsed()
    );
    Ok(())
}

pub(super) fn compare(app: &AppHandle, root: &Path) -> Result<(), String> {
    let models = models(root)?;
    let usage = Usage::default();
    let capture = usage.clone();
    let listener = app.listen("agent-event", move |event| {
        let v: Value = serde_json::from_str(event.payload()).unwrap();
        if let Some(total) = v
            .pointer("/message/result/usage/totalTokens")
            .and_then(Value::as_u64)
        {
            capture
                .lock()
                .unwrap()
                .insert(v["turnId"].as_str().unwrap().into(), total);
        }
    });
    let mut errors = vec![];
    for (i, case) in CASES.iter().enumerate() {
        for (file, source, _, _) in case.files {
            fs::write(root.join(file), source).map_err(|e| e.to_string())?;
        }
        // Reverse order on the second case to distribute warm-up effects.
        for index in [i, 1 - i] {
            if let Err(e) = trial(app, root, case, &models[index], &models[0], &usage, index) {
                eprintln!("{} {} failed: {e}", case.name, models[index]);
                errors.push(e);
            }
        }
        for (file, _, _, _) in case.files {
            fs::remove_file(root.join(file)).map_err(|e| e.to_string())?;
        }
    }
    app.unlisten(listener);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join(", "))
    }
}
