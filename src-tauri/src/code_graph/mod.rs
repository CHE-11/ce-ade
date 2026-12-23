//! Local cache primitives. No filesystem walk or agent access at module startup.
mod indexer;
mod model;
mod parser;
mod resolver;
mod service;
mod storage;
pub(crate) use service::Service;

#[cfg(test)]
mod tests;
