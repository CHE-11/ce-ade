use super::{id, now};
use serde_json::{Value, json};

pub(super) struct Offer {
    token: String,
    code: String,
    expires: u64,
    attempts: u8,
}
pub(super) struct Pending {
    pub id: String,
    pub name: String,
    pub ticket: String,
    pub expires: u64,
    pub approved: bool,
}
impl Offer {
    pub fn new() -> Self {
        let code = uuid::Uuid::new_v4().as_u128() % 1_000_000;
        Self {
            token: id(),
            code: format!("{code:06}"),
            expires: now() + 300_000,
            attempts: 5,
        }
    }
    pub fn view(&self, origin: &str) -> Option<Value> {
        (self.expires>now() && self.attempts>0).then(||json!({
            "link":format!("{origin}/#pair={}",self.token),"code":self.code,"expires":self.expires
        }))
    }
    pub fn redeem(&mut self, value: &str, name: &str) -> Option<Pending> {
        if self.expires <= now() || self.attempts == 0 || name.trim().is_empty() || name.len() > 80
        {
            return None;
        }
        self.attempts -= 1;
        if value != self.token && value != self.code {
            return None;
        }
        self.attempts = 0;
        Some(Pending {
            id: id(),
            name: name.trim().into(),
            ticket: id(),
            expires: self.expires,
            approved: false,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invitations_are_bounded_and_single_use() {
        let mut offer = Offer::new();
        let code = offer.code.clone();
        assert!(!offer.redeem(&code, "Phone").unwrap().approved);
        assert!(offer.redeem(&code, "Phone").is_none());
        let mut offer = Offer::new();
        for _ in 0..5 {
            assert!(offer.redeem("bad", "Phone").is_none());
        }
        assert!(offer.view("https://example.org").is_none());
        let mut offer = Offer::new();
        offer.expires = now();
        assert!(offer.redeem(&offer.token.clone(), "Phone").is_none());
    }
}
