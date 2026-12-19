use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use web_push_native::{
    Auth, WebPushBuilder,
    jwt_simple::algorithms::ES256KeyPair,
    p256::{PublicKey, elliptic_curve::sec1::ToSec1Point},
};
const EVENTS: [&str; 5] = [
    "Approvals",
    "Questions",
    "Completion",
    "Failure",
    "Interruption",
];
pub(super) struct Push {
    key: ES256KeyPair,
    contact: String,
    storage: keyring::Entry,
    state: Value,
    pub(super) public: String,
    generation: String,
}
fn destination(sub: &Value) -> Option<WebPushBuilder> {
    let endpoint = sub["endpoint"].as_str()?;
    let url = Url::parse(endpoint).ok()?;
    if endpoint.len() > 1600
        || url.scheme() != "https"
        || url.host_str() != Some("web.push.apple.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.path().len() < 2
        || endpoint != url.as_str()
    {
        return None;
    }
    let key = B64.decode(sub["keys"]["p256dh"].as_str()?).ok()?;
    let secret = B64.decode(sub["keys"]["auth"].as_str()?).ok()?;
    Some(WebPushBuilder::new(
        endpoint.parse().ok()?,
        PublicKey::from_sec1_bytes(&key).ok()?,
        Auth::try_from(secret.as_slice()).ok()?,
    ))
}
impl Push {
    pub(super) fn load(origin: &str) -> Option<Self> {
        if !cfg!(windows) {
            return None;
        }
        let contact = std::env::var("CE_ADE_PUSH_CONTACT").ok()?;
        if !contact.starts_with("mailto:") || !contact.contains('@') {
            return None;
        }
        let account = format!("dev-{origin}");
        let origin = if cfg!(debug_assertions) {
            account.as_str()
        } else {
            origin
        };
        let storage = keyring::Entry::new("CE-ADE push subscription", origin).ok()?;
        let secret = keyring::Entry::new("CE-ADE VAPID", origin).ok()?;
        let key = match secret.get_secret() {
            Ok(bytes) => ES256KeyPair::from_bytes(&bytes).ok()?,
            Err(keyring::Error::NoEntry) => {
                let key = ES256KeyPair::generate();
                secret.set_secret(&key.to_bytes()).ok()?;
                key
            }
            Err(_) => return None,
        };
        let public = B64.encode(
            PublicKey::from_sec1_bytes(&key.public_key().to_bytes())
                .ok()?
                .to_sec1_point(false)
                .as_bytes(),
        );
        let state: Value = storage
            .get_password()
            .ok()
            .and_then(|v| serde_json::from_str(&v).ok())
            .filter(|v: &Value| v["public"] == public)
            .unwrap_or(Value::Null);
        Some(Self {
            key,
            contact,
            storage,
            state,
            public,
            generation: uid(),
        })
    }
    pub(super) fn summary(&self) -> Value {
        json!({"endpoint":self.state["subscription"]["endpoint"],"events":self.state.get("events").cloned().unwrap_or(json!([]))})
    }
    pub(super) fn save(&mut self, data: Value) -> Result<(), Code> {
        let events = data["events"].as_array().ok_or(Code::BAD_REQUEST)?;
        if events.len() > EVENTS.len()
            || events
                .iter()
                .any(|e| !EVENTS.contains(&e.as_str().unwrap_or("")))
        {
            return Err(Code::BAD_REQUEST);
        }
        let state = if events.is_empty() {
            Value::Null
        } else {
            let sub = &data["subscription"];
            destination(sub).ok_or(Code::BAD_REQUEST)?;
            json!({"subscription":{"endpoint":sub["endpoint"],"keys":{"p256dh":sub["keys"]["p256dh"],"auth":sub["keys"]["auth"]}},"events":events,"public":self.public})
        };
        self.generation = uid();
        if state.is_null() {
            self.state = Value::Null;
        }
        self.storage
            .set_password(&state.to_string())
            .map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
        self.state = state;
        Ok(())
    }
    pub(super) fn clear(&mut self) -> Result<(), String> {
        self.save(json!({"events":[]}))
            .map_err(|_| "Unable to revoke the stored push subscription".to_string())
    }
    pub(super) fn test(&self, shared: &Shared, snapshot: &Value) -> Result<(), String> {
        let builder = destination(&self.state["subscription"])
            .ok_or("Enable notifications on the iPhone first")?;
        let chat = snapshot["chats"][0]["id"]
            .as_str()
            .ok_or("Create a chat first")?;
        self.dispatch(shared, builder, json!({"chat":chat,"eventId":uid()}));
        Ok(())
    }
    pub(super) fn notify(&self, shared: &Shared, old: &Value, next: &Value) {
        let Some(events) = self.state["events"].as_array() else {
            return;
        };
        let Some(builder) = destination(&self.state["subscription"]) else {
            return;
        };
        let Some(previous) = old["chats"].as_array() else {
            return;
        };
        let Some(chats) = next["chats"].as_array() else {
            return;
        };
        for chat in chats.iter().take(100) {
            let before = previous.iter().find(|c| c["id"] == chat["id"]);
            let Some(kind) = transition(before, chat) else {
                continue;
            };
            if !events.iter().any(|e| e == kind) {
                continue;
            }
            let payload = json!({"chat":chat["id"],"eventId":uid()});
            self.dispatch(shared, builder.clone(), payload);
        }
    }
    fn dispatch(&self, shared: &Shared, builder: WebPushBuilder, payload: Value) {
        let Ok(request) = builder
            .clone()
            .with_vapid(&self.key, &self.contact)
            .build(payload.to_string())
        else {
            return;
        };
        let (parts, bytes) = request.into_parts();
        let generation = self.generation.clone();
        let state = Arc::downgrade(shared);
        tauri::async_runtime::spawn(async move {
            let Ok(client) = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(8))
                .build()
            else {
                return;
            };
            for wait in [0, 2, 8] {
                tokio::time::sleep(Duration::from_secs(wait)).await;
                let Some(shared) = state.upgrade() else {
                    return;
                };
                {
                    let Ok(s) = shared.lock() else { return };
                    if s.stop.is_none()
                        || s.push.as_ref().is_none_or(|p| p.generation != generation)
                    {
                        return;
                    }
                }
                let mut post = client.post(parts.uri.to_string());
                for (name, value) in &parts.headers {
                    post = post.header(name.as_str(), value.as_bytes());
                }
                let Ok(response) = post.body(bytes.clone()).send().await else {
                    continue;
                };
                match response.status().as_u16() {
                    404 | 410 => {
                        if let Ok(mut s) = shared.lock() {
                            if let Some(push) =
                                s.push.as_mut().filter(|p| p.generation == generation)
                            {
                                let _ = push.clear();
                            }
                        }
                        return;
                    }
                    500..=599 => continue,
                    _ => return,
                }
            }
        });
    }
}
fn transition(before: Option<&Value>, chat: &Value) -> Option<&'static str> {
    for r in chat["requests"].as_array()? {
        if !before
            .and_then(|c| c["requests"].as_array())
            .is_some_and(|rows| {
                rows.iter()
                    .any(|old| old["id"] == r["id"] && old["revision"] == r["revision"])
            })
        {
            return Some(if r["questions"].is_array() {
                "Questions"
            } else {
                "Approvals"
            });
        }
    }
    if before?["status"] == chat["status"] {
        return None;
    }
    match chat["status"].as_str()? {
        "Completed" => Some("Completion"),
        "Cancelled" => Some("Interruption"),
        "Failed" => Some("Failure"),
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_new_decisions_notify() {
        let row = json!({"requests":[{"id":"one"}]});
        assert_eq!(transition(None, &row), Some("Approvals"));
        assert_eq!(transition(Some(&row), &row), None);
        assert_eq!(
            transition(Some(&row), &json!({"requests":[],"status":"Completed"})),
            Some("Completion")
        );
    }
    #[test]
    fn rejects_external_endpoints() {
        assert!(destination(&json!({"endpoint":"https://example.org/test"})).is_none())
    }
}

#[cfg(test)]
mod encryption_tests {
    use super::*;
    #[test]
    fn generates_apple_request_without_transmitting() {
        let key = ES256KeyPair::generate();
        let recipient = ES256KeyPair::generate();
        let public = PublicKey::from_sec1_bytes(&recipient.public_key().to_bytes())
            .unwrap()
            .to_sec1_point(false);
        let mut sub = json!({"endpoint":"https://web.push.apple.com/example","keys":{"p256dh":B64.encode(public.as_bytes()),"auth":B64.encode([1u8;16])}});
        let builder = destination(&sub).unwrap();
        let request = builder
            .with_vapid(&key, "mailto:test@example.invalid")
            .build("private-test-message")
            .unwrap();
        assert!(
            !request
                .body()
                .windows(20)
                .any(|s| s == b"private-test-message")
        );
        assert!(request.headers().contains_key("authorization"));
        sub["endpoint"] = json!("https://web.push.apple.com.example.org/out");
        assert!(destination(&sub).is_none());
    }
}
