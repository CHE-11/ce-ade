pub(super) struct File<'a> {
    pub path: &'a str,
    pub hash: [u8; 32],
    pub modified_ms: i64,
    pub size: i64,
    pub parser: &'a str,
    pub symbols: &'a [Symbol<'a>],
    pub edges: &'a [Edge<'a>],
}

pub(super) struct Symbol<'a> {
    // Stable module-qualified declaration key, unique within this file.
    pub key: &'a str,
    pub name: &'a str,
    pub kind: &'a str,
    pub start_byte: i64,
    pub end_byte: i64,
    pub signature: &'a str,
    pub docs: &'a str,
}

pub(super) struct Edge<'a> {
    pub site: Option<(i64, i64)>,
    pub source: &'a str,
    pub relation: &'a str,
    pub spelling: &'a str,
    pub target: Option<(&'a str, &'a str)>,
    pub confidence: &'a str,
}
