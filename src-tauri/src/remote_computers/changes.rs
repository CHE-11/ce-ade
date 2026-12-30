use super::*;
use std::path::Path;

// Only entries from the Controller's original manifest can replace or remove files.
// Incoming bytes remain in the inbox until the user approves the reviewed selection.
fn bytes(root:&Path,entry:&Entry)->Outcome<Vec<u8>> {
    use std::io::Read;
    use sha2::{Digest,Sha256};
    validate(std::slice::from_ref(entry), MAX_BYTES, MAX_FILES)?;
    let source=Source { root:root.to_owned(), path:root.join(&entry.path), file:entry.clone(), chunks:vec![] };
    let mut data=Vec::new();
    source.open()?.take(entry.size+1).read_to_end(&mut data).map_err(|e|e.to_string())?;
    if data.len() as u64!=entry.size || format!("{:x}",Sha256::digest(&data))!=entry.hash {
        return Err("File changed since the snapshot. Review a fresh copy.".into());
    }
    Ok(data)
}

fn review(root:&Path,source:Option<&Path>,before:Option<Entry>,after:Option<Entry>,apply:bool)->Outcome<Value>{
    let root=folder(root)?;
    let name=&after.as_ref().or(before.as_ref()).ok_or("Missing change.")?.path;
    if !safe_name(name) || before.as_ref().is_some_and(|f| &f.path!=name)
        || crate::agent_ignore::is_blocked(&root,name,false) {
        return Err("Protected or mismatched file.".into());
    }
    let target=root.join(name);
    let next=match &after {
        Some(f)=>bytes(&folder(source.ok_or("Fetch changes first.")?)?,f)?,
        None=>vec![]
    };
    let prior=match &before {
        Some(f)=>bytes(&root,f)?,
        None if target.try_exists().map_err(|e|e.to_string())?=>return Err("A local file already exists.".into()),
        None=>vec![]
    };
    if apply {
        match (before.is_some(),after.is_some()) {
            (true,true)=>crate::fs_edit::atomic_write(&target,&next)?,
            (true,false)=>fs::remove_file(target).map_err(|e|e.to_string())?,
            (false,true)=>{
                use std::io::Write;
                let mut file=create(&root,name)?;
                file.write_all(&next).map_err(|e|e.to_string())?;
            }
            _=>return Err("Missing change.".into())
        }
        return Ok(Value::Null);
    }
    fn preview(data:&[u8])->Option<&str>{
        if data.len()>512*1024 || data.contains(&0){return None}
        std::str::from_utf8(data).ok()
    }
    Ok(json!({"before":preview(&prior),"after":preview(&next)}))
}

#[tauri::command]
pub async fn computer_change(window:tauri::Webview,project:PathBuf,source:Option<PathBuf>,
    before:Option<Entry>,after:Option<Entry>,apply:bool)->Outcome<Value>{
    main_window(&window)?;
    crate::blocking(move||review(&project,source.as_deref(),before,after,apply)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn review_preserves_original_and_rejects_stale_apply(){
        let root=std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let source=child(&root,"received").unwrap();
        fs::write(root.join("sample.txt"),"before").unwrap();
        fs::write(source.join("sample.txt"),"after").unwrap();
        let entry=|path:&Path|collect(Some(path), &[path.join("sample.txt")]).unwrap().remove(0).file;
        let before=entry(&root);
        let after=entry(&source);
        let run=|apply|review(&root,Some(&source),Some(before.clone()),Some(after.clone()),apply);
        assert_eq!(run(false).unwrap()["after"],"after");
        assert_eq!(fs::read_to_string(root.join("sample.txt")).unwrap(),"before");
        fs::write(root.join("sample.txt"),"edited").unwrap();
        assert!(run(true).is_err());
        assert_eq!(fs::read_to_string(root.join("sample.txt")).unwrap(),"edited");
        fs::write(root.join("sample.txt"),"before").unwrap();
        run(true).unwrap();
        assert!(run(true).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
