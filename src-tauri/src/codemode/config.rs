use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Off,
    ReadOnly,
    Full,
}

pub fn deserialize_mode<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Mode, D::Error> {
    Ok(serde_json::from_value(Value::deserialize(d)?).unwrap_or_default())
}

impl Mode {
    pub fn effective(self, work: Option<&str>, permission: &str) -> Self {
        match (self, work, permission) {
            (Self::Off, _, _) => Self::Off,
            (
                _,
                Some("agent" | "debug"),
                "edit-project-ask" | "read-anywhere-edit-project" | "approve-all" | "full-access",
            ) => self,
            (
                _,
                Some("plan" | "ask" | "agent" | "debug"),
                "read-project-strict"
                | "read-project-ask"
                | "approve-reads"
                | "edit-project-ask"
                | "read-anywhere-edit-project"
                | "approve-all"
                | "full-access",
            ) => Self::ReadOnly,
            _ => Self::Off,
        }
    }
}

#[test]
fn codemode_settings_and_permissions() {
    #[derive(Deserialize, Serialize)]
    struct Settings {
        #[serde(default, deserialize_with = "deserialize_mode", rename = "codeMode")]
        mode: Mode,
    }
    for raw in [
        "{}",
        r#"{"codeMode":null}"#,
        r#"{"codeMode":1}"#,
        r#"{"codeMode":"on"}"#,
    ] {
        assert_eq!(
            serde_json::from_str::<Settings>(raw).unwrap().mode,
            Mode::Off
        );
    }
    for mode in [Mode::Off, Mode::ReadOnly, Mode::Full] {
        let value = serde_json::to_value(Settings { mode }).unwrap();
        assert_eq!(
            serde_json::from_value::<Settings>(value).unwrap().mode,
            mode
        );
        assert_eq!(mode.effective(Some("agent"), "full-access"), mode);
        assert_eq!(mode.effective(Some("swarm"), "full-access"), Mode::Off);
        assert_eq!(mode.effective(Some("agent"), "policy"), Mode::Off);
        assert_ne!(mode.effective(Some("plan"), "full-access"), Mode::Full);
        assert_ne!(
            mode.effective(Some("agent"), "read-project-ask"),
            Mode::Full
        );
    }
}
