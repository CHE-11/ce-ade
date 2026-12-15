use super::*;
use std::{io::{BufRead, BufReader, Read, Write}, net::TcpListener};

fn fixture(id: &str, port: u16) -> Plugin {
    serde_json::from_value(json!({
        "current":{"info":{"id":id,"source":id,"revision":"test","skills":[],"detected":[],"readme":""},
            "installed":0,"selected":[],"directory":"1"},
        "config":{"enabled":true,"overrides":{"agent:blocked":false},"memory":{
            "one":{"port":port,"capture":true,"recall":true},
            "two":{"port":port,"recall":true}
        }}
    })).unwrap()
}

#[test]
fn local_memory_connectors_respect_scope_consent_and_provider_protocol() {
    for claude in [true,false] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let id = if claude {"thedotmack/claude-mem"} else {"hindsightai/hindsight"};
        let plugins = [fixture(id,port)];
        let receipts = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/plugin-checks")
            .join(format!("memory-{port}"));
        let worker = std::thread::spawn(move || {
            let mut saved = String::new();
            for i in 0..6 {
                let (mut stream,_) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut reader = BufReader::new(&stream);
                let mut path = String::new();
                reader.read_line(&mut path).unwrap();
                let mut size = 0;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).unwrap() == 0 || header.trim().is_empty() { break; }
                    if let Some(v) = header.to_lowercase().strip_prefix("content-length:") {
                        size = v.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0;size];
                reader.read_exact(&mut body).unwrap();
                let reply = if i % 2 == 0 {
                    assert!(path.starts_with(if claude {"GET /api/health "} else {"GET /health/ready "}));
                    assert!(body.is_empty());
                    r#"{"status":"ok","initialized":true,"version":"fixture"}"#.to_owned()
                } else if i == 1 {
                    let data: serde_json::Value = serde_json::from_slice(&body).unwrap();
                    if claude {
                        assert!(path.starts_with("POST /api/memory/save "));
                        assert_eq!(data["project"],bank("one"));
                        saved = data["text"].as_str().unwrap().to_owned();
                    } else {
                        assert!(path.starts_with(&format!("POST /v1/default/banks/{}/memories ",bank("one"))));
                        assert!(data["items"][0]["document_id"].as_str().unwrap().starts_with(&bank("one")));
                        saved = data["items"][0]["content"].as_str().unwrap().to_owned();
                    }
                    "{}".into()
                } else {
                    let scope = bank(if i==3 {"one"} else {"two"});
                    let expected = if claude {format!("GET /api/context/inject?project={scope} ")}
                        else {format!("POST /v1/default/banks/{scope}/memories/recall ")};
                    assert!(path.starts_with(&expected));
                    let value = if i==3 {saved.as_str()} else {""};
                    if claude {value.into()} else {json!({"results":[{"text":value}]}).to_string()}
                };
                write!(stream,"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",reply.len(),reply).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            for (project,agent,action) in [("one","blocked","capture"),("two","codex","capture"),
                ("one","codex","tools"),("one","codex","files"),("one","codex","unknown")] {
                assert!(request_for(&plugins,project,agent,action,"private",&receipts).await.unwrap().is_empty());
            }
            request_for(&plugins,"one","codex","capture","synthetic",&receipts).await.unwrap();
            let answer = request_for(&plugins,"one","hermes","recall","query",&receipts).await.unwrap();
            assert!(answer.contains("synthetic"));
            assert!(request_for(&plugins,"two","hermes","recall","query",&receipts).await.unwrap().is_empty());
        });
        worker.join().unwrap();
        if !claude {
            let dir = retention::scope(&receipts,"one",port,&bank("one")).unwrap();
            let paths: Vec<_> = fs::read_dir(&dir).unwrap().collect();
            assert_eq!(paths.len(),1);
            let file = paths.into_iter().next().unwrap().unwrap().path();
            assert_eq!(fs::metadata(&file).unwrap().len(),0);
            fs::remove_file(file).unwrap();
            fs::remove_dir(dir).unwrap();
            fs::remove_dir(receipts).unwrap();
        }
    }
}
