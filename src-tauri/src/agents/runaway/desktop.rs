//! Windows process test. No real model discovery, sign-ins, usage probes or provider calls.
use super::*;
use std::{fs, sync::atomic::{AtomicBool,Ordering}, time::Instant};
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};

static SCRIPTED:AtomicBool=AtomicBool::new(false);
pub(super) fn enabled()->bool { SCRIPTED.load(Ordering::Acquire) }
const PROVIDERS:[&str;2]=["fixture-a","fixture-b"];
const DISCOVERIES:usize=20;

pub(super) fn validate(providers:&[Provider])->Result<(),String>{
    if providers.iter().all(|p|PROVIDERS.contains(&p.agent.as_str()) && p.combos.len()==1 && p.star==0){
        Ok(())
    }else{Err("Only scripted test providers are accepted.".into())}
}

pub(super) fn limits(agent:&str)->Result<Value,String>{
    let state=RUN.lock().unwrap();
    let run=state.as_ref().unwrap();
    let accepted=run.tasks.iter().filter(|t| t.state=="accepted").count();
    let spent=match agent {
        "fixture-a"=>accepted==2 && run.tasks.iter().any(|t|t.state=="review"&&t.turn.is_empty()),
        "fixture-b"=>accepted>=3+DISCOVERIES,
        _=>return Err("Unexpected test provider.".into())
    };
    Ok(json!({"status":"ok","measuredAt":now(),"windows":[{"id":"plan","usedPercent":if spent {100}else{5}}]}))
}

pub(super) fn script(req:&mut PromptRequest)->Result<(),String>{
    if !enabled(){return Ok(())}
    if !PROVIDERS.contains(&req.agent.as_str()){return Err("Unexpected provider.".into())}
    let state=RUN.lock().unwrap();
    let r=state.as_ref().unwrap();
    let task=r.tasks.iter().find(|t|t.turn==req.turn_id).ok_or("Unknown assignment")?;
    let count=r.tasks.iter().filter(|t|t.state=="accepted").count();
    req.prompt=match task.state.as_str(){
        "plan"|"discover"=>{
            let title=if task.goal.is_empty(){format!("Follow-up {count}")}else{format!("Implement {}",task.title)};
            format!("say {}",json!({"tasks":[{"title":title,"criteria":"confirm marker","reason":"desktop fixture","priority":2,"combo":0,"after":[]}]}))
        },
        "queued"=>format!("ask marker-{}\nsay Marker requested",task.title),
        "review"=>{
            let contents=fs::read_to_string(PathBuf::from(&task.path).join("ran.txt")).unwrap_or_default();
            let verdict=if contents.lines().any(|v|v==format!("marker-{}",task.title)){"accept"}else{"revise"};
            format!("say {}",json!({"decision":verdict,"reason":"checked marker on disk","combo":0}))
        },
        "route"=>"say {\"combo\":0}".into(),
        _=>return Err("Unexpected assignment state".into())
    };
    Ok(())
}

fn state(app:&AppHandle)->Run{
    command(app,"snapshot",None,None).unwrap().unwrap()
}

fn allow(request:&Value){
    super::super::respond_permission(request["turnId"].as_str(),request["requestId"].as_str().unwrap(),true,Some("once".into())).unwrap();
}

