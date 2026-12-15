use super::*;
use serde_json::{Value,json};
use std::time::{Duration,Instant};

#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Compression {
    text:String,
    elapsed_ms:u64,
    saved:Option<u64>,
}

#[tauri::command]
pub async fn plugin_compress(app:AppHandle, project:String, agent:String, text:String, turn_id:Option<String>) -> Result<Option<Compression>,String>{
    lifecycle::during(turn_id, async {
    if text.len()<2048 || text.len()>2_000_000 || !plugins_list(app).await?.iter().any(|p|
        p.current.info.id=="headroomlabs-ai/headroom" && p.config.compress.contains(&project) && enabled(&p.config,&project,&agent)
    ){return Ok(None);}
    compress(&text,8787).await
    }).await
}

async fn compress(text:&str,port:u16)->Result<Option<Compression>,String>{
    if services::compression_ready(port) == Some(false) {
        return Ok(None);
    }
    request(text,port,Duration::from_secs(3)).await
}

// /livez can respond before the tokenizer is initialized. Only send synthetic
// content until the same lossless route used by attachments has worked.
pub(super) async fn warm_up(port:u16) -> bool {
    let sample = "INFO synthetic warm-up job completed successfully\n".repeat(256);
    matches!(request(&sample,port,Duration::from_secs(30)).await,Ok(Some(_)))
}

async fn request(text:&str,port:u16,timeout:Duration)->Result<Option<Compression>,String>{
    let started=Instant::now();
    let client=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(timeout).build().map_err(|e|e.to_string())?;
    services::check_health(&client,"headroomlabs-ai/headroom",port).await?;
    let mut res=client.post(format!("http://127.0.0.1:{port}/v1/compress")).json(&json!({
        // Local tokenizer hint only. The proxy receives attachment data, never the prompt.
        "model":"gpt-4o",
        "messages":[{"role":"tool","tool_call_id":"attachments","content":text}],
        "config":{"protect_recent":0,"mode":"lossless"}
    })).send().await.map_err(|_|"Headroom unavailable")?;
    if !res.status().is_success(){return Err(format!("Compression failed ({})",res.status()));}
    let mut data=Vec::new();
    while let Some(chunk)=res.chunk().await.map_err(|_|"Compression response interrupted")?{
        if data.len()+chunk.len()>4_000_000{return Err("Oversized compression result".into());}
        data.extend_from_slice(&chunk);
    }
    let result:Value=serde_json::from_slice(&data).map_err(|_|"Invalid compression result")?;
    let compressed=result["messages"][0]["content"].as_str().ok_or("Missing compression result")?;
    if compressed.trim().is_empty() || compressed.len()>=text.len(){return Ok(None);}
    Ok(Some(Compression{text:compressed.to_string(),elapsed_ms:started.elapsed().as_millis() as u64,saved:result["tokens_saved"].as_u64()}))
}

#[test]
#[ignore = "starts a local Headroom proxy using uvx"]
fn live_headroom_proxy(){
    let dir=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/plugin-checks/headroom-readiness");
    let port=std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let worker=services::test_headroom(&dir,port);
    let verify = || {
    tauri::async_runtime::block_on(async{
        let start=Instant::now();
        assert_eq!(services::compression_ready(port),Some(false));
        assert!(compress("private attachment",port).await.unwrap().is_none());
        while services::compression_ready(port)!=Some(true) {
            assert!(services::compression_ready(port).is_some(),"Worker exited before readiness");
            assert!(start.elapsed()<Duration::from_secs(275),"Proxy did not start");
            std::thread::sleep(Duration::from_millis(500));
        }
        println!("Compression ready after {:?}",start.elapsed());
        let input="INFO worker job completed successfully\n".repeat(500);
        let output=compress(&input,port).await.unwrap().expect("No compression");
        println!("Proxy input {} bytes, output {} bytes",input.len(),output.text.len());
        assert!(output.text.len()<input.len());
    });
    };
    verify();
    services::check_competitor("busy");
    #[cfg(windows)]
    {
        services::crash_test_proxy();
        services::check_competitor("busy");
        verify();
    }
    drop(worker);
    services::check_competitor("available");
    assert!(std::net::TcpStream::connect(("127.0.0.1",port)).is_err());
}
