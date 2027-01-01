use super::*;
use crate::{agent_cli::{hide_window,stop_tree},editor::resolve_program};
use std::{net::{Ipv4Addr,TcpStream,SocketAddr},process::{Command,Child,Stdio},sync::{LazyLock,Mutex},time::{Duration,Instant}};
use tauri::Manager;

const HEAD:&str="headroomlabs-ai/headroom";
const HIND:&str="hindsightai/hindsight";
const MEM:&str="thedotmack/claude-mem";

// Stale Python shims can precede a usable executable on Windows PATH.
pub fn uvx()->Result<PathBuf,String>{
    #[cfg(windows)]
    {
        use std::io::{Read,Seek,SeekFrom};
        for folder in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).filter(|p|p.is_absolute()){
            let path=folder.join("uvx.exe");
            let Ok(mut file)=fs::File::open(&path) else {continue};
            let mut header=[0u8;64];
            if file.read_exact(&mut header).is_err() || &header[..2]!=b"MZ"{continue;}
            let offset=u32::from_le_bytes(header[60..].try_into().unwrap());
            if file.seek(SeekFrom::Start(offset.into())).is_ok() && file.read_exact(&mut header[..6]).is_ok() && &header[..4]==b"PE\0\0"{
                let arch=u16::from_le_bytes([header[4],header[5]]);
                if arch==0x14c || arch==0x8664 || (arch==0xaa64 && cfg!(target_arch="aarch64")){return Ok(path);}
            }
        }
        Err("No valid Windows uvx.exe on PATH. Install uv and restart ce-ade.".into())
    }
    #[cfg(not(windows))]
    resolve_program("uvx")
}
static CHILDREN:LazyLock<Mutex<BTreeMap<String,Worker>>>=LazyLock::new(Default::default);

struct Worker {
    compression_ready: bool,
    child:Child,
    since:Instant,
    port:u16,
    _lease:fs::File,
    installing:bool,
    retries:u8,
    generation:Instant,
    dir:PathBuf,
}

impl Drop for Worker {
    fn drop(&mut self){
        if matches!(self.child.try_wait(),Ok(None)){stop_tree(&mut self.child);let _=self.child.wait();}
    }
}

pub fn stop(id:&str){
    if let Ok(mut children)=CHILDREN.lock(){children.remove(id);}
}
#[cfg(windows)]
pub(crate) fn usage_owners(owners: &mut crate::usage::Owners) {
    if let Ok(children) = CHILDREN.try_lock() {
        for (id, worker) in children.iter() {
            owners.insert(worker.child.id(), format!("Plugin {id}"));
        }
    }
}

pub fn shutdown(){
    if let Ok(mut children)=CHILDREN.lock(){children.clear();}
}

#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Status {
    owned:bool,
    reachable:bool,
    port:u16,
    message:String,
    runtime:String,
}

fn reachable(port:u16)->bool{
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST,port)),Duration::from_millis(250)).is_ok()
}

pub(super) async fn check_health(client:&reqwest::Client,id:&str,port:u16)->Result<(),String>{
    let route=match id {
        HEAD=>"/livez",
        MEM=>"/api/health",
        HIND=>"/health/ready",
        _=>return Err("Unknown provider".into()),
    };
    let mut res=client.get(format!("http://127.0.0.1:{port}{route}"))
        .timeout(Duration::from_secs(2)).send().await.map_err(|_|"Health check unavailable")?;
    if res.status()!=reqwest::StatusCode::OK{return Err(format!("Health check returned {}",res.status()));}
    let mut body=vec![];
    while let Some(part)=res.chunk().await.map_err(|_|"Health check interrupted")? {
        if body.len()+part.len()>65536{return Err("Invalid health response".into());}
        body.extend_from_slice(&part);
    }
    let doc:serde_json::Value=serde_json::from_slice(&body).map_err(|_|"Unexpected service response")?;
    let ready=match id{
        HEAD=>doc["service"]=="headroom-proxy" && doc["alive"]==true,
        MEM=>doc["status"]=="ok" && doc["initialized"]==true && doc["version"].is_string(),
        HIND=>doc.is_object() && (doc["status"].is_string()||doc["ready"]==true),
        _=>false,
    };
    if ready{Ok(())}else{Err("Provider not ready or wrong port".into())}
}

fn credential()->Result<keyring::Entry,String>{
    keyring::Entry::new(&format!("{}.plugins", crate::app_settings::profile()),"hindsight-api").map_err(|e|e.to_string())
}