fn drive(app:&AppHandle,exit:bool){
    let deadline=Instant::now()+Duration::from_secs(240);
    let mut granted=HashSet::new();
    let mut last=String::new();
    loop {
        let r=state(app);
        let done=r.tasks.iter().filter(|t|t.state=="accepted").count();
        let status=format!("{} {} accepted={} index={}",r.phase,r.note,done,r.index);
        if status!=last {println!("{status}");last=status;}
        if r.phase=="Blocked" || Instant::now()>deadline {
            panic!("Unexpected halt: {:?}",r.tasks.iter().map(|t|(&t.state,&t.review)).collect::<Vec<_>>());
        }
        if exit && done==2 && !r.requests.is_empty(){
            let after=command(app,"exit",None,None).unwrap().unwrap();
            assert_eq!(after.phase,"Interrupted");
            assert!(!after.active());
            return
        }
        if r.phase=="Exhausted" {
            assert!(!exit);
            assert_eq!(r.index,2);
            assert_eq!(r.handoffs.len(),2);
            assert_eq!(done,3+DISCOVERIES);
            assert!(!r.active());
            return
        }
        for request in &r.requests{
            let t=r.tasks.iter().find(|t|request["turnId"]==t.turn).unwrap();
            if exit && t.path.ends_with("empty"){continue}
            if granted.insert(request["requestId"].clone()){allow(request)}
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[test]
#[ignore="Use node scripts/test-runaway-desktop.mjs with the isolated Windows fixture"]
fn scripted_desktop(){
    let home=PathBuf::from(std::env::var_os("CE_ADE_RUNAWAY_FIXTURE").unwrap());
    let profile=home.join("profile");
    assert!(home.file_name().unwrap().to_string_lossy().starts_with("runaway-desktop-"));
    assert!(crate::app_settings::state_folder().starts_with(&profile));
    assert!(crate::app_storage::local().starts_with(&profile));
    assert_eq!(std::env::var("CE_ADE_DAEMON_FAKE").as_deref(),Ok("15000"));
    let exit=std::env::var("CE_ADE_RUNAWAY_PHASE").unwrap()=="exit";
    let mut ctx=tauri::generate_context!();
    ctx.config_mut().app.windows.clear();
    ctx.config_mut().app.app_directories_override=Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides{
        config:Some(profile.clone()),data:Some(profile.clone()),local_data:Some(profile.clone()),cache:Some(profile.clone()),log:Some(profile)
    }));
    let app=tauri::Builder::default().any_thread().plugin(tauri_plugin_store::Builder::default().build()).build(ctx).unwrap();
    let app=app.handle();
    let exe=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/ce-ade.exe");
    let client=crate::daemon::launch::ensure(&remote::home(),&exe,|_|{}).unwrap();
    // Establish the event subscription to the isolated debug executable before the first prompt.
    assert!(remote::running_turns().is_empty());
    println!("Test host PID {} and isolated daemon PID {}",std::process::id(),client.hello().pid);
    SCRIPTED.store(true,Ordering::Release);
    let paths=["empty","alpha","beta"].map(|name|home.join(name));
    if exit {
        for dir in &paths {fs::create_dir(dir).unwrap();}
        for dir in &paths[1..]{
            let result=std::process::Command::new("git").args(["init","-q"]).current_dir(dir).status().unwrap();
            assert!(result.success());
        }
        let config=Config{
            providers:PROVIDERS.map(|agent|Provider{agent:agent.into(),star:0,combos:vec![Combo{model:"scripted".into(),thinking:String::new()}]}).to_vec(),
            goals:paths.iter().map(|p|Goal{id:uid(),text:p.file_name().unwrap().to_string_lossy().into_owned(),targets:vec![Target{path:p.to_str().unwrap().into(),project_id:None}]}).collect(),
        };
        command(app,"start",None,Some(config)).unwrap();
        drive(app,true);
        assert!(!paths[0].join("ran.txt").exists());
    } else {
        let previous=state(app);
        assert_eq!(previous.phase,"Interrupted");
        assert_eq!(previous.tasks.iter().filter(|t|t.state=="accepted").count(),2);
        assert!(previous.requests.is_empty());
        command(app,"resume",Some(previous.id),None).unwrap();
        drive(app,false);
        for dir in paths{
            let content=fs::read_to_string(dir.join("ran.txt")).unwrap();
            assert_eq!(content.lines().filter(|v|v.starts_with("marker-Implement")).collect::<Vec<_>>(),[format!("marker-Implement {}",dir.file_name().unwrap().to_string_lossy())]);
        }
    }
    remote::stop().unwrap();
}
