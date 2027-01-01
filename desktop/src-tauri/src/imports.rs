use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use ignore::WalkBuilder;
use regex::Regex;
use serde::Serialize;

const MAX_SYMBOLS: usize = 50;
const MAX_SYMBOL_LEN: usize = 120;
const MAX_FILE_BYTES: u64 = 1_048_576;
const MAX_RESULTS_PER_SYMBOL: usize = 8;

const SKIPPED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    ".hg",
    ".svn",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    "venv",
    "bin",
    "obj",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolExport {
    pub symbol: String,
    pub path: String,
    pub package_specifier: Option<String>,
    pub export_kind: String,
    pub type_only: bool,
    pub container: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LanguageFamily {
    JsTs,
    Python,
    Rust,
    Go,
    JavaKotlin,
    CSharp,
    CCpp,
    Php,
}

impl LanguageFamily {
    fn from_language(language: &str) -> Option<Self> {
        match language.trim().to_ascii_lowercase().as_str() {
            "typescript" | "javascript" | "typescriptreact" | "javascriptreact" | "vue" | "svelte" => {
                Some(Self::JsTs)
            }
            "python" => Some(Self::Python),
            "rust" => Some(Self::Rust),
            "go" => Some(Self::Go),
            "java" | "kotlin" => Some(Self::JavaKotlin),
            "csharp" => Some(Self::CSharp),
            "c" | "cpp" => Some(Self::CCpp),
            "php" => Some(Self::Php),
            _ => None,
        }
    }

    fn matches_path(self, rel_path: &str) -> bool {
        let lower = rel_path.to_ascii_lowercase();
        if self == Self::JsTs && lower.ends_with(".d.ts") {
            return true;
        }
        let Some((_, ext)) = lower.rsplit_once('.') else {
            return false;
        };
        match self {
            Self::JsTs => matches!(
                ext,
                "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" | "vue" | "svelte"
            ),
            Self::Python => matches!(ext, "py" | "pyi"),
            Self::Rust => ext == "rs",
            Self::Go => ext == "go",
            Self::JavaKotlin => matches!(ext, "java" | "kt" | "kts"),
            Self::CSharp => ext == "cs",
            Self::CCpp => matches!(ext, "h" | "hpp" | "hh" | "hxx"),
            Self::Php => ext == "php",
        }
    }
}

#[derive(Debug, Clone)]
struct CandidateMatch {
    export: SymbolExport,
    freq: usize,
}

fn is_valid_symbol(symbol: &str) -> bool {
    if symbol.is_empty() || symbol.len() > MAX_SYMBOL_LEN {
        return false;
    }
    let mut chars = symbol.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_' || first == '$')
        && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '$')
}

