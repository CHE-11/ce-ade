use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditorSettings {
    pub font_family: String,
    pub font_size: u32,
    pub line_height: u32,
    pub ligatures: bool,
    pub tab_size: u32,
    pub insert_spaces: bool,
    pub word_wrap: bool,
    pub wrap_globs: String,
    pub no_wrap_globs: String,
    pub completion_enabled: bool,
    pub completion_always_ignore: String,
    pub completion_model: String,
    pub completion_delay: u32,
    pub completion_multiline: bool,
    pub completion_tokens: u32,
    pub fold_levels: Vec<u8>,
    pub fold_sub_levels: bool,
    pub minimap: bool,
    pub line_numbers: String,
    pub render_whitespace: String,
    pub sticky_scroll: bool,
    pub bracket_pairs: bool,
    pub auto_close_tag: bool,
    pub auto_rename_tag: bool,
    pub auto_rename_tag_languages: String,
    pub cursor_style: String,
    pub smooth_scrolling: bool,
    pub auto_save: String,
    pub auto_save_delay: u32,
    pub format_on_save: bool,
    pub language_servers_enabled: bool,
    /// Built-in servers missing from a saved list are added back on load.
    pub language_servers: Vec<LanguageServerConfig>,
}

/// A language server the editor starts over stdio. `command` is the program and its arguments.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LanguageServerConfig {
    pub id: String,
    pub label: String,
    /// Monaco language ids this server handles.
    pub languages: Vec<String>,
    pub command: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn server(id: &str, label: &str, languages: &[&str], command: &[&str]) -> LanguageServerConfig {
    LanguageServerConfig {
        id: id.to_string(),
        label: label.to_string(),
        languages: languages.iter().map(|value| value.to_string()).collect(),
        command: command.iter().map(|value| value.to_string()).collect(),
        enabled: true,
    }
}

pub fn default_language_servers() -> Vec<LanguageServerConfig> {
    let mut servers = vec![
        server(
            "typescript",
            "TypeScript / JavaScript",
            &["typescript", "javascript"],
            &["typescript-language-server", "--stdio"],
        ),
        server(
            "python",
            "Python (Pyright)",
            &["python"],
            &["pyright-langserver", "--stdio"],
        ),
        server(
            "rust",
            "Rust (rust-analyzer)",
            &["rust"],
            &["rust-analyzer"],
        ),
        server("go", "Go (gopls)", &["go"], &["gopls"]),
        server("clangd", "C / C++ (clangd)", &["c", "cpp"], &["clangd"]),
    ];
    let sql: Vec<LanguageServerConfig> =
        serde_json::from_str(include_str!("../../types/sql-servers.json"))
            .expect("valid bundled SQL server defaults");
    servers.extend(sql);
    servers
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            font_family: String::new(),
            font_size: 11,
            line_height: 0,
            ligatures: false,
            tab_size: 2,
            insert_spaces: true,
            word_wrap: false,
            wrap_globs: String::new(),
            no_wrap_globs: String::new(),
            completion_enabled: true,
            completion_always_ignore: String::new(),
            completion_model: String::new(),
            completion_delay: 350,
            completion_multiline: true,
            completion_tokens: 256,
            fold_levels: Vec::new(),
            fold_sub_levels: false,
            minimap: false,
            line_numbers: "on".to_string(),
            render_whitespace: "selection".to_string(),
            sticky_scroll: true,
            bracket_pairs: true,
            auto_close_tag: true,
            auto_rename_tag: true,
            auto_rename_tag_languages: "*".to_string(),
            cursor_style: "line".to_string(),
            smooth_scrolling: true,
            auto_save: "off".to_string(),
            auto_save_delay: 1000,
            format_on_save: false,
            language_servers_enabled: true,
            language_servers: default_language_servers(),
        }
    }
}

fn default_true() -> bool {
    true
}

#[cfg(test)]
mod tests {
    #[test]
    fn editor_font_defaults_preserve_saved_preferences() {
        let defaults: super::EditorSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(defaults.font_size, 11);
        assert!(!defaults.ligatures);

        let saved: super::EditorSettings =
            serde_json::from_str(r#"{"fontSize":14,"ligatures":true}"#).unwrap();
        assert_eq!(saved.font_size, 14);
        assert!(saved.ligatures);
    }

    #[test]
    fn inline_completion_settings_round_trip() {
        let mut editor: super::EditorSettings =
            serde_json::from_str(r#"{"fontSize":17,"completionProjects":["c:/work/app"]}"#).unwrap();
        assert!(editor.completion_enabled);
        assert!(editor.completion_always_ignore.is_empty());
        assert_eq!(editor.completion_delay, 350);
        assert_eq!(editor.completion_tokens, 256);
        assert!(editor.completion_multiline);
        editor.completion_enabled = false;
        editor.completion_model = "provider/model".into();
        editor.completion_multiline = false;
        let saved = serde_json::to_value(&editor).unwrap();
        assert_eq!(saved["fontSize"], 17);
        assert_eq!(saved["completionEnabled"], false);
        assert!(saved.get("completionProjects").is_none());
        assert_eq!(serde_json::from_value::<super::EditorSettings>(saved).unwrap(), editor);
    }
}
