use super::*;

fn slice(entries: &[Value], before: Option<usize>) -> Result<Value, String> {
    let end = before.unwrap_or(entries.len());
    if end > entries.len() {
        return Err("History changed".into());
    }
    let start = end.saturating_sub(80);
    Ok(json!({"entries":&entries[start..end],"cursor":(start>0).then(||start.to_string())}))
}

pub(super) fn page(data: &Value) -> Result<Value, String> {
    let arg = |key: &str| data[key].as_str().ok_or("Missing session");
    let record =
        crate::agents::portable_record(arg("path")?, arg("agent")?, arg("name")?, arg("record")?)?;
    let before = match arg("cursor")? {
        "latest" => None,
        value => Some(value.parse().map_err(|_| "Invalid cursor")?),
    };
    slice(
        record["entries"].as_array().ok_or("Missing history")?,
        before,
    )
}

#[test]
fn pages_to_start() {
    let entries: Vec<_> = (0..913).map(|i| json!(i)).collect();
    let mut end = entries.len();
    while end > 0 {
        let page = slice(&entries, Some(end)).unwrap();
        let rows = page["entries"].as_array().unwrap();
        assert_eq!(rows.last(), Some(&json!(end - 1)));
        assert!(rows.len() <= 80);
        end -= rows.len();
        assert_eq!(page["cursor"], json!((end > 0).then(|| end.to_string())));
    }
    assert!(slice(&entries, Some(914)).is_err());
}