fn normalize_rel(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

fn same_rel_path(a: &str, b: &str) -> bool {
    #[cfg(windows)]
    {
        a.eq_ignore_ascii_case(b)
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

fn is_test_path(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    lower.contains("/__tests__/")
        || lower.starts_with("__tests__/")
        || lower.contains(".test.")
        || lower.contains(".spec.")
        || lower.ends_with("_test.go")
        || lower.ends_with("_test.rs")
        || lower.ends_with("_test.py")
}

fn js_ts_stem_symbol(rel_path: &str) -> Option<&str> {
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    let stem = file_name
        .strip_suffix(".d.ts")
        .or_else(|| file_name.rsplit_once('.').map(|(s, _)| s))
        .unwrap_or(file_name);
    if stem.eq_ignore_ascii_case("index") {
        let dir = rel_path.rsplit_once('/')?.0;
        dir.rsplit('/').next().filter(|name| !name.is_empty())
    } else {
        Some(stem)
    }
}

fn collect_project_files(project: &Path) -> Vec<String> {
    if let Some(files) = crate::index::indexed_files(project) {
        return files;
    }
    let mut builder = WalkBuilder::new(project);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !SKIPPED_DIRS.iter().any(|dir| name.eq_ignore_ascii_case(dir))
        });

    let mut files = Vec::new();
    for entry in builder.build().flatten() {
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        if let Ok(rel) = entry.path().strip_prefix(project) {
            files.push(normalize_rel(&rel.to_string_lossy()));
        }
    }
    files
}

struct JsTsRegexes {
    named_value: Regex,
    named_type: Regex,
    export_list: Regex,
    namespace_reexport: Regex,
    default_decl: Regex,
    default_ident: Regex,
    cjs_export: Regex,
    import_named: Regex,
    import_default: Regex,
    import_ns: Regex,
}

fn js_ts_regexes() -> &'static JsTsRegexes {
    static RE: OnceLock<JsTsRegexes> = OnceLock::new();
    RE.get_or_init(|| JsTsRegexes {
        named_value: Regex::new(
            r"(?m)^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function\s*\*?|abstract\s+class|class|const\s+enum|enum|const|let|var|namespace)\s+([A-Za-z_$][\w$]*)\b",
        )
        .expect("valid regex"),
        named_type: Regex::new(
            r"(?m)^\s*export\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)\b",
        )
        .expect("valid regex"),
        export_list: Regex::new(r"(?s)\bexport\s+(type\s+)?\{([^}]+)\}").expect("valid regex"),
        namespace_reexport: Regex::new(r"\bexport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\b")
            .expect("valid regex"),
        default_decl: Regex::new(
            r"(?m)^\s*export\s+default\s+(?:async\s+)?(?:function\s*\*?|abstract\s+class|class)\s+([A-Za-z_$][\w$]*)\b",
        )
        .expect("valid regex"),
        default_ident: Regex::new(
            r"(?m)^\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*(?:;|\r?\n|$)",
        )
        .expect("valid regex"),
        cjs_export: Regex::new(r"(?m)\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=")
            .expect("valid regex"),
        import_named: Regex::new(
            r#"(?s)\bimport\s+(type\s+)?(?:\*\s+as\s+[A-Za-z_$][\w$]*\s*,\s*|[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]"#,
        )
        .expect("valid regex"),
        import_default: Regex::new(
            r#"(?m)^\s*import\s+(type\s+)?([A-Za-z_$][\w$]*)\s*(?:,\s*\{[^}]*\}\s*)?from\s*['"]([^'"]+)['"]"#,
        )
        .expect("valid regex"),
        import_ns: Regex::new(
            r#"(?m)^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]"#,
        )
        .expect("valid regex"),
    })
}

fn is_external_package_specifier(specifier: &str) -> bool {
    !specifier.is_empty()
        && !specifier.starts_with('.')
        && !specifier.starts_with('/')
        && !specifier.starts_with("@/")
        && !specifier.starts_with("~/")
        && !specifier.starts_with('#')
}

