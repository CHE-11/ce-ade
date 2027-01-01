use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub repo: String,
    pub check: String,
    #[serde(default)]
    pub install: Option<String>,
    pub auto_merge: bool,
    #[serde(default)]
    pub strategy: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Branch {
    pub name: String,
    pub path: String,
    pub base: String,
    pub commit: String,
    pub diff: String,
    pub checks: Vec<String>,
}
