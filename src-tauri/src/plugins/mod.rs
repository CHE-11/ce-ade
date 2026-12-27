pub mod memory;
pub mod retention;
pub mod lifecycle;
pub mod manifest;
pub mod services;
pub mod compression;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires GitHub and raw.githubusercontent.com"]
    fn live_repositories() {
        tauri::async_runtime::block_on(async {
            let mut failures=Vec::new();
            for source in ["obra/superpowers","DietrichGebert/ponytail","thedotmack/claude-mem","headroomlabs-ai/headroom","HindsightAI/hindsight"] {
                let result:Result<(),String>=async {
                    let info=discovery::inspect(source.into()).await?;
                    if info.revision.len()!=40{return Err("Missing revision".into());}
                    if matches!(source,"obra/superpowers"|"DietrichGebert/ponytail"){
                        let dirs:Vec<_>=info.skills.iter().filter(|p|p.starts_with("skills/")).cloned().collect();
                        if dirs.is_empty(){return Err("No portable skills".into());}
                        let files=discovery::prepare(&info,&dirs).await?;
                        assert_eq!(files.len(),dirs.len());
                        let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/plugin-checks")
                            .join(format!("workflows-{}",SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
                        let current=Version{info:info.clone(), selected:dirs.clone(), installed:0, directory:"123".into()};
                        let path=package(&root,&current)?;
                        let mut config=Config{enabled:true,manual:true,..Default::default()};
                        config.overrides.insert("both:claude:private".into(),false);
                        mutate(&root,|list|{
                            fs::create_dir_all(&path).unwrap();
                            fs::write(path.join(".ce-ade-package"),"123").unwrap();
                            let report=skill_market::commit_plugin(&path,files)?;
                            assert_eq!(report.installed.len(),dirs.len());
                            list.push(Plugin{current,config,previous:None});
                            Ok(())
                        })?;
                        for dir in &dirs {
                            let name=dir.rsplit('/').next().unwrap();
                            let command=format!("/{}:{name}",info.id);
                            let body=build_context(&root,"shared","codex",&command)?;
                            assert!(body.contains(&command) && body.len()>200,"Missing {command}");
                            assert_eq!(body,build_context(&root,"shared","claude",&command)?);
                            assert!(build_context(&root,"private","claude",&command)?.is_empty());
                            assert!(skills::package_root(&path).join(name).join("SKILL.md").is_file());
                        }
                        if source=="obra/superpowers" {
                            assert!(skills::package_root(&path).join("systematic-debugging/root-cause-tracing.md").is_file());
                        }
                        mutate(&root,|list|{list.clear();Ok(())})?;
                        assert!(!path.exists());
                    }
                    println!("{source} {} skills, {} manifests",info.skills.len(),info.manifests.len());
                    Ok(())
                }.await;
                if let Err(e)=result{failures.push(format!("{source}: {e}"));}
            }
            assert!(failures.is_empty(),"{failures:?}");
        });
    }

    #[test]
    fn recovery_keeps_unowned_folders_and_old_settings() {
        let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("plugin-recovery-{}",std::process::id()));
        let packages=root.join("packages");
        fs::create_dir_all(packages.join("123")).unwrap();
        fs::create_dir_all(packages.join("456")).unwrap();
        fs::write(packages.join("123/.ce-ade-package"),"123").unwrap();
        fs::write(packages.join("456/user.txt"),"unmanaged").unwrap();
        recover(&root,&[]).unwrap();
        assert!(!packages.join("123").exists());
        assert!(packages.join("456/user.txt").exists());
        let cfg:Config=serde_json::from_str(r#"{"enabled":true,"memory":{"p":{"capture":true}}}"#).unwrap();
        let round:Config=serde_json::from_slice(&serde_json::to_vec(&cfg).unwrap()).unwrap();
        assert!(round.enabled && round.memory["p"].capture);
        assert!(!round.memory["p"].files && !round.memory["p"].tools);
        fs::remove_file(packages.join("456/user.txt")).unwrap();
        fs::remove_dir(packages.join("456")).unwrap();
        fs::remove_dir(packages).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn overrides_preserve_false() {
        let mut cfg = Config::default();
        cfg.overrides.insert("agent:a".into(), true);
        cfg.overrides.insert("project:p".into(), false);
        assert!(!enabled(&cfg, "p", "a"));
        assert!(enabled(&cfg, "q", "a"));
        cfg.overrides.insert("both:a:p".into(), true);
        assert!(enabled(&cfg, "p", "a"));
        assert!(!enabled(&cfg, "p", "b"));
    }

    #[test]
    fn missing_fields_are_disabled_and_banks_are_distinct() {
        let cfg: Config = serde_json::from_str("{}").unwrap();
        assert!(!cfg.mcp && !cfg.enabled && cfg.memory.is_empty());
        assert_ne!(memory::bank("one/repo"), memory::bank("two/repo"));
        assert_eq!(memory::bank("one/repo"), memory::bank("one/repo"));
    }
}
use crate::{
    app_settings::McpServer,
    blocking,
    skill_market::{
        self,
        discovery::{self, Preview},
    },
    skills::{self, SkillScope},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    enabled: bool,
    overrides: BTreeMap<String, bool>,
    manual: bool,
    startup: bool,
    session_only: bool,
    guidance: BTreeMap<String, String>,
    mcp: bool,
    server_name: String,
    endpoints: BTreeMap<String, String>,
    memory: BTreeMap<String, memory::Memory>,
    compress: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    info: Preview,
    selected: Vec<String>,
    installed: u64,
    directory: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    current: Version,
    previous: Option<Version>,
    config: Config,
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let path=crate::app_storage::library(&crate::app_storage::config(app)?,"plugins");
    if path.is_symlink() || path.join("registry.json").is_symlink(){return Err("Unexpected plugin link".into())}
    Ok(path)
}

fn read(root: &Path) -> Result<Vec<Plugin>, String> {
    let mut list:Vec<Plugin>=read_registry(root)?;
    for p in &mut list {
        let path=approval(root,&p.current)?;
        let config=if path.is_file(){
            serde_json::from_slice(&fs::read(path).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?
        }else{public_config(&p.config)};
        p.config=config;
    }
    Ok(list)
}

fn approval(root:&Path,v:&Version)->Result<PathBuf,String>{
    use sha2::{Digest,Sha256};
    fn fingerprint(path:&Path,h:&mut Sha256)->Result<(),String>{
        if path.is_symlink(){return Err("Unexpected plugin link".into())}
        if path.is_dir(){
            let mut files=fs::read_dir(path).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
            files.sort_by_key(|f|f.file_name());
            for f in files{
                h.update(Sha256::digest(f.file_name().as_encoded_bytes()));
                fingerprint(&f.path(),h)?;
            }
        }else{
            h.update(Sha256::digest(fs::read(path).map_err(|e|e.to_string())?));
        }
        Ok(())
    }
    let mut hash=Sha256::new();
    hash.update(serde_json::to_vec(v).map_err(|e|e.to_string())?);
    let folder=package(root,v)?;
    if folder.is_dir(){fingerprint(&folder,&mut hash)?;}
    Ok(crate::local_config::directory(&root.join("registry.json")).join(format!("{:x}.json",hash.finalize())))
}

fn read_registry(root:&Path)->Result<Vec<Plugin>,String>{
    match fs::read(root.join("registry.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

fn package(root: &Path, v: &Version) -> Result<PathBuf, String> {
    if v.directory.is_empty() || !v.directory.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Invalid package directory".into());
    }
    let parent=root.join("packages");
    let path=parent.join(&v.directory);
    if root.is_symlink() || parent.is_symlink() || path.is_symlink() {
        return Err("Plugin package directories cannot be symbolic links.".into());
    }
    Ok(path)
}

// Only collect directories created by this installer while the registry lock is held.
fn recover(root:&Path,list:&[Plugin])->Result<(),String>{
    let parent=root.join("packages");
    if root.is_symlink() || parent.is_symlink(){return Err("Invalid plugin storage location".into());}
    if !parent.is_dir(){return Ok(());}
    for entry in fs::read_dir(parent).map_err(|e|e.to_string())?.flatten(){
        let path=entry.path();
        let name=entry.file_name().to_string_lossy().into_owned();
        if !name.bytes().all(|b|b.is_ascii_digit()) || path.is_symlink() ||
            list.iter().any(|p|p.current.directory==name||p.previous.as_ref().is_some_and(|v|v.directory==name)){
            continue;
        }
        let marker=path.join(".ce-ade-package");
        if !marker.is_symlink() && fs::read_to_string(marker).ok().as_ref()==Some(&name){
            fs::remove_dir_all(path).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}

fn mutate(
    root: &Path,
    change: impl FnOnce(&mut Vec<Plugin>) -> Result<(), String>,
) -> Result<Vec<Plugin>, String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let local=crate::app_storage::local();
    fs::create_dir_all(&local).map_err(|e|e.to_string())?;
    let lock = fs::File::create(local.join("registry.lock")).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| "Plugins are being updated. Retry shortly.")?;
    let mut list = read(root)?;
    recover(root,&list)?;
    change(&mut list)?;
    let mut portable=list.clone();
    for p in &mut portable {
        let target=approval(root,&p.current)?;
        fs::create_dir_all(target.parent().unwrap()).map_err(|e|e.to_string())?;
        crate::fs_edit::atomic_write(&target,&serde_json::to_vec(&p.config).map_err(|e|e.to_string())?)?;
        p.config=public_config(&p.config);
    }
    crate::fs_edit::atomic_write(
        &root.join("registry.json"),
        &serde_json::to_vec_pretty(&portable).map_err(|e| e.to_string())?,
    )?;
    // Only marker-owned directories can be collected, including after an uninstall.
    // Registry changes are committed, so a failed cleanup is retried on the next mutation.
    let _ = recover(root,&list);
    Ok(list)
}

#[tauri::command]
pub async fn plugins_list(app: AppHandle) -> Result<Vec<Plugin>, String> {
    blocking(move || read(&root(&app)?)).await
}

#[tauri::command]
pub async fn plugin_preview(source: String) -> Result<Preview, String> {
    discovery::inspect(source).await
}

static INSTALL: std::sync::Mutex<Option<futures::future::AbortHandle>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn plugin_cancel() -> Result<(),String> {
    if let Some(handle)=INSTALL.lock().map_err(|_|"Installation lock failed")?.as_ref(){
        handle.abort();
    }
    Ok(())
}

#[tauri::command]
pub async fn plugin_install(
    app: AppHandle,
    source: String,
    revision: String,
    selected: Vec<String>,
) -> Result<Vec<Plugin>, String> {
    let destination=root(&app)?;
    let (handle, registration) = futures::future::AbortHandle::new_pair();
    {
        let mut slot=INSTALL.lock().map_err(|_|"Installation lock failed")?;
        if slot.is_some(){return Err("Another installation is in progress.".into());}
        *slot=Some(handle);
    }
    let download=futures::future::Abortable::new(async {
        if source.starts_with("local:") {
            let (info, items) = discovery::local_snapshot(&source, selected.clone()).await?;
            if info.revision != revision {
                return Err(String::from("The local plugin changed. Inspect the folder again."));
            }
            return Ok((info, items));
        }
        let info = discovery::inspect(source).await?;
        if info.revision != revision {
            return Err(String::from("The source changed. Preview the new revision first."));
        }
        let prepared = discovery::prepare(&info, &selected).await?;
        Ok((info,prepared))
    },registration).await;
    INSTALL.lock().map_err(|_|"Installation lock failed")?.take();
    let (info,prepared)=download.map_err(|_|"Installation cancelled")??;
    blocking(move || {
        let _lock=crate::app_storage::storage_lock()?;
        let root = root(&app)?;
        if root!=destination {return Err("App Config changed. Retry installation.".into())}
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?;
        let current = Version {
            info,
            selected,
            installed: now.as_secs(),
            directory: now.as_nanos().to_string(),
        };
        let path = package(&root, &current)?;
        let stage=crate::app_settings::app_data_root().join("temp").join("plugin-install").join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&stage).map_err(|e|e.to_string())?;
        let mut created=false;
        let result = mutate(&root, |list| {
            fs::create_dir_all(root.join("packages")).map_err(|e| e.to_string())?;
            fs::create_dir(&path).map_err(|e| e.to_string())?;
            created=true;
            fs::write(path.join(".ce-ade-package"),&current.directory).map_err(|e|e.to_string())?;
            if !prepared.is_empty() {
                let report = skill_market::commit_plugin(&stage, prepared)?;
                if report.installed.len() != current.selected.len() {
                    return Err(format!(
                        "Incomplete package. {} Conflicts: {}",
                        report.errors.join(", "),
                        report.conflicts.join(", ")
                    ));
                }
            }
            crate::app_storage::copy_tree(&stage,&path)?;
            if let Some(p) = list
                .iter_mut()
                .find(|p| p.current.info.id == current.info.id)
            {
                if (p.current.info.source == "local:") != (current.info.source == "local:") {
                    return Err("This plugin ID is in use by a different source. Rename the local folder.".into());
                }
                p.config=Config::default();
                p.previous = Some(std::mem::replace(&mut p.current, current));
            } else {
                list.push(Plugin {
                    current,
                    previous: None,
                    config: Config::default(),
                });
            }
            Ok(())
        });
        let _ = fs::remove_dir_all(&stage);
        if result.is_err() && created {
            let _ = fs::remove_dir_all(path);
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn plugin_change(
    app: AppHandle,
    id: String,
    action: String,
    config: Option<Config>,
) -> Result<Vec<Plugin>, String> {
    blocking(move || {
        let _guard=crate::app_storage::storage_lock()?;
        mutate(&root(&app)?, |list| {
            let i = list
                .iter()
                .position(|p| p.current.info.id == id)
                .ok_or("Plugin was removed")?;
            let p = &mut list[i];
            match action.as_str() {
                "remove" => {
                    services::stop(&id);
                    list.remove(i);
                }
                "rollback" => {
                    p.config=Config::default();
                    let prior = p.previous.take().ok_or("No previous version")?;
                    p.previous = Some(std::mem::replace(&mut p.current, prior));
                }
                "save" => {
                    let cfg = config.ok_or("Missing configuration")?;
                    if cfg.server_name.len()>48 || !cfg.server_name.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'||b==b'_'){
                        return Err("Use up to 48 letters, digits, hyphens or underscores for the MCP alias.".into());
                    }
                    for value in cfg.endpoints.values() {
                        let url = url::Url::parse(value).map_err(|e| e.to_string())?;
                        if !url.username().is_empty()
                            || url.password().is_some()
                            || url.query().is_some()
                            || url.fragment().is_some()
                            || !(url.scheme() == "https"
                                || (url.scheme() == "http"
                                    && matches!(
                                        url.host_str(),
                                        Some("localhost" | "127.0.0.1" | "[::1]")
                                    )))
                        {
                            return Err(
                                "Use HTTPS or local HTTP without credentials, query or fragment."
                                    .into(),
                            );
                        }
                    }
                    p.config = cfg;
                }
                _ => return Err("Unknown action".into()),
            }
            Ok(())
        })
    })
    .await
}

fn enabled(cfg: &Config, project: &str, agent: &str) -> bool {
    [
        format!("both:{agent}:{project}"),
        format!("project:{project}"),
        format!("agent:{agent}"),
    ]
    .iter()
    .find_map(|k| cfg.overrides.get(k).copied())
    .unwrap_or(cfg.enabled)
}

pub fn servers(app: &AppHandle, project: &str, agent: &str) -> Vec<McpServer> {
    root(app)
        .and_then(|r| read(&r))
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| {
            let cfg = p.config;
            if !cfg.mcp || !enabled(&cfg, project, agent) {
                return None;
            }
            let id = p.current.info.id;
            let name = if cfg.server_name.is_empty(){format!("plugin-{}", id.replace(['/', '.'], "-"))}else{format!("plugin-{}",cfg.server_name)};
            let mut server = McpServer {
                id: name.clone(),
                name,
                enabled: true,
                ..Default::default()
            };
            if let Some(endpoint) = cfg.endpoints.get(project) {
                server.url = endpoint.clone();
                server.transport = "http".into();
            } else if id == "headroomlabs-ai/headroom" {
                server.transport = "stdio".into();
                server.command = services::uvx().ok()?.to_string_lossy().into_owned();
                server.args = [
                    "--from",
                    "headroom-ai[mcp]==0.46.0",
                    "headroom",
                    "mcp",
                    "serve",
                ]
                .map(String::from)
                .to_vec();
            } else {
                return None;
            }
            Some(server)
        })
        .collect()
}

#[tauri::command]
pub async fn plugin_context(
    app: AppHandle,
    project: String,
    agent: String,
    text: String,
    session_start: Option<bool>,
) -> Result<String, String> {
    blocking(move || turn_context(&root(&app)?, &project, &agent, &text, session_start.unwrap_or(false))).await
}

#[cfg(test)]
fn build_context(root:&Path, project:&str, agent:&str, text:&str)->Result<String,String>{
    turn_context(root, project, agent, text, false)
}

fn turn_context(root:&Path, project:&str, agent:&str, text:&str, session_start:bool)->Result<String,String>{
        let mut lines=Vec::new();
        for p in read(&root)? {
            if !enabled(&p.config,&project,&agent){continue;}
            let dir=package(&root,&p.current)?;
            let id=&p.current.info.id;
            if p.current.selected.is_empty() { continue; }
            let root = skills::package_root(&dir);
            let mut entries = Vec::new();
            skills::list_root(&root, "", SkillScope::Library, &mut entries);
            for skill in entries {
                if !skill.has_skill_file {continue;}
                let token=format!("/{id}:{}",skill.folder);
                let mention=format!("@skill:{id}:{}",skill.folder);
                let invoke=text.split_whitespace().any(|s|s==token || s==mention);
                // AI Chat never inherits startup guidance or the ambient plugin catalog.
                if agent == "aichat" && !invoke { continue; }
                let startup=lifecycle::include_guidance(&p.config,project,id,&skill.folder,session_start);
                if invoke || startup {
                    let Ok(body)=skills::body_at(root.clone(), &skill.folder) else {continue};
                    lines.push(format!("{token} ({})\n{}",body.path,body.body));
                }else if !p.config.manual {
                    lines.push(format!("{token} — {} ({}/SKILL.md)",skill.description,skill.path));
                }
            }
        }
        Ok(if lines.is_empty(){String::new()}else{format!("Plugin skills. Read the matching SKILL.md when relevant, subject to project permissions.\n{}",lines.join("\n"))})
}

fn public_config(config:&Config)->Config {
    Config{manual:config.manual,guidance:config.guidance.clone(),..Default::default()}
}

// Build the registry locally. Never put project paths or endpoint approvals in shared storage.
pub(crate) fn migrate_packages(source:&Path,dest:&Path,choice:&str,token:&str)->Result<Option<crate::app_storage::MigrationStatus>,String>{
    if !source.is_dir() || source==dest {return Ok(None)}
    if source.is_symlink() || source.join("registry.json").is_symlink(){return Err("Linked plugin registry".into())}
    let mut combined=read_registry(dest)?;
    let mut collision=false;
    let mut items=read_registry(source)?;
    for item in &mut items {
        for version in std::iter::once(&item.current).chain(item.previous.as_ref()){
            let from=package(source,version)?;
            if !from.is_dir(){return Err(format!("Reconnect plugin package {}",from.display()))}
            if let Some(issue)=crate::app_storage::merge(&from,&package(dest,version)?,choice,token)?{return Ok(Some(issue))}
        }
        let local=approval(dest,&item.current)?;
        if !local.exists() && approval(source,&item.current)?.file_name()==local.file_name() {
            fs::create_dir_all(local.parent().unwrap()).map_err(|e|e.to_string())?;
            crate::fs_edit::atomic_write(&local,&serde_json::to_vec(&item.config).map_err(|e|e.to_string())?)?;
        }
        item.config=public_config(&item.config);
        match combined.iter_mut().find(|p|p.current.info.id==item.current.info.id){
            Some(previous) if previous.current.info.revision!=item.current.info.revision=>{
                collision=true;
                *previous=item.clone();
            },
            Some(_)=>{},
            None=>combined.push(item.clone()),
        }
    }
    if items.is_empty(){return Ok(None)}
    let registry=dest.join("registry.json");
    let bytes=serde_json::to_vec_pretty(&combined).map_err(|e|e.to_string())?;
    if collision {
        let stage=crate::app_storage::local().join("plugin-migration.json");
        crate::fs_edit::atomic_write(&stage,&bytes)?;
        return crate::app_storage::merge(&stage,&registry,choice,token)
    }
    fs::create_dir_all(dest).map_err(|e|e.to_string())?;
    if fs::read(&registry).ok().as_ref()!=Some(&bytes){crate::fs_edit::atomic_write(&registry,&bytes)?;}
    Ok(None)
}

#[test]
fn portable_packages_require_machine_approval(){
    let dir=std::env::temp_dir().join(format!("plugin-portable-{}",uuid::Uuid::new_v4()));
    let source=dir.join("origin");
    let other=dir.join("other");
    let info:Preview=serde_json::from_value(serde_json::json!({"id":"test/package","source":"test/package","revision":"a","skills":[],"detected":[],"readme":""})).unwrap();
    let current=Version{info,selected:vec![],installed:1,directory:"42".into()};
    let package=package(&source,&current).unwrap();
    fs::create_dir_all(&package).unwrap();
    fs::write(package.join("content"),"approved").unwrap();
    let mut config=Config{enabled:true,mcp:true,..Default::default()};
    config.endpoints.insert("private-path".into(),"http://localhost".into());
    mutate(&source,|list|{list.push(Plugin{current,config,previous:None}); Ok(())}).unwrap();
    assert!(read(&source).unwrap()[0].config.enabled);
    assert!(!fs::read_to_string(source.join("registry.json")).unwrap().contains("private-path"));
    crate::app_storage::copy_tree(&source,&other).unwrap();
    assert!(!read(&other).unwrap()[0].config.enabled);
    fs::write(package.join("content"),"changed").unwrap();
    assert!(!read(&source).unwrap()[0].config.enabled);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn approvals_follow_plugins_into_the_shared_library(){
    let dir=std::env::temp_dir().join(format!("plugin-library-{}",uuid::Uuid::new_v4()));
    let save=|root:&Path,id:&str,directory:&str|{
        let info:Preview=serde_json::from_value(serde_json::json!({"id":id,"source":id,"revision":"a","skills":[],"detected":[],"readme":""})).unwrap();
        let current=Version{info,selected:vec![],installed:1,directory:directory.into()};
        let package=package(root,&current).unwrap();
        fs::create_dir_all(&package).unwrap();
        fs::write(package.join("content"),id).unwrap();
        let config=Config{enabled:true,..Default::default()};
        let target=approval(root,&current).unwrap();
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target,serde_json::to_vec(&config).unwrap()).unwrap();
        let list=[Plugin{config:public_config(&config),current,previous:None}];
        fs::write(root.join("registry.json"),serde_json::to_vec(&list).unwrap()).unwrap();
    };
    let enabled=|root:&Path|read(root).unwrap().into_iter().filter(|p|p.config.enabled).map(|p|p.current.info.id).collect::<Vec<_>>();
    let earlier=dir.join("plugins");
    save(&earlier,"test/first","41");
    assert!(crate::app_storage::gather(&dir,"","").unwrap().is_none());
    let library=crate::app_storage::library(&dir,"plugins");
    assert_eq!(library,dir.join("skills-and-plugins/plugins"));
    assert_eq!(enabled(&library),["test/first"]);

    // An older build on a synced computer installs one more in the old place.
    save(&earlier,"test/second","42");
    assert!(crate::app_storage::gather(&dir,"","").unwrap().is_none());
    assert_eq!(enabled(&library),["test/first","test/second"]);
    assert!(!earlier.exists());

    // Another computer moved the synced files, so only this computer's approvals still have to follow.
    let synced=dir.join("synced");
    save(&synced.join("plugins"),"test/third","43");
    fs::create_dir_all(synced.join("skills-and-plugins")).unwrap();
    fs::rename(synced.join("plugins"),synced.join("skills-and-plugins/plugins")).unwrap();
    let library=crate::app_storage::library(&synced,"plugins");
    assert!(enabled(&library).is_empty());
    assert!(crate::app_storage::gather(&synced,"","").unwrap().is_none());
    assert_eq!(enabled(&library),["test/third"]);
    fs::remove_dir_all(dir).unwrap();
}