fn scan_js_ts(
    rel_path: &str,
    content: &str,
    wanted: &HashSet<&str>,
    out: &mut Vec<SymbolExport>,
) {
    let re = js_ts_regexes();
    let is_dts = rel_path.to_ascii_lowercase().ends_with(".d.ts");

    for cap in re.named_value.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: is_dts,
                container: None,
            });
        }
    }

    for cap in re.named_type.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: true,
                container: None,
            });
        }
    }

    for cap in re.export_list.captures_iter(content) {
        let outer_type = cap.get(1).is_some();
        let body = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        for raw in body.split(',') {
            let mut item = raw.trim();
            if item.is_empty() {
                continue;
            }
            let item_type = if let Some(rest) = item.strip_prefix("type ") {
                item = rest.trim();
                true
            } else {
                false
            };
            let exported = item
                .split_once(" as ")
                .map(|(_, alias)| alias.trim())
                .unwrap_or(item);
            if wanted.contains(exported) {
                out.push(SymbolExport {
                    symbol: exported.to_string(),
                    path: rel_path.to_string(),
                    package_specifier: None,
                    export_kind: "named".to_string(),
                    type_only: outer_type || item_type || is_dts,
                    container: None,
                });
            }
        }
    }

    for cap in re.namespace_reexport.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: None,
            });
        }
    }

    let mut matched_default = false;
    for cap in re.default_decl.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            matched_default = true;
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "default".to_string(),
                type_only: false,
                container: None,
            });
        }
    }
    for cap in re.default_ident.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            matched_default = true;
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "default".to_string(),
                type_only: false,
                container: None,
            });
        }
    }

    if !matched_default
        && content.contains("export default")
        && let Some(stem) = js_ts_stem_symbol(rel_path)
        && wanted.contains(stem)
    {
        out.push(SymbolExport {
            symbol: stem.to_string(),
            path: rel_path.to_string(),
            package_specifier: None,
            export_kind: "default".to_string(),
            type_only: false,
            container: None,
        });
    }

    for cap in re.cjs_export.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: None,
            });
        }
    }

    for cap in re.import_named.captures_iter(content) {
        let outer_type = cap.get(1).is_some();
        let spec = cap.get(3).map(|m| m.as_str()).unwrap_or("");
        if !is_external_package_specifier(spec) {
            continue;
        }
        let body = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        for raw in body.split(',') {
            let mut item = raw.trim();
            if item.is_empty() {
                continue;
            }
            let item_type = if let Some(rest) = item.strip_prefix("type ") {
                item = rest.trim();
                true
            } else {
                false
            };
            let local = item
                .split_once(" as ")
                .map(|(_, alias)| alias.trim())
                .unwrap_or(item);
            if wanted.contains(local) {
                out.push(SymbolExport {
                    symbol: local.to_string(),
                    path: String::new(),
                    package_specifier: Some(spec.to_string()),
                    export_kind: "named".to_string(),
                    type_only: outer_type || item_type,
                    container: None,
                });
            }
        }
    }

    for cap in re.import_default.captures_iter(content) {
        let is_type = cap.get(1).is_some();
        let local = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        let spec = cap.get(3).map(|m| m.as_str()).unwrap_or("");
        if wanted.contains(local) && is_external_package_specifier(spec) && local != "type" {
            out.push(SymbolExport {
                symbol: local.to_string(),
                path: String::new(),
                package_specifier: Some(spec.to_string()),
                export_kind: "default".to_string(),
                type_only: is_type,
                container: None,
            });
        }
    }

    for cap in re.import_ns.captures_iter(content) {
        let local = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let spec = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        if wanted.contains(local) && is_external_package_specifier(spec) {
            out.push(SymbolExport {
                symbol: local.to_string(),
                path: String::new(),
                package_specifier: Some(spec.to_string()),
                export_kind: "namespace".to_string(),
                type_only: false,
                container: None,
            });
        }
    }
}

struct OtherLangRegexes {
    py_def: Regex,
    py_assign: Regex,
    py_from_import: Regex,
    rs_pub: Regex,
    rs_use: Regex,
    go_pkg: Regex,
    go_decl: Regex,
    jk_pkg: Regex,
    jk_decl: Regex,
    cs_ns: Regex,
    cs_decl: Regex,
    c_decl: Regex,
    c_typedef: Regex,
    c_fn: Regex,
    php_ns: Regex,
    php_decl: Regex,
}

fn other_regexes() -> &'static OtherLangRegexes {
    static RE: OnceLock<OtherLangRegexes> = OnceLock::new();
    RE.get_or_init(|| OtherLangRegexes {
        py_def: Regex::new(r"(?m)^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)\b")
            .expect("valid regex"),
        py_assign: Regex::new(r"(?m)^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=").expect("valid regex"),
        py_from_import: Regex::new(r"(?m)^from\s+([\w.]+)\s+import\s+([^\n#]+)")
            .expect("valid regex"),
        rs_pub: Regex::new(
            r"(?m)^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:fn|struct|enum|trait|type|const|static|mod)\s+([A-Za-z_]\w*)\b",
        )
        .expect("valid regex"),
        rs_use: Regex::new(r"(?m)^\s*use\s+((?:[A-Za-z_]\w*::)+([A-Za-z_]\w*))\s*;")
            .expect("valid regex"),
        go_pkg: Regex::new(r"(?m)^\s*package\s+([A-Za-z_]\w*)\b").expect("valid regex"),
        go_decl: Regex::new(r"(?m)^(?:func|type|var|const)\s+([A-Z]\w*)\b").expect("valid regex"),
        jk_pkg: Regex::new(r"(?m)^\s*package\s+([\w.]+)").expect("valid regex"),
        jk_decl: Regex::new(
            r"(?m)^\s*(?:(?:public|internal|abstract|final|sealed|data|open|enum|annotation|static)\s+)*(?:class|interface|enum|record|object|fun)\s+([A-Za-z_]\w*)\b",
        )
        .expect("valid regex"),
        cs_ns: Regex::new(r"(?m)^\s*namespace\s+([\w.]+)").expect("valid regex"),
        cs_decl: Regex::new(
            r"(?m)^\s*(?:public|internal)\s+(?:(?:static|abstract|sealed|partial|readonly|ref)\s+)*(?:class|interface|struct|enum|record|delegate)\s+(?:[A-Za-z_][\w<>,\s]*\s+)?([A-Za-z_]\w*)\b",
        )
        .expect("valid regex"),
        c_decl: Regex::new(r"(?m)^\s*(?:class|struct|enum(?:\s+class)?|using)\s+([A-Za-z_]\w*)\b")
            .expect("valid regex"),
        c_typedef: Regex::new(r"(?m)^\s*typedef\b[^;\n]*\b([A-Za-z_]\w*)\s*;")
            .expect("valid regex"),
        c_fn: Regex::new(r"(?m)^[A-Za-z_][\w\s\*&:<>]*\b([A-Za-z_]\w*)\s*\(")
            .expect("valid regex"),
        php_ns: Regex::new(r"(?m)^\s*namespace\s+([\w\\]+)\s*;").expect("valid regex"),
        php_decl: Regex::new(
            r"(?m)^\s*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum|function)\s+([A-Za-z_]\w*)\b",
        )
        .expect("valid regex"),
    })
}

