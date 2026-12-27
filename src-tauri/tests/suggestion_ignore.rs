#[path = "../src/suggestion_ignore.rs"]
mod suggestion_ignore;
#[allow(dead_code)]
#[path = "../src/ignore_files.rs"]
mod ignore_files;

use std::fs;
use suggestion_ignore::RULES;

#[test]
fn project_rules_are_read_from_disk_for_each_check() {
    let root = std::env::current_exe().unwrap().with_extension(format!("fixture-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let rules = root.join(RULES);
    fs::create_dir_all(rules.parent().unwrap()).unwrap();
    assert_eq!(RULES, ".ce-ade/ignore/.suggestionignore");
    let ignored = |project: &std::path::Path, path: &str| suggestion_ignore::ignored(project, path, "");
    assert!(suggestion_ignore::ignored(&root, "src/.env.local", ".env*\nprivate/").unwrap());
    assert!(suggestion_ignore::ignored(&root, "private/config.yml", ".env*\nprivate/").unwrap());
    assert!(suggestion_ignore::ignored(&root, "main.ts", "*.md\n{broken").unwrap_err().contains("Always ignore pattern on line 2"));
    assert!(!ignored(&root, "src/test.ts").unwrap());
    fs::write(&rules, "\u{feff}# ignored\r\n*.ts\r\n!src/test.ts\r\n/cache/\r\n**/gen/*.js\r\n").unwrap();
    assert!(ignored(&root, "src/app.ts").unwrap());
    assert!(!ignored(&root, "src/test.ts").unwrap());
    assert!(ignored(&root, "cache/deep/a.js").unwrap());
    assert!(suggestion_ignore::ignored(&root, "src/test.ts", "**/test.ts").unwrap());
    assert!(suggestion_ignore::ignored(&root, "src/app.ts", "!*.ts").unwrap());
    assert!(!ignored(&root, "src/cache/a.js").unwrap());
    assert!(ignored(&root, "src/gen/file.js").unwrap());
    assert!(!ignored(&root.join("other"), "src/app.ts").unwrap());
    assert!(ignored(&root, "../outside.ts").is_err());
    fs::write(&rules, "src/**\n!src/ok.js").unwrap();
    assert!(ignored(&root, "src/test.ts").unwrap());
    assert!(!ignored(&root, "src/ok.js").unwrap());
    assert!(!suggestion_ignore::project_disabled(&root).unwrap());
    fs::write(&rules, "\u{feff}*\r\n!src/ok.js").unwrap();
    assert!(suggestion_ignore::project_disabled(&root).unwrap());
    assert!(ignored(&root, "src/ok.js").unwrap());
    assert!(!ignored(&root.join("other"), "src/ok.js").unwrap());
    fs::write(&rules, [0xff]).unwrap();
    assert!(ignored(&root, "src/test.ts").is_err());
    fs::remove_file(&rules).unwrap();
    assert!(!ignored(&root, "src/test.ts").unwrap());
    for old in [".ce-ade/.suggestion_ignore", ".ce-ade/ignore/suggest.ignore", ".ce-ade/ignore/suggestion.ignore"] {
        fs::write(root.join(old), "\u{feff}*.ts\r\n*.js").unwrap();
        fs::write(&rules, "\u{feff}!src/test.ts\n*.md").unwrap();
        assert!(ignored(&root, "file.js").unwrap());
        assert!(ignored(&root, "file.md").unwrap());
        assert!(!ignored(&root, "src/test.ts").unwrap());
        fs::write(root.join(old), "*").unwrap();
        assert!(suggestion_ignore::project_disabled(&root).unwrap());
        fs::remove_file(root.join(old)).unwrap();
    }
    fs::remove_dir_all(&root).unwrap();
}
