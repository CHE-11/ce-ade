use futures::future::{AbortHandle, Abortable};
use std::sync::{Arc, Mutex};

pub(super) fn include_guidance(config: &super::Config, project: &str, id: &str, skill: &str, first: bool) -> bool {
    // Legacy global startup preferences never imply project consent.
    let approved = match config.guidance.get(project).map(String::as_str) {
        Some("first") => first,
        Some("every") => true,
        _ => false,
    };
    !project.trim().is_empty() && approved && matches!((id,skill),
        ("obra/superpowers","using-superpowers") | ("dietrichgebert/ponytail","ponytail"))
}

#[test]
fn guidance_requires_opt_in_and_known_identity() {
    let mut config = super::Config::default();
    let allowed = |cfg: &super::Config, first| include_guidance(cfg,"p","obra/superpowers","using-superpowers",first);
    assert!(!allowed(&config,true));
    config.startup = true;
    assert!(!allowed(&config,true));
    config.guidance.insert("p".into(),"every".into());
    assert!(!include_guidance(&config,"q","obra/superpowers","using-superpowers",true));
    assert!(allowed(&config,false));
    config.guidance.insert("p".into(),"first".into());
    assert!(allowed(&config,true));
    assert!(!allowed(&config,false));
    assert!(!include_guidance(&config,"p","other/repo","using-superpowers",true));
    assert!(include_guidance(&config,"p","dietrichgebert/ponytail","ponytail",true));
    config.guidance.insert("p".into(),"unknown".into());
    assert!(!allowed(&config,true));
}

// A turn can have multiple independent requests. Drop only the matching request.
static ACTIVE: Mutex<Vec<(String, Arc<AbortHandle>)>> = Mutex::new(Vec::new());

pub fn cancel(turn: &str) {
    let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    for (id, handle) in active.iter() {
        if id == turn {
            handle.abort();
        }
    }
}

struct Request(Arc<AbortHandle>);

impl Drop for Request {
    fn drop(&mut self) {
        ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
            .retain(|(_, h)| !Arc::ptr_eq(h, &self.0));
    }
}

pub async fn during<T: Default>(
    turn: Option<String>,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let Some(id) = turn else { return work.await };
    let (handle, reg) = AbortHandle::new_pair();
    let handle = Arc::new(handle);
    let _guard = Request(handle.clone());
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).push((id, handle));
    Abortable::new(work, reg).await.unwrap_or_else(|_| Ok(T::default()))
}

#[test]
fn cancellation_is_turn_scoped() {
    futures::executor::block_on(async {
        let first = during(Some("a".into()), futures::future::pending::<Result<String,String>>());
        let second = during(Some("b".into()), async {
            cancel("a");
            Ok("finished".to_owned())
        });
        let (a,b) = futures::join!(first,second);
        assert_eq!(a.unwrap(), "");
        assert_eq!(b.unwrap(), "finished");
        assert!(ACTIVE.lock().unwrap().is_empty());
    });
}