fn scan_python(rel_path: &str, content: &str, wanted: &HashSet<&str>, out: &mut Vec<SymbolExport>) {
    let re = other_regexes();
    for cap in re.py_def.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: None,
            });
        }
    }
    for cap in re.py_assign.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: None,
            });
        }
    }
    for cap in re.py_from_import.captures_iter(content) {
        let module = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        if module.starts_with('.') || module.is_empty() {
            continue;
        }
        let names = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        for raw in names.split(',') {
            let item = raw.trim().trim_matches(|c| c == '(' || c == ')');
            let local = item
                .split_once(" as ")
                .map(|(_, alias)| alias.trim())
                .unwrap_or(item);
            if wanted.contains(local) {
                out.push(SymbolExport {
                    symbol: local.to_string(),
                    path: String::new(),
                    package_specifier: Some(module.to_string()),
                    export_kind: "named".to_string(),
                    type_only: false,
                    container: None,
                });
            }
        }
    }
}

fn scan_rust(rel_path: &str, content: &str, wanted: &HashSet<&str>, out: &mut Vec<SymbolExport>) {
    let re = other_regexes();
    for cap in re.rs_pub.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: None,
            });
        }
    }
    for cap in re.rs_use.captures_iter(content) {
        let full = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let sym = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        if wanted.contains(sym) && !full.starts_with("crate::") && !full.starts_with("self::") && !full.starts_with("super::") {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: String::new(),
                package_specifier: Some(full.to_string()),
                export_kind: "named".to_string(),
                type_only: false,
                container: None,
            });
        }
    }
}

fn scan_go(rel_path: &str, content: &str, wanted: &HashSet<&str>, out: &mut Vec<SymbolExport>) {
    let re = other_regexes();
    let pkg = re
        .go_pkg
        .captures(content)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());
    for cap in re.go_decl.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: pkg.clone(),
            });
        }
    }
}

fn scan_java_kotlin(
    rel_path: &str,
    content: &str,
    wanted: &HashSet<&str>,
    out: &mut Vec<SymbolExport>,
) {
    let re = other_regexes();
    let pkg = re
        .jk_pkg
        .captures(content)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());
    for cap in re.jk_decl.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: pkg.clone(),
            });
        }
    }
}

fn scan_csharp(rel_path: &str, content: &str, wanted: &HashSet<&str>, out: &mut Vec<SymbolExport>) {
    let re = other_regexes();
    let ns = re
        .cs_ns
        .captures(content)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());
    for cap in re.cs_decl.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: ns.clone(),
            });
        }
    }
}

fn scan_c_cpp(rel_path: &str, content: &str, wanted: &HashSet<&str>, out: &mut Vec<SymbolExport>) {
    let re = other_regexes();
    for regex in [&re.c_decl, &re.c_typedef, &re.c_fn] {
        for cap in regex.captures_iter(content) {
            if let Some(sym) = cap.get(1).map(|m| m.as_str())
                && wanted.contains(sym)
            {
                out.push(SymbolExport {
                    symbol: sym.to_string(),
                    path: rel_path.to_string(),
                    package_specifier: None,
                    export_kind: "named".to_string(),
                    type_only: false,
                    container: None,
                });
            }
        }
    }
}