fn isolated_command(program:PathBuf,dir:&Path)->Command{
    let mut command=Command::new(program);
    command.env_clear();
    for key in ["PATH","SYSTEMROOT","WINDIR","PATHEXT","COMSPEC","PROGRAMFILES","PROGRAMFILES(X86)","LANG","LC_ALL","TZ","SSL_CERT_FILE","SSL_CERT_DIR"] {
        if let Some(value)=std::env::var_os(key){command.env(key,value);}
    }
    for key in ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA"]{ command.env(key,dir); }
    for key in ["TEMP","TMP","TMPDIR"]{ command.env(key,dir.join("tmp")); }
    command.current_dir(dir)
        .env("UV_CACHE_DIR",dir.join("uv-cache"))
        .env("UV_PYTHON_INSTALL_DIR",dir.join("python"))
        .env("BUN_INSTALL_CACHE_DIR",dir.join("bun-cache"))
        .env("XDG_DATA_HOME",dir.join("data"))
        .env("XDG_CONFIG_HOME",dir.join("config"))
        .env("XDG_CACHE_HOME",dir.join("cache"))
        .env("HEADROOM_TELEMETRY","off");
    command
}

fn spawn(dir:&Path,id:&str,port:u16,installing:bool)->Result<Child,String>{
    fs::create_dir_all(dir.join("tmp")).map_err(|e|e.to_string())?;
    let mut cmd=if installing{
        let mut c=isolated_command(resolve_program("bun")?,dir);
        c.args(["add","--ignore-scripts","--exact","claude-mem@17.10.0"]);
        c
    } else if id==MEM{
        let mut c=isolated_command(resolve_program("bun")?,dir);
        c.arg(dir.join("node_modules/claude-mem/plugin/scripts/worker-service.cjs")).arg("--daemon")
          .env("CLAUDE_MEM_DATA_DIR",dir.join("data")).env("CLAUDE_MEM_WORKER_PORT",port.to_string())
          .env("CLAUDE_MEM_WORKER_HOST","127.0.0.1");
        c
    } else {
        let mut c=isolated_command(uvx()?,dir);
        c.args(["--python","3.12","--from"]);
        if id==HEAD{
            c.args(["headroom-ai[proxy]==0.46.0","headroom","proxy"]);
        }else{
            c.args(["hindsight-api==1.3.2","hindsight-api"]);
            if let Ok(key)=credential()?.get_password(){c.env("HINDSIGHT_API_LLM_API_KEY",key);}
        }
        c.args(["--host","127.0.0.1","--port",&port.to_string()]);c
    };
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(test)]
    cmd.stderr(Stdio::inherit());
    hide_window(&mut cmd);
    cmd.spawn().map_err(|e|e.to_string())
}

static ERRORS:LazyLock<Mutex<BTreeMap<String,String>>>=LazyLock::new(Default::default);

#[cfg(test)]
pub(super) fn test_headroom(dir:&Path,port:u16)->impl Drop {
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) { stop(HEAD); }
    }
    let lease = acquire_runtime(dir, HEAD, true).unwrap();
    let generation = Instant::now();
    let worker = Worker {compression_ready:false,child:spawn(dir,HEAD,port,false).unwrap(),port,dir:dir.into(),since:Instant::now(),generation,
        installing:false,retries:0,_lease:lease};
    CHILDREN.lock().unwrap().insert(HEAD.into(),worker);
    std::thread::spawn(move || supervise(HEAD.into(),generation));
    Guard
}

