//! Local cache primitives. No filesystem walk or agent access at module startup.
mod indexer;
pub(crate) mod activity;
pub(crate) mod panel;
mod model;
mod parser;
pub(crate) mod query;
mod resolver;
mod service;
mod storage;
pub(crate) use service::{Service, Status};

#[cfg(test)]
mod tests;