fn scan_php(rel_path: &str, content: &str, wanted: &HashSet<&str>, out: &mut Vec<SymbolExport>) {
    let re = other_regexes();
    let ns = re
        .php_ns
        .captures(content)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());
    for cap in re.php_decl.captures_iter(content) {
        if let Some(sym) = cap.get(1).map(|m| m.as_str())
            && wanted.contains(sym)
        {
            out.push(SymbolExport {
                symbol: sym.to_string(),
                path: rel_path.to_string(),
                package_specifier: None,
                export_kind: "named".to_string(),
                type_only: false,
                container: ns.clone(),
            });
        }
    }
}

fn scan_file_exports(
    family: LanguageFamily,
    rel_path: &str,
    content: &str,
    wanted: &HashSet<&str>,
    out: &mut Vec<SymbolExport>,
) {
    match family {
        LanguageFamily::JsTs => scan_js_ts(rel_path, content, wanted, out),
        LanguageFamily::Python => scan_python(rel_path, content, wanted, out),
        LanguageFamily::Rust => scan_rust(rel_path, content, wanted, out),
        LanguageFamily::Go => scan_go(rel_path, content, wanted, out),
        LanguageFamily::JavaKotlin => scan_java_kotlin(rel_path, content, wanted, out),
        LanguageFamily::CSharp => scan_csharp(rel_path, content, wanted, out),
        LanguageFamily::CCpp => scan_c_cpp(rel_path, content, wanted, out),
        LanguageFamily::Php => scan_php(rel_path, content, wanted, out),
    }
}

fn path_distance(from: &str, to: &str) -> usize {
    let from_parts: Vec<&str> = from.split('/').collect();
    let to_parts: Vec<&str> = to.split('/').collect();
    let from_dir = &from_parts[..from_parts.len().saturating_sub(1)];
    let to_dir = &to_parts[..to_parts.len().saturating_sub(1)];
    let common = from_dir
        .iter()
        .zip(to_dir.iter())
        .take_while(|(a, b)| a == b)
        .count();
    (from_dir.len() - common) + (to_dir.len() - common)
}

fn is_barrel(path: &str) -> bool {
    let file = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    file.starts_with("index.") || file == "__init__.py" || file == "mod.rs"
}