#[cfg(all(test,windows))]
pub(super) fn crash_test_proxy() {
    let pid = {
        let mut children = CHILDREN.lock().unwrap();
        let worker = children.get_mut(HEAD).unwrap();
        let pid = worker.child.id();
        stop_tree(&mut worker.child);
        worker.child.wait().unwrap();
        pid
    };
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let restarted = CHILDREN.lock().unwrap().get(HEAD)
            .is_some_and(|worker| worker.retries == 1 && worker.child.id() != pid);
        if restarted { break; }
        assert!(Instant::now() < deadline, "Supervisor failed to replace the crashed worker");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
#[ignore = "subprocess probe for live_headroom_proxy"]
fn competing_proxy_instance() {
    let Ok(expected) = std::env::var("CE_ADE_TEST_LEASE") else {return};
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/plugin-checks/headroom-readiness");
    let result = acquire_runtime(&dir, HEAD, false);
    if expected == "available" { result.unwrap(); }
    else { assert!(result.unwrap_err().contains("Another ce-ade instance")); }
}

#[cfg(test)]
pub(super) fn check_competitor(expected: &str) {
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact","plugins::services::competing_proxy_instance","--ignored"])
        .env("CE_ADE_TEST_LEASE",expected).status().unwrap();
    assert!(status.success());
}

#[test]
fn runtime_isolation(){
    let cmd=isolated_command(PathBuf::from("test"),Path::new("private"));
    let vars=cmd.get_envs().collect::<BTreeMap<_,_>>();
    assert!(vars.keys().all(|k| !k.to_string_lossy().contains("TOKEN") && !k.to_string_lossy().contains("API_KEY")));
    assert_eq!(cmd.get_current_dir(),Some(Path::new("private")));
    assert!(vars.values().any(|v|*v==Some(Path::new("private/uv-cache").as_os_str()) || *v==Some(Path::new("private").join("uv-cache").as_os_str())));
}

// None means this process does not manage the listener.
pub(super) fn compression_ready(port: u16) -> Option<bool> {
    let Ok(children) = CHILDREN.lock() else { return Some(false) };
    children.get(HEAD).filter(|worker| worker.port == port).map(|worker| worker.compression_ready)
}

fn supervise(id:String,generation:Instant) {
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let Ok(mut children)=CHILDREN.lock() else{return};
        let Some(worker)=children.get_mut(&id) else{return};
        if worker.generation!=generation{return;}
        let failed=match worker.child.try_wait() {
            Ok(None) if id == HEAD && !worker.compression_ready => {
                if worker.since.elapsed() >= Duration::from_secs(240) {
                    String::from("Headroom warm-up timed out. Check the runtime and restart.")
                } else {
                    let port = worker.port;
                    // Never hold the process registry while waiting on the local proxy.
                    drop(children);
                    if tauri::async_runtime::block_on(compression::warm_up(port)) {
                        let Ok(mut children) = CHILDREN.lock() else { return };
                        let Some(current) = children.get_mut(HEAD) else { return };
                        if current.generation != generation { return; }
                        current.compression_ready = matches!(current.child.try_wait(), Ok(None));
                    }
                    continue;
                }
            }
            Ok(None) if worker.since.elapsed()<Duration::from_secs(240)||reachable(worker.port)=>continue,
            Ok(None)=>String::from("Service timed out. Check dependencies and restart."),
            Err(e)=>e.to_string(),
            Ok(Some(exit))=>{
                if worker.installing && exit.success() {
                    worker.installing=false;
                }else if !worker.installing && worker.retries<1 && !reachable(worker.port) {
                    worker.retries+=1;
                }else{
                    if let Ok(mut log)=ERRORS.lock(){log.insert(id.clone(),format!("Process exited ({exit}). Check dependencies and restart."));}
                    children.remove(&id);
                    return;
                }
                match spawn(&worker.dir,&id,worker.port,false){
                    Ok(child)=>{worker.child=child;worker.since=Instant::now();worker.compression_ready=false;continue;}
                    Err(e)=>e
                }
            }
        };
        if let Ok(mut log)=ERRORS.lock(){log.insert(id.clone(),failed);}
        children.remove(&id);
        return;
    }
}

fn acquire_runtime(dir: &Path, id: &str, create: bool) -> Result<fs::File, String> {
    let parent = dir.parent().ok_or("Missing runtime parent")?;
    let lock = dir.with_extension("lock");
    if dir.is_symlink() || parent.is_symlink() || lock.is_symlink() {
        return Err("Invalid runtime directory".into());
    }
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    // Opening an existing lease must not truncate the current owner's file.
    let lease = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(lock).map_err(|e| e.to_string())?;
    lease.try_lock().map_err(|_| "Another ce-ade instance owns this service")?;
    let marker = dir.join(".ce-ade-runtime");
    if dir.exists() {
        if marker.is_symlink() || fs::read_to_string(marker).ok().as_deref() != Some(id) {
            return Err("Cannot verify ownership of the runtime folder.".into());
        }
    } else if create {
        fs::create_dir(dir).map_err(|e| e.to_string())?;
        fs::write(marker, id).map_err(|e| e.to_string())?;
    }
    Ok(lease)
}

