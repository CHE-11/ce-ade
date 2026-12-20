//! Run with node scripts/test-swarm-review.mjs. The native control command
//! sees synthetic review snapshots, never an active user project.
use super::*;
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
use tauri::{WebviewUrl, WebviewWindowBuilder};

fn register(id: &str) -> (Registration, Value, mpsc::Receiver<Action>) {
    let (sender, rx) = mpsc::channel();
    let latest = json!({
        "turnId":id,"revision":7,"phase":"Review drafts","note":"",
        "workers":[{"id":"author","state":"done","attempt":1,"task":{"role":"Author","file":"one.ts"},
            "drafts":[
                {"id":"first","file":"one.ts","status":"proposed","isNew":false,"edits":[{"before":"1","after":"2"}]},
                {"id":"second","file":"two.ts","status":"proposed","isNew":false,"edits":[{"before":"3","after":"4"}]}
            ]},
            {"id":"reviewer","state":"done","reviewFor":0,"attempt":1,"task":{"role":"Reviewer"},"result":"Checked both files."}]
    });
    RUNS.lock().unwrap().insert(
        id.into(),
        ActiveRun {
            cancelled: Default::default(),
            sender,
            project: "fixture".into(),
            agent: "test".into(),
            session: id.into(),
            latest: latest.clone(),
            waiters: vec![],
        },
    );
    (Registration(id.into()), latest, rx)
}

#[test]
#[ignore = "opens an isolated native review window"]
fn desktop_review() {
    let bundle = fs::read_to_string(
        std::env::var_os("CE_ADE_TEST_REVIEW").expect("Run scripts/test-swarm-review.mjs"),
    )
    .unwrap();
    let (_a, first, apply) = register("turn-apply");
    let (_b, second, discard) = register("turn-discard");
    let script = format!(
        "{bundle}\nSwarmReview.check({first},{second}).catch(e=>document.title='Failed '+String(e));"
    );
    let profile = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("swarm-ui-{}", std::process::id()));
    fs::create_dir(&profile).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().build.dev_url = None;
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(profile.clone()),
            data: Some(profile.clone()),
            local_data: Some(profile.clone()),
            cache: Some(profile.clone()),
            log: Some(profile.clone()),
        }));
    let (tx, rx) = mpsc::channel();
    let app=tauri::Builder::default().any_thread()
        .invoke_handler(tauri::generate_handler![crate::swarm_control])
        .register_uri_scheme_protocol("review",move |_,request|{
            let (mime,body)=if request.uri().path()=="/review.js" {
                ("application/javascript", script.as_bytes().to_vec())
            }else{
                ("text/html",br#"<!doctype html><meta charset="utf-8"><title>Swarm review test</title><body><div id="root"></div><script>window.onerror=m=>document.title='Failed '+m</script><script src="/review.js"></script></body>"#.to_vec())
            };
            tauri::http::Response::builder().header("Content-Type",mime).body(body).unwrap()
        })
        .setup(move |app|{
            WebviewWindowBuilder::new(app,"main",WebviewUrl::CustomProtocol("review://localhost/".parse()?))
                .title("Swarm review test").inner_size(660.,640.)
                .on_document_title_changed(|_,title|{if title.starts_with("Failed"){eprintln!("{title}")}})
                .build()?;
            let handle=app.handle().clone();
            thread::spawn(move ||{
                let result=(||->Result<(),String>{
                    let action=apply.recv_timeout(Duration::from_secs(25)).map_err(|_|"No selection received")?;
                    if action.kind!="applyDrafts" || action.revision!=7 || action.selected!=["second"]{
                        return Err("Unchecked draft was included or revision was lost".into());
                    }
                    let stop=discard.recv_timeout(Duration::from_secs(5)).map_err(|_|"No discard received")?;
                    if stop.kind!="discard" || !stop.selected.is_empty(){return Err("Discard included edits".into())}
                    eprintln!("Native Swarm review passed: empty selection disabled, second draft accepted, first rejected, next turn discarded.");
                    Ok(())
                })();
                let _=tx.send(result);
                handle.exit(0);
            });
            Ok(())
        }).build(context).unwrap();
    app.run_return(|_, _| {});
    let _ = fs::remove_dir_all(profile);
    rx.recv().unwrap().unwrap();
}