pub fn find_symbol_exports(
    project: &Path,
    current_path: &str,
    language: &str,
    symbols: &[String],
) -> Result<Vec<SymbolExport>, String> {
    let Some(family) = LanguageFamily::from_language(language) else {
        return Ok(Vec::new());
    };

    let mut clean_symbols: Vec<String> = Vec::new();
    let mut seen_symbols = HashSet::new();
    for raw in symbols {
        let trimmed = raw.trim();
        if !is_valid_symbol(trimmed) {
            continue;
        }
        if seen_symbols.insert(trimmed.to_string()) {
            clean_symbols.push(trimmed.to_string());
            if clean_symbols.len() >= MAX_SYMBOLS {
                break;
            }
        }
    }
    if clean_symbols.is_empty() {
        return Ok(Vec::new());
    }

    let current_norm = normalize_rel(current_path);
    let current_is_test = is_test_path(&current_norm);
    let all_files = collect_project_files(project);
    let candidates: Vec<String> = all_files
        .into_iter()
        .map(|p| normalize_rel(&p))
        .filter(|rel| {
            !rel.is_empty()
                && !same_rel_path(rel, &current_norm)
                && family.matches_path(rel)
                && (current_is_test || !is_test_path(rel))
        })
        .collect();

    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let alts = clean_symbols
        .iter()
        .map(|s| regex::escape(s))
        .collect::<Vec<_>>()
        .join("|");
    let prefilter = Regex::new(&format!(r"(?:^|[^A-Za-z0-9_$])(?:{alts})(?:$|[^A-Za-z0-9_$])"))
        .map_err(|error| error.to_string())?;
    let wanted_set: HashSet<&str> = clean_symbols.iter().map(String::as_str).collect();

    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8)
        .min(candidates.len());
    let chunk_size = candidates.len().div_ceil(worker_count);

    let per_chunk: Vec<Vec<SymbolExport>> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(worker_count);
        for chunk in candidates.chunks(chunk_size) {
            let prefilter = &prefilter;
            let wanted_set = &wanted_set;
            handles.push(scope.spawn(move || {
                let mut found = Vec::new();
                for rel in chunk {
                    let full = project.join(rel);
                    let Ok(meta) = fs::metadata(&full) else {
                        continue;
                    };
                    if meta.len() > MAX_FILE_BYTES {
                        continue;
                    }
                    let Ok(content) = fs::read_to_string(&full) else {
                        continue;
                    };
                    let stem_matches = family == LanguageFamily::JsTs
                        && js_ts_stem_symbol(rel).is_some_and(|stem| wanted_set.contains(stem))
                        && content.contains("export default");
                    if !stem_matches && !prefilter.is_match(&content) {
                        continue;
                    }
                    scan_file_exports(family, rel, &content, wanted_set, &mut found);
                }
                found
            }));
        }
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok())
            .collect()
    });

    type DedupeKey = (String, String, Option<String>, String, bool);
    let mut grouped: HashMap<String, HashMap<DedupeKey, CandidateMatch>> = HashMap::new();
    for list in per_chunk {
        for item in list {
            let key: DedupeKey = (
                item.symbol.clone(),
                item.path.clone(),
                item.package_specifier.clone(),
                item.export_kind.clone(),
                item.type_only,
            );
            let sym_map = grouped.entry(item.symbol.clone()).or_default();
            sym_map
                .entry(key)
                .and_modify(|existing| existing.freq += 1)
                .or_insert(CandidateMatch {
                    export: item,
                    freq: 1,
                });
        }
    }

    let mut result = Vec::new();
    for symbol in &clean_symbols {
        let Some(map) = grouped.remove(symbol) else {
            continue;
        };
        let mut list: Vec<CandidateMatch> = map.into_values().collect();
        list.sort_by(|a, b| {
            let a_ext = a.export.package_specifier.is_some();
            let b_ext = b.export.package_specifier.is_some();
            a_ext.cmp(&b_ext).then_with(|| {
                if a_ext {
                    b.freq
                        .cmp(&a.freq)
                        .then_with(|| a.export.package_specifier.cmp(&b.export.package_specifier))
                } else {
                    let a_dts = a.export.path.to_ascii_lowercase().ends_with(".d.ts");
                    let b_dts = b.export.path.to_ascii_lowercase().ends_with(".d.ts");
                    a_dts
                        .cmp(&b_dts)
                        .then_with(|| is_barrel(&a.export.path).cmp(&is_barrel(&b.export.path)))
                        .then_with(|| {
                            path_distance(&current_norm, &a.export.path)
                                .cmp(&path_distance(&current_norm, &b.export.path))
                        })
                        .then_with(|| a.export.path.len().cmp(&b.export.path.len()))
                        .then_with(|| a.export.path.cmp(&b.export.path))
                }
            })
        });
        result.extend(
            list.into_iter()
                .take(MAX_RESULTS_PER_SYMBOL)
                .map(|m| m.export),
        );
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::find_symbol_exports;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(1);

    fn temp_project(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-imports-{}-{}-{}",
            name,
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn finds_typescript_named_type_default_and_external_exports() {
        let dir = temp_project("ts");
        fs::create_dir_all(dir.join("src/types")).unwrap();
        fs::create_dir_all(dir.join("src/components")).unwrap();
        fs::write(
            dir.join("src/types/order.ts"),
            "export interface IOrderAuditTrailItem {\n  id: string;\n}\nexport type OrderStatus = 'open' | 'closed';\nexport function formatOrder() {}\n",
        )
        .unwrap();
        fs::write(
            dir.join("src/types/reexports.ts"),
            "const internal = 1;\nexport { internal as AliasedThing };\n",
        )
        .unwrap();
        fs::write(
            dir.join("src/components/AuditPanel.tsx"),
            "import { useState } from 'react';\nexport default function () { return useState(0); }\n",
        )
        .unwrap();
        fs::write(
            dir.join("src/components/Consumer.tsx"),
            "export interface IOrderAuditTrailItem { local: boolean }\n",
        )
        .unwrap();

        let symbols = vec![
            "IOrderAuditTrailItem".to_string(),
            "OrderStatus".to_string(),
            "formatOrder".to_string(),
            "AliasedThing".to_string(),
            "AuditPanel".to_string(),
            "useState".to_string(),
        ];
        let found = find_symbol_exports(&dir, "src/components/Consumer.tsx", "typescript", &symbols)
            .unwrap();

        assert!(found.iter().any(|e| {
            e.symbol == "IOrderAuditTrailItem"
                && e.path == "src/types/order.ts"
                && e.export_kind == "named"
                && e.type_only
        }));
        assert!(!found.iter().any(|e| e.path == "src/components/Consumer.tsx"));
        assert!(found.iter().any(|e| e.symbol == "OrderStatus" && e.type_only));
        assert!(found.iter().any(|e| e.symbol == "formatOrder" && !e.type_only));
        assert!(found.iter().any(|e| e.symbol == "AliasedThing" && !e.type_only));
        assert!(found.iter().any(|e| e.symbol == "AuditPanel" && e.export_kind == "default"));
        assert!(found.iter().any(|e| {
            e.symbol == "useState" && e.package_specifier.as_deref() == Some("react")
        }));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_python_rust_go_java_csharp_cpp_and_php_exports() {
        let dir = temp_project("multi");
        fs::create_dir_all(dir.join("pypkg")).unwrap();
        fs::write(
            dir.join("pypkg/models.py"),
            "from datetime import datetime\nclass OrderItem:\n    pass\ndef helper():\n    pass\n",
        )
        .unwrap();
        let py = find_symbol_exports(
            &dir,
            "pypkg/main.py",
            "python",
            &["OrderItem".into(), "helper".into(), "datetime".into()],
        )
        .unwrap();
        assert!(py.iter().any(|e| e.symbol == "OrderItem" && e.path == "pypkg/models.py"));
        assert!(py.iter().any(|e| e.symbol == "helper" && e.path == "pypkg/models.py"));
        assert!(py.iter().any(|e| e.symbol == "datetime" && e.package_specifier.as_deref() == Some("datetime")));

        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(
            dir.join("src/audit.rs"),
            "use std::collections::HashMap;\npub struct AuditEntry;\n",
        )
        .unwrap();
        let rs = find_symbol_exports(
            &dir,
            "src/lib.rs",
            "rust",
            &["AuditEntry".into(), "HashMap".into()],
        )
        .unwrap();
        assert!(rs.iter().any(|e| e.symbol == "AuditEntry" && e.path == "src/audit.rs"));
        assert!(rs.iter().any(|e| e.symbol == "HashMap" && e.package_specifier.as_deref() == Some("std::collections::HashMap")));

        fs::write(dir.join("src/store.go"), "package store\ntype OrderRecord struct {}\n").unwrap();
        let go = find_symbol_exports(&dir, "main.go", "go", &["OrderRecord".into()]).unwrap();
        assert!(go.iter().any(|e| e.symbol == "OrderRecord" && e.container.as_deref() == Some("store")));

        fs::write(
            dir.join("OrderService.java"),
            "package com.acme.orders;\npublic class OrderService {}\n",
        )
        .unwrap();
        let java = find_symbol_exports(&dir, "Main.java", "java", &["OrderService".into()]).unwrap();
        assert!(java.iter().any(|e| e.symbol == "OrderService" && e.container.as_deref() == Some("com.acme.orders")));

        fs::write(
            dir.join("OrderDto.cs"),
            "namespace Acme.Orders;\npublic sealed record OrderDto(string Id);\n",
        )
        .unwrap();
        let cs = find_symbol_exports(&dir, "Program.cs", "csharp", &["OrderDto".into()]).unwrap();
        assert!(cs.iter().any(|e| e.symbol == "OrderDto" && e.container.as_deref() == Some("Acme.Orders")));

        fs::write(dir.join("audit.hpp"), "struct AuditLog {\n  int id;\n};\n").unwrap();
        let cpp = find_symbol_exports(&dir, "main.cpp", "cpp", &["AuditLog".into()]).unwrap();
        assert!(cpp.iter().any(|e| e.symbol == "AuditLog" && e.path == "audit.hpp"));

        fs::write(
            dir.join("OrderController.php"),
            "<?php\nnamespace App\\Http;\nclass OrderController {}\n",
        )
        .unwrap();
        let php = find_symbol_exports(&dir, "index.php", "php", &["OrderController".into()]).unwrap();
        assert!(php.iter().any(|e| e.symbol == "OrderController" && e.container.as_deref() == Some("App\\Http")));

        let _ = fs::remove_dir_all(&dir);
    }
}
