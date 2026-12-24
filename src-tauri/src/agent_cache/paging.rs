//! Walk backwards from a source message/part, without normalizing the older prefix.
use serde_json::{Value, json};

const CHANGED: &str = "Chat history changed. Reopen this conversation to refresh it.";

pub(crate) fn window(
    count: usize,
    cursor: Option<&Value>,
    mut entries: impl FnMut(usize) -> Vec<Value>,
) -> Result<Value, String> {
    let (turn_limit, conversation_limit, item_limit, byte_limit) = if cursor.is_some() {
        (40, 150, 1000, 2_097_152)
    } else {
        (10, 75, 500, 1_048_576)
    };
    let mut end = count;
    let mut part = None;
    if let Some(c) = cursor {
        let number = |key: &str| {
            c[key]
                .as_u64()
                .and_then(|v| usize::try_from(v).ok())
                .ok_or(CHANGED)
        };
        let msg = number("message")?;
        if msg >= count {
            return Err(CHANGED.into());
        }
        end = msg + 1;
        part = Some(number("part")?);
    }
    let mut output = Vec::new();
    let mut size = 128;
    let mut conversations = 0;
    let mut turns = 0;
    let mut tools = 0;
    let mut older = None;
    let mut boundary = None;
    'messages: while end > 0 {
        end -= 1;
        let mut rows = entries(end);
        if let Some(n) = part.take() {
            if rows.get(n).and_then(|r| r["id"].as_str()) != cursor.and_then(|c| c["id"].as_str())
                || n >= rows.len()
            {
                return Err(CHANGED.into());
            }
            rows.truncate(n);
        }
        while let Some(mut row) = rows.pop() {
            if row["kind"] == "tool" && row["status"] == "completed" {
                tools += 1;
                if (row.get("output").is_some() || row.get("input").is_some())
                    && (tools > 150
                        || row["output"].as_str().is_some_and(|s| s.len() > 8192)
                        || row.get("input").is_some_and(|v| v.to_string().len() > 8192))
                {
                    let pointer = json!({"message":end, "part":rows.len(), "id":row["id"]});
                    if let Some(fields) = row.as_object_mut() {
                        fields.remove("output");
                        fields.remove("input");
                        fields.insert("deferred".into(), pointer);
                    }
                }
            }
            let user = row["kind"] == "user";
            let conversation = user || row["kind"] == "message";
            let bytes = serde_json::to_vec(&row).map_err(|e| e.to_string())?.len() + 1;
            if !output.is_empty()
                && (turns >= turn_limit
                    || output.len() >= item_limit
                    || (conversation && conversations >= conversation_limit)
                    || size + bytes > byte_limit)
            {
                // Prefer whole turns. If a single turn exceeds the budget, always
                // consume at least one item, even an individually oversized one.
                if let Some((length, anchor)) = boundary {
                    output.truncate(length);
                    older = Some(anchor);
                }
                break 'messages;
            }
            size += bytes;
            conversations += usize::from(conversation);
            turns += usize::from(user);
            older = Some(json!({"message":end,"part":rows.len(),"id":row["id"]}));
            output.push(row);
            if user {
                boundary = Some((output.len(), older.clone().unwrap()));
            }
        }
        if end == 0 {
            older = None;
        }
    }
    output.reverse();
    Ok(json!({"entries":output,"older":older}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paging_is_gapless_even_with_huge_turns_and_appended_messages() {
        let mut data: Vec<Vec<Value>> = (0..210)
            .map(|i| {
                vec![
                    json!({"id":format!("user-{i}"),"kind":"user"}),
                    json!({"id":format!("reply-{i}"),"kind":"message"}),
                ]
            })
            .collect();
        data.insert(
            60,
            (0..1510)
                .map(|i| json!({"id":format!("work-{i}"),"kind":"tool"}))
                .collect(),
        );
        data.push(vec![
            json!({"id":"large","kind":"message","text":"x".repeat(2_100_000)}),
        ]);
        let expected: Vec<_> = data.iter().flatten().cloned().collect();
        let mut result = vec![];
        let mut cursor = None;
        for pass in 0..30 {
            let page = window(data.len(), cursor.as_ref(), |i| data[i].clone()).unwrap();
            let entries = page["entries"].as_array().unwrap();
            assert!(!entries.is_empty());
            if pass == 0 {
                assert_eq!(entries.len(), 1);
                data.push(vec![json!({"id":"live","kind":"message"})]);
            }
            result.splice(..0, entries.iter().cloned());
            if page["older"].is_null() {
                break;
            }
            cursor = Some(page["older"].clone());
        }
        assert_eq!(result.len(), expected.len());
        assert!(result == expected);
    }
    #[test]
    fn completed_work_keeps_order_and_defers_only_heavy_or_old_details() {
        let page = window(152, None, |i| {
            vec![json!({"id":i.to_string(),"kind":"tool",
            "status":"completed","input":{"n":i},"output":"x".repeat(if i==151 {8193} else {3})})]
        })
        .unwrap();
        let entries = page["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 152);
        for i in [0, 1, 151] {
            assert_eq!(
                entries[i]["deferred"],
                json!({"message":i,"part":0,"id":i.to_string()})
            );
            assert!(entries[i].get("output").is_none() && entries[i].get("input").is_none());
        }
        assert_eq!(entries[2]["output"], "xxx");
        assert_eq!(entries[150]["input"]["n"], 150);
    }
    #[test]
    fn newest_ten_turns_and_stale_cursor() {
        let page = window(100, None, |i| {
            vec![json!({"id":i.to_string(),"kind":"user"})]
        })
        .unwrap();
        assert_eq!(page["entries"].as_array().unwrap().len(), 10);
        assert_eq!(page["older"]["message"], 90);
        assert!(
            window(100, Some(&page["older"]), |_| vec![
                json!({"id":"different"})
            ])
            .is_err()
        );
        assert!(window(1, Some(&page["older"]), |_| vec![]).is_err());
    }
}