#[test]
fn runtime_lease_survives_competition_and_recovers_after_exit() {
    use std::io::{BufRead, BufReader, Write};
    const CHILD: &str = "CE_ADE_PLUGIN_TEST_OWNER";
    let owner = std::env::var(CHILD).ok();
    let pid = owner.as_deref().and_then(|s| s.parse::<u32>().ok()).unwrap_or(std::process::id());
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/plugin-checks")
        .join(format!("lease-{pid}"));
    let dir = base.join("worker");
    if owner.is_some() {
        let _lease = acquire_runtime(&dir, HEAD, true).unwrap();
        println!("lease-acquired");
        std::io::stdout().flush().unwrap();
        std::thread::sleep(Duration::from_secs(15));
        return;
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "plugins::services::runtime_lease_survives_competition_and_recovers_after_exit", "--nocapture"])
        .env(CHILD, pid.to_string()).stdout(Stdio::piped()).spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    assert!(lines.any(|line| line.unwrap().contains("lease-acquired")));
    let blocked = acquire_runtime(&dir, HEAD, true).is_err();
    let deletion_blocked = acquire_runtime(&dir, HEAD, false).is_err();
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(blocked && deletion_blocked);
    assert!(acquire_runtime(&dir, MEM, false).is_err());
    let recovered = acquire_runtime(&dir, HEAD, true).unwrap();
    assert!(acquire_runtime(&dir, HEAD, true).is_err());
    drop(recovered);
    fs::remove_file(dir.join(".ce-ade-runtime")).unwrap();
    assert!(acquire_runtime(&dir, HEAD, false).is_err());
    fs::remove_file(dir.with_extension("lock")).unwrap();
    fs::remove_dir(dir).unwrap();
    fs::remove_dir(base).unwrap();
}

#[tauri::command]
pub async fn plugin_service(app:AppHandle,id:String,action:String,port:u16,secret:Option<String>)->Result<Status,String>{
    let provider=id.clone();
    let mut status=blocking(move||{
        let runtime=match id.as_str(){
            HEAD if port==8787=>"uvx",
            HIND if port>=1024=>"uvx",
            MEM if port>=1024=>"bun",
            _=>return Err("Unknown service or port".into()),
        };
        if !read(&root(&app)?)?.iter().any(|p|p.current.info.id==id){return Err("Install this plugin first".into());}
        let mut children=CHILDREN.lock().map_err(|_|"Service lock failed")?;
        if matches!(action.as_str(),"stop"|"restart"){children.remove(&id);}
        if id==HIND && action=="credential"{
            let entry=credential()?;
            let value=secret.ok_or("Missing key")?;
            if value.is_empty(){entry.delete_credential().map_err(|e|e.to_string())?;}
            else{entry.set_password(&value).map_err(|e|e.to_string())?;}
        }
        if action=="trash" && children.contains_key(&id){return Err("Stop the managed process before removing its data.".into());}
        if matches!(action.as_str(),"start"|"restart"|"trash")&&!children.contains_key(&id){
            if reachable(port){return Err("Port in use. Connect to the existing service or select another port.".into());}
            let dir=app.path().app_local_data_dir().map_err(|e|e.to_string())?.join("plugin-runtime").join(id.split('/').next_back().unwrap());
            let lease=acquire_runtime(&dir,&id,action!="trash")?;
            if action=="trash"{
                if dir.exists(){trash::delete(&dir).map_err(|e|e.to_string())?;}
                return Ok(Status{owned:false,reachable:false,port,message:"Stopped".into(),runtime:runtime.into()});
            }
            let installing=id==MEM&&!dir.join("node_modules/claude-mem/plugin/scripts/worker-service.cjs").is_file();
            let child=spawn(&dir,&id,port,installing)?;
            let generation=Instant::now();
            children.insert(id.clone(),Worker{compression_ready:false,child,generation,since:Instant::now(),port,_lease:lease,installing,dir,retries:0});
            if let Ok(mut log)=ERRORS.lock(){log.remove(&id);}
            let service=id.clone();
            std::thread::spawn(move || supervise(service,generation));
        }
        let mut message=ERRORS.lock().ok().and_then(|m|m.get(&id).cloned()).unwrap_or_default();
        let owned=children.contains_key(&id);
        let port=children.get(&id).map(|w|w.port).unwrap_or(port);
        let reachable=reachable(port);
        if owned||action=="stop"{message.clear();}
        if message.is_empty(){
            message=if reachable&&owned{"Listening"}else if reachable{"External listener"}else if owned{"Starting"}else if resolve_program(runtime).is_err(){"Missing runtime"}else{"Stopped"}.into();
        }
        Ok(Status{owned,reachable,port,message,runtime:runtime.into()})
    }).await?;
    if provider == HEAD && status.owned && compression_ready(status.port) == Some(false) {
        status.message = if status.reachable { "Warming up compression" } else { "Starting" }.into();
    } else if status.reachable {
        let client=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().map_err(|e|e.to_string())?;
        status.message=match check_health(&client,&provider,status.port).await{
            Ok(()) if status.owned=>"Ready".into(),
            Ok(())=>"External service ready".into(),
            Err(error)=>format!("Port occupied · {error}"),
        };
    }
    Ok(status)
}
