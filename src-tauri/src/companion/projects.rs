use super::*;
#[derive(Default)]
pub(super) struct Registry(HashMap<String, PathBuf>);
impl Registry {
    pub fn new(paths: &Value) -> Result<Self, String> {
        let mut set = HashMap::new();
        for path in paths.as_array().ok_or("Select projects")? {
            let name = path.as_str().ok_or("Invalid project")?;
            let folder = PathBuf::from(name);
            if !folder.is_absolute() || !folder.is_dir() {
                return Err("Select an available local project".into());
            }
            set.insert(
                name.to_owned(),
                folder.canonicalize().map_err(|e| e.to_string())?,
            );
        }
        if set.is_empty() {
            return Err("Select a project first".into());
        }
        Ok(Self(set))
    }
    pub fn valid(&self) -> bool {
        self.0.iter().all(|(name, target)| {
            target.is_dir() && std::fs::canonicalize(name).as_ref().ok() == Some(target)
        })
    }
    pub fn contains(&self, value: &Value) -> bool {
        value.as_str().is_some_and(|name| self.0.contains_key(name))
    }
}
#[test]
fn requires_explicit_existing_project() {
    let project = std::env::current_dir().unwrap();
    assert!(Registry::new(&json!([])).is_err());
    assert!(Registry::new(&json!([".."])).is_err());
    let registry = Registry::new(&json!([project])).unwrap();
    assert!(registry.valid());
    assert!(registry.contains(&json!(project)));
    assert!(!registry.contains(&json!(project.join("src"))));
}
