use super::*;
use std::time::Duration;
use tauri::Manager;

const PROVIDER: &str = "hindsightai/hindsight";

pub(super) fn root_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("plugin-receipts"))
}

pub(super) fn scope(root: &Path, project: &str, port: u16, bank: &str) -> Result<PathBuf, String> {
    let dir = root.join(format!("{}-{port}-{}", memory::bank(project), memory::bank(bank)));
    if root.is_symlink() || dir.is_symlink() { return Err("Invalid receipt directory".into()); }
    Ok(dir)
}

fn now() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()
}

pub(super) fn document_id(project: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!("{}-{}-{}-{}", memory::bank(project), now(), std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

// Store only a document identifier. Never copy the conversation into the receipt.
pub(super) fn record(dir: &Path, id: &str) -> Result<(), String> {
    fs::create_dir_all(dir).and_then(|_| fs::File::create_new(dir.join(id)))
        .map(|_| ()).map_err(|_| "Captured, but unable to save the local cleanup receipt".into())
}

fn candidates(dir: &Path, project: &str, days: u32) -> Result<Vec<String>, String> {
    let cutoff = now().saturating_sub(days as u128 * 86_400_000_000_000);
    let prefix = format!("{}-", memory::bank(project));
    if !dir.exists() { return Ok(vec![]) }
    let mut ids = vec![];
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e|e.to_string())?;
        if !entry.file_type().is_ok_and(|t| t.is_file()) { continue; }
        let id = entry.file_name().to_string_lossy().into_owned();
        let Some(suffix) = id.strip_prefix(&prefix) else { continue };
        let parts: Vec<_> = suffix.split('-').collect();
        if parts.len() == 3 && parts.iter().all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
            && parts[0].parse::<u128>().is_ok_and(|ts| ts < cutoff) {
            ids.push(id);
        }
    }
    ids.sort();
    ids.truncate(50);
    Ok(ids)
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all="camelCase")]
pub struct Review {
    bank: String,
    port: u16,
    ids: Vec<String>,
}

#[tauri::command]
pub async fn plugin_retention(app: AppHandle, project: String, days: u32, confirmed: Option<Review>) -> Result<Review,String> {
    if project.is_empty() || !matches!(days, 0|7|30|90) { return Err("Invalid cleanup scope".into()) }
    let root = root_dir(&app)?;
    let plugins = plugins_list(app).await?;
    let m = plugins.iter().find(|p| p.current.info.id == PROVIDER)
        .and_then(|p| p.config.memory.get(&project)).ok_or("Save project memory settings first")?;
    let port = m.port;
    if port < 1024 { return Err("Invalid service port".into()); }
    let bank = memory::checked_bank(&project,m)?;
    let dir = scope(&root,&project,port,&bank)?;
    let path = dir.clone();
    let ids = blocking(move || candidates(&path,&project,days)).await?;
    let review = Review { bank, port, ids };
    let Some(confirmed) = confirmed else { return Ok(review) };
    if confirmed != review { return Err("Scope or captures changed. Review again.".into()) }
    let client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8)).build().map_err(|e| e.to_string())?;
    services::check_health(&client,PROVIDER,port).await?;
    for id in &review.ids {
        let res = client.delete(format!("http://127.0.0.1:{port}/v1/default/banks/{}/documents/{id}",review.bank))
            .send().await.map_err(|_| "Cleanup interrupted. Review remaining captures.")?;
        if !res.status().is_success() {
            return Err(format!("Cleanup stopped ({}). Review remaining captures.",res.status()));
        }
        let receipt = dir.join(id);
        blocking(move || fs::remove_file(receipt).map_err(|e|e.to_string())).await?;
    }
    Ok(review)
}

#[test]
fn cleanup_is_project_bank_port_and_age_scoped() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/plugin-checks").join(format!("receipts-{}",now()));
    let dir = scope(&root,"a",8888,"shared").unwrap();
    let id = document_id("a");
    record(&dir,&id).unwrap();
    assert!(candidates(&dir,"a",7).unwrap().is_empty());
    assert!(candidates(&dir,"b",0).unwrap().is_empty());
    assert_ne!(dir,scope(&root,"a",8889,"shared").unwrap());
    assert_ne!(dir,scope(&root,"a",8888,"other").unwrap());
    assert_eq!(candidates(&dir,"a",0).unwrap(),[id.clone()]);
    fs::remove_file(dir.join(id)).unwrap();
    fs::remove_dir(dir).unwrap();
    fs::remove_dir(root).unwrap();
}
