use super::storage::Result;
use regex::Regex;
use std::sync::LazyLock;

pub(super) const VERSION: &str = "structure-v6";
pub(super) struct Parsed {
    pub symbols: Vec<Declaration>,
    pub edges: Vec<Reference>,
}
pub(super) struct Declaration {
    pub key: String,
    pub kind: &'static str,
    pub name: String,
    pub start: usize,
    pub end: usize,
    pub signature: String,
    pub docs: String,
}
pub(super) struct Reference {
    pub source: String,
    pub spelling: String,
    pub relation: &'static str,
    pub start: usize,
    pub end: usize,
}

// Keep byte offsets in the original UTF-8 buffer. Strings are tokens only for module
// specifiers. Incomplete scopes stop at EOF and never prevent a file node.
pub(super) fn parse(path: &str, text: &str) -> Result<Parsed> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r####"(?s)//[^\n]*|/\*.*?(?:\*/|\z)|r###".*?"###|r##".*?"##|r#".*?"#|r"[^"]*"|"(?:\\.|[^"\\])*(?:"|\z)|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*(?:`|\z)|[\p{L}_$][\w$]*|::|=>|\S"####).unwrap()
    });
    let rust = path.ends_with(".rs");
    let mut result = Parsed {
        symbols: vec![Declaration {
            key: "@file".into(),
            name: path.rsplit('/').next().unwrap_or(path).into(),
            kind: "file",
            start: 0,
            end: text.len(),
            signature: String::new(),
            docs: String::new(),
        }],
        edges: Vec::new(),
    };
    let tokens: Vec<_> = TOKEN
        .find_iter(text)
        .filter(|m| !m.as_str().starts_with("//") && !m.as_str().starts_with("/*"))
        .take(250_000)
        .collect();
    let n = tokens.len();
    let at = |i: usize| tokens.get(i).map_or("", |m| m.as_str());
    let ident = |s: &str| s.starts_with(|c: char| c.is_alphabetic() || c == '_' || c == '$');
    let mut ends = vec![n; n];
    let mut stack = Vec::new();
    for i in 0..n {
        match at(i) {
            "{" | "(" | "[" => stack.push(i),
            "}" | ")" | "]" => {
                if let Some(j) = stack.pop() {
                    ends[j] = i
                }
            }
            _ => (),
        }
    }
    let mut owners = Vec::<(usize, usize)>::new();
    let mut names = std::collections::HashSet::new();
    let mut ids = std::collections::HashMap::<String, usize>::new();
    let mut skip = 0;
    let mut bindings = std::collections::HashMap::<String, String>::new();
    for i in 0..n {
        if i < skip {
            continue;
        }
        if result.symbols.len() >= 4096 {
            break;
        }
        while owners.last().is_some_and(|&(end, _)| i >= end) {
            owners.pop();
        }
        let owner = owners.last().map_or(0, |x| x.1);
        let parent = &result.symbols[owner];
        let src = parent.key.clone();
        let word = at(i);
        let prev = at(i.wrapping_sub(1));
        let next = at(i + 1);
        let mut edge = |relation, spelling: String, j: usize| {
            let cap = match relation {
                "REFERENCES" => 8192,
                "CALLS" => 16384,
                _ => 24576,
            };
            if result.edges.len() < cap && spelling.len() <= 1024 {
                result.edges.push(Reference {
                    source: src.clone(),
                    relation,
                    spelling,
                    start: tokens[j].start(),
                    end: tokens[j].end(),
                });
            }
        };
        if !rust && (word == "import" || word == "export" && matches!(next, "{" | "*")) {
            let range = i + 1..n.min(i + 512);
            let end = range
                .clone()
                .find(|&j| matches!(at(j), ";" | "from") || at(j).starts_with(['"', '\'']));
            if let Some(mut j) = end {
                if at(j) == "from" {
                    j += 1
                }
                if at(j).starts_with(['"', '\'']) && at(j).len() > 1 {
                    let module = at(j).trim_matches(['"', '\'']);
                    edge("IMPORTS", module.into(), j);
                    if word == "export" {
                        edge("REEXPORTS", module.into(), j);
                    }
                    for k in i + 1..j {
                        if !ident(at(k))
                            || matches!(at(k), "as" | "type" | "from")
                            || at(k - 1) == "as"
                        {
                            continue;
                        }
                        let alias = if at(k + 1) == "as" { at(k + 2) } else { at(k) };
                        if word == "import" {
                            bindings.insert(alias.into(), at(k).into());
                        } else {
                            edge("EXPORTS", at(k).into(), k);
                            if alias != at(k) {
                                edge("ALIAS", format!("{}={}", at(k), alias), k);
                            }
                        }
                    }
                    skip = j + 1;
                    continue;
                }
            }
        }
        if rust && word == "use" {
            let end = (i + 1..n.min(i + 256))
                .find(|&j| matches!(at(j), ";" | "{" | "as"))
                .unwrap_or(n.min(i + 256));
            let spec = (i + 1..end).map(at).collect::<String>();
            if !spec.is_empty() {
                edge("IMPORTS", spec, i + 1);
            }
            if at(end) == "as" {
                bindings.insert(at(end + 1).into(), at(end - 1).into());
            }
            skip = end;
            continue;
        }
        if rust && word == "mod" && at(i + 2) == ";" {
            edge("IMPORTS", next.into(), i + 1);
        }
        let method = !rust
            && matches!(parent.kind, "class" | "interface")
            && ident(word)
            && next == "("
            && !matches!(prev, "." | "=" | "return");
        let kind = match word {
            "fn" if rust => "function",
            "function" if !rust => "function",
            "class" if !rust => "class",
            "interface" if !rust => "interface",
            "type" if ident(next) => "type",
            "const" | "static" if rust || word == "const" => "constant",
            "struct" if rust => "struct",
            "enum" => "enum",
            "trait" if rust => "trait",
            "impl" if rust => "impl",
            "mod" if rust => "module",
            _ if method => "method",
            _ => "",
        };
        if !kind.is_empty() {
            let mut j = if method { i } else { i + 1 };
            if at(j) == "*" {
                j += 1
            }
            if kind == "impl" && at(j + 1) == "for" && ident(at(j + 2)) {
                edge("IMPLEMENTS", at(j).into(), j);
                j += 2;
            }
            if !ident(at(j)) || at(j).len() > 256 || src.len() > 768 {
                continue;
            }
            let name = at(j);
            let mut b = j + 1;
            while b < n && b < j + 256 && !matches!(at(b), "{" | ";" | "}") {
                if at(b) == "(" && ends[b] < n {
                    b = ends[b];
                }
                if b > j + 1 && matches!(at(b), "export" | "const" | "function" | "fn") {
                    break;
                }
                b += 1;
            }
            let body = at(b) == "{" && (kind != "constant" || at(b - 1) == "=>");
            let end = if body {
                tokens.get(ends[b]).map_or(text.len(), |m| m.end())
            } else {
                tokens[b - 1].end()
            };
            let start = tokens[i].start();
            let sig_end = tokens.get(b).map_or(text.len(), |m| m.start());
            let signature = text[start..sig_end].trim().chars().take(240).collect();
            let docs = text[..start]
                .lines()
                .rev()
                .skip(usize::from(!text[..start].ends_with('\n')))
                .take(8)
                .map(str::trim)
                .take_while(|s| s.starts_with("///") || s.starts_with("/**") || s.starts_with('*'))
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n")
                .chars()
                .take(512)
                .collect();
            let base = format!("{src}/{kind}:{name}");
            let seq = ids.entry(base.clone()).or_default();
            *seq += 1;
            let key = format!("{base}#{seq}");
            names.insert(j);
            edge("DECLARES", name.into(), j);
            if matches!(prev, "pub" | "export") || i >= 2 && at(i - 2) == "export" {
                edge("EXPORTS", name.into(), j);
            }
            if body {
                owners.push((ends[b], result.symbols.len()));
            }
            result.symbols.push(Declaration {
                key,
                kind,
                name: name.into(),
                start,
                end,
                signature,
                docs,
            });
            continue;
        }
        if !ident(word)
            || names.contains(&i)
            || matches!(
                word,
                "let"
                    | "var"
                    | "return"
                    | "pub"
                    | "export"
                    | "default"
                    | "if"
                    | "else"
                    | "while"
                    | "for"
                    | "match"
                    | "switch"
                    | "self"
                    | "this"
                    | "true"
                    | "false"
                    | "null"
                    | "in"
                    | "as"
                    | "await"
                    | "async"
                    | "mut"
                    | "new"
                    | "crate"
                    | "super"
                    | "use"
                    | "from"
                    | "extends"
                    | "implements"
                    | "where"
                    | "Ok"
                    | "Some"
                    | "None"
            )
        {
            continue;
        }
        let relation = if prev == "implements" {
            "IMPLEMENTS"
        } else if next == "(" {
            "CALLS"
        } else {
            "REFERENCES"
        };
        edge(
            relation,
            if prev == "." {
                word.into()
            } else {
                bindings.get(word).cloned().unwrap_or_else(|| word.into())
            },
            i,
        );
    }
    Ok(result)
}
