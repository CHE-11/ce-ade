//! Ranking for `@` mention search.
//!
//! Queries are matched case-insensitively. CamelCase, dots, hyphens, underscores,
//! and slashes are treated as the same word breaks, so `bookmarksPage` finds
//! `Bookmarks.page.tsx`.

use nucleo_matcher::pattern::{Atom, AtomKind, CaseMatching, Normalization};
use nucleo_matcher::{Matcher, Utf32Str};

/// Prepared mention query. Built once per search and scored against every path.
pub struct PreparedQuery {
    raw_lower: String,
    compact: Vec<char>,
    tokens: Vec<String>,
    extension: bool,
    atom: Atom,
}

impl PreparedQuery {
    pub fn new(query: &str) -> Self {
        let trimmed = query.trim().trim_matches(|c| c == '/' || c == '\\');
        let raw_lower = trimmed.to_lowercase();
        let compact = compact_chars(trimmed);
        let tokens = split_tokens(trimmed);
        let extension = trimmed.starts_with('.') && compact.len() >= 1;
        let atom = Atom::new(
            trimmed,
            CaseMatching::Ignore,
            Normalization::Smart,
            AtomKind::Fuzzy,
            false,
        );
        Self {
            raw_lower,
            compact,
            tokens,
            extension,
            atom,
        }
    }

    pub fn score(&self, path: &str, matcher: &mut Matcher, buffer: &mut Vec<char>) -> Option<u32> {
        if self.raw_lower.is_empty() {
            return Some(0);
        }
        let name = file_name(path);
        let name_lower = name.to_lowercase();
        let stem = file_stem(name);
        let stem_lower = stem.to_lowercase();
        let path_lower = path.to_lowercase();
        let name_compact = compact_chars(name);
        let stem_compact = compact_chars(stem);
        let path_compact = compact_chars(path);
        let name_tokens = split_tokens(name);
        let path_tokens = split_tokens(path);

        if self.extension {
            let ext = name
                .rsplit_once('.')
                .map(|(_, ext)| ext.to_lowercase())
                .unwrap_or_default();
            let wanted = self.raw_lower.trim_start_matches('.');
            if ext == wanted {
                return Some(rank(860_000, name, matcher, buffer, path, self));
            }
            if ext.starts_with(wanted) {
                return Some(rank(820_000, name, matcher, buffer, path, self));
            }
        }

        if self.compact.is_empty() {
            if name_lower.contains(&self.raw_lower) || path_lower.contains(&self.raw_lower) {
                return Some(rank(500_000, name, matcher, buffer, path, self));
            }
            return None;
        }

        let subsequence = is_subsequence(&path_compact, &self.compact);
        let typo = !subsequence && self.compact.len() >= 4;
        if !subsequence && !typo {
            return None;
        }

        let mut best = 0u32;

        if name_lower == self.raw_lower {
            best = best.max(1_000_000);
        }
        if stem_lower == self.raw_lower {
            best = best.max(960_000);
        }
        if compact_eq(&name_compact, &self.compact) || compact_eq(&stem_compact, &self.compact) {
            best = best.max(920_000);
        }
        if name_lower.starts_with(&self.raw_lower) {
            best = best.max(880_000);
        }
        if stem_lower.starts_with(&self.raw_lower) {
            best = best.max(850_000);
        }
        if starts_with_compact(&stem_compact, &self.compact) {
            best = best.max(820_000);
        }
        if starts_with_compact(&name_compact, &self.compact) {
            best = best.max(800_000);
        }
        if let Some(score) = token_alignment(&self.tokens, &name_tokens) {
            best = best.max(760_000 + score);
        }
        if name_lower.contains(&self.raw_lower) {
            best = best.max(720_000);
        }
        if contains_compact(&stem_compact, &self.compact) {
            best = best.max(700_000);
        }
        if contains_compact(&name_compact, &self.compact) {
            best = best.max(680_000);
        }
        if let Some(score) = token_alignment(&self.tokens, &path_tokens) {
            best = best.max(640_000 + score);
        }
        if path_lower.contains(&self.raw_lower) {
            best = best.max(600_000);
        }
        if contains_compact(&path_compact, &self.compact) {
            best = best.max(560_000);
        }
        if starts_with_compact(&path_compact, &self.compact) {
            best = best.max(580_000);
        }
        if let Some(score) = acronym_score(&self.compact, &name_tokens) {
            best = best.max(520_000 + score);
        }
        if let Some(score) = acronym_score(&self.compact, &path_tokens) {
            best = best.max(480_000 + score);
        }
        if let Some(score) = initials_score(&self.compact, path) {
            best = best.max(500_000 + score);
        }
        if subsequence {
            if let Some(score) = compact_fuzzy(&name_compact, &self.compact) {
                best = best.max(360_000 + score);
            }
            if let Some(score) = compact_fuzzy(&path_compact, &self.compact) {
                best = best.max(300_000 + score);
            }
            if let Some(fuzzy) = self.atom.score(Utf32Str::new(path, buffer), matcher) {
                best = best.max(280_000 + u32::from(fuzzy));
            }
            if let Some(fuzzy) = self.atom.score(Utf32Str::new(name, buffer), matcher) {
                best = best.max(320_000 + u32::from(fuzzy));
            }
        }
        if best == 0 && typo {
            if let Some(score) = typo_score(&self.compact, &stem_compact, &name_tokens) {
                best = 180_000 + score;
            }
        }

        if best == 0 {
            return None;
        }
        Some(rank(best, name, matcher, buffer, path, self))
    }
}

/// Character indices in `path` that the query matched, for highlighting.
pub fn match_indices(path: &str, query: &str) -> Vec<u32> {
    let prepared = PreparedQuery::new(query);
    if prepared.compact.is_empty() {
        return Vec::new();
    }
    let name = file_name(path);
    let name_offset = path.chars().count().saturating_sub(name.chars().count()) as u32;
    let (name_compact, name_map) = compact_with_map(name);
    if let Some(start) = find_compact(&name_compact, &prepared.compact) {
        return name_map[start..start + prepared.compact.len()]
            .iter()
            .map(|index| index + name_offset)
            .collect();
    }
    if let Some(indices) = subsequence_indices(&name_compact, &name_map, &prepared.compact) {
        return indices.into_iter().map(|index| index + name_offset).collect();
    }
    let (path_compact, path_map) = compact_with_map(path);
    if let Some(start) = find_compact(&path_compact, &prepared.compact) {
        return path_map[start..start + prepared.compact.len()].to_vec();
    }
    subsequence_indices(&path_compact, &path_map, &prepared.compact).unwrap_or_default()
}

fn rank(
    base: u32,
    name: &str,
    matcher: &mut Matcher,
    buffer: &mut Vec<char>,
    path: &str,
    query: &PreparedQuery,
) -> u32 {
    let length_penalty = name.chars().count().min(80) as u32;
    let name_fuzzy = query
        .atom
        .score(Utf32Str::new(name, buffer), matcher)
        .map(u32::from)
        .unwrap_or(0);
    let path_fuzzy = query
        .atom
        .score(Utf32Str::new(path, buffer), matcher)
        .map(u32::from)
        .unwrap_or(0);
    base.saturating_sub(length_penalty)
        .saturating_add(name_fuzzy / 4)
        .saturating_add(path_fuzzy / 8)
}

fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn file_stem(name: &str) -> &str {
    match name.rfind('.') {
        Some(0) | None => name,
        Some(dot) => &name[..dot],
    }
}

fn compact_chars(value: &str) -> Vec<char> {
    let mut out = Vec::new();
    for ch in value.chars() {
        if ch.is_alphanumeric() {
            out.extend(ch.to_lowercase());
        }
    }
    out
}

fn compact_with_map(value: &str) -> (Vec<char>, Vec<u32>) {
    let mut chars = Vec::new();
    let mut map = Vec::new();
    for (index, ch) in value.chars().enumerate() {
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                chars.push(lower);
                map.push(index as u32);
            }
        }
    }
    (chars, map)
}

fn split_tokens(value: &str) -> Vec<String> {
    let chars: Vec<char> = value.chars().collect();
    let mut tokens = Vec::new();
    let mut current = String::new();
    for (index, &ch) in chars.iter().enumerate() {
        if !ch.is_alphanumeric() {
            push_token(&mut tokens, &mut current);
            continue;
        }
        if !current.is_empty() {
            let prev = chars[index - 1];
            let next = chars.get(index + 1).copied();
            let camel = prev.is_lowercase() && ch.is_uppercase();
            let acronym_end = prev.is_uppercase()
                && ch.is_uppercase()
                && next.is_some_and(|item| item.is_lowercase());
            let digit_edge = prev.is_ascii_digit() != ch.is_ascii_digit();
            if camel || acronym_end || digit_edge {
                push_token(&mut tokens, &mut current);
            }
        }
        current.extend(ch.to_lowercase());
    }
    push_token(&mut tokens, &mut current);
    tokens
}

fn push_token(tokens: &mut Vec<String>, current: &mut String) {
    if !current.is_empty() {
        tokens.push(std::mem::take(current));
    }
}

fn compact_eq(left: &[char], right: &[char]) -> bool {
    left == right
}

fn starts_with_compact(hay: &[char], needle: &[char]) -> bool {
    hay.len() >= needle.len() && hay[..needle.len()] == *needle
}

fn contains_compact(hay: &[char], needle: &[char]) -> bool {
    find_compact(hay, needle).is_some()
}

fn find_compact(hay: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|window| window == needle)
}

fn is_subsequence(hay: &[char], needle: &[char]) -> bool {
    let mut index = 0;
    for ch in hay {
        if index < needle.len() && *ch == needle[index] {
            index += 1;
        }
    }
    index == needle.len()
}

fn subsequence_indices(hay: &[char], map: &[u32], needle: &[char]) -> Option<Vec<u32>> {
    let mut indices = Vec::new();
    let mut cursor = 0;
    for (index, ch) in hay.iter().enumerate() {
        if cursor < needle.len() && *ch == needle[cursor] {
            indices.push(map[index]);
            cursor += 1;
        }
    }
    (cursor == needle.len()).then_some(indices)
}

fn token_alignment(query: &[String], candidate: &[String]) -> Option<u32> {
    if query.is_empty() || candidate.is_empty() {
        return None;
    }
    if query.len() == 1 && query[0].len() < 2 {
        return None;
    }
    let mut cursor = 0usize;
    let mut score = 0u32;
    let mut skipped = 0u32;
    for token in query {
        let mut found = None;
        for (offset, candidate_token) in candidate[cursor..].iter().enumerate() {
            if candidate_token == token {
                found = Some((offset, 48));
                break;
            }
            if candidate_token.starts_with(token) {
                found = Some((offset, 32));
                break;
            }
            if token.len() >= 3 && candidate_token.contains(token) {
                found = Some((offset, 16));
                break;
            }
        }
        let (offset, points) = found?;
        skipped += offset as u32;
        score += points;
        cursor += offset + 1;
    }
    Some(score.saturating_sub(skipped * 4).saturating_add(if skipped == 0 { 24 } else { 0 }))
}

fn acronym_score(query: &[char], tokens: &[String]) -> Option<u32> {
    if query.len() < 2 || tokens.len() < 2 {
        return None;
    }
    let letters: Vec<char> = tokens.iter().filter_map(|token| token.chars().next()).collect();
    if letters.len() < 2 {
        return None;
    }
    if starts_with_compact(&letters, query) {
        return Some(40);
    }
    if contains_compact(&letters, query) {
        return Some(20);
    }
    if is_subsequence(&letters, query) && query.len() >= 2 {
        return Some(8);
    }
    None
}

fn initials_score(query: &[char], path: &str) -> Option<u32> {
    if query.len() < 2 {
        return None;
    }
    let mut letters = Vec::new();
    for segment in path.split(['/', '\\']) {
        for token in split_tokens(segment) {
            if let Some(ch) = token.chars().next() {
                letters.push(ch);
            }
        }
    }
    if starts_with_compact(&letters, query) || contains_compact(&letters, query) {
        Some(12)
    } else {
        None
    }
}

fn compact_fuzzy(hay: &[char], needle: &[char]) -> Option<u32> {
    if needle.is_empty() {
        return Some(0);
    }
    let mut cursor = 0usize;
    let mut score = 0u32;
    let mut streak = 0u32;
    let mut first = None;
    for (index, ch) in hay.iter().enumerate() {
        if cursor < needle.len() && *ch == needle[cursor] {
            if first.is_none() {
                first = Some(index);
            }
            streak += 1;
            score += 12 + streak * 3;
            if index == 0 {
                score += 24;
            }
            cursor += 1;
        } else {
            streak = 0;
        }
    }
    if cursor != needle.len() {
        return None;
    }
    let start_penalty = first.unwrap_or(0).min(40) as u32;
    Some(score.saturating_sub(start_penalty).min(20_000))
}

fn typo_score(query: &[char], stem: &[char], tokens: &[String]) -> Option<u32> {
    let max_distance = if query.len() >= 8 { 2 } else { 1 };
    let mut best = None;
    if let Some(distance) = bounded_distance(query, stem, max_distance) {
        best = Some(80u32.saturating_sub(distance as u32 * 20));
    }
    if stem.len() > query.len() {
        let window = query.len().min(stem.len());
        if let Some(distance) = bounded_distance(query, &stem[..window], max_distance) {
            let score = 70u32.saturating_sub(distance as u32 * 20);
            best = Some(best.unwrap_or(0).max(score));
        }
    }
    for token in tokens {
        let chars: Vec<char> = token.chars().collect();
        if let Some(distance) = bounded_distance(query, &chars, max_distance) {
            let score = 60u32.saturating_sub(distance as u32 * 20);
            best = Some(best.unwrap_or(0).max(score));
        }
    }
    best
}

fn bounded_distance(left: &[char], right: &[char], max: usize) -> Option<usize> {
    if left.is_empty() || right.is_empty() {
        return None;
    }
    if left.len().abs_diff(right.len()) > max {
        return None;
    }
    let rows = left.len();
    let cols = right.len();
    let mut prev_prev = vec![0usize; cols + 1];
    let mut prev: Vec<usize> = (0..=cols).collect();
    let mut current = vec![0usize; cols + 1];
    for i in 1..=rows {
        current[0] = i;
        let mut row_min = current[0];
        for j in 1..=cols {
            let cost = usize::from(left[i - 1] != right[j - 1]);
            let mut value = (prev[j] + 1).min(current[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && left[i - 1] == right[j - 2] && left[i - 2] == right[j - 1] {
                value = value.min(prev_prev[j - 2] + 1);
            }
            current[j] = value;
            row_min = row_min.min(value);
        }
        if row_min > max {
            return None;
        }
        prev_prev.clone_from(&prev);
        prev.clone_from(&current);
    }
    let distance = prev[cols];
    (distance > 0 && distance <= max).then_some(distance)
}

#[cfg(test)]
mod tests {
    use super::{match_indices, split_tokens, PreparedQuery};
    use nucleo_matcher::{Config, Matcher};

    fn score(path: &str, query: &str) -> Option<u32> {
        let prepared = PreparedQuery::new(query);
        let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
        let mut buffer = Vec::new();
        prepared.score(path, &mut matcher, &mut buffer)
    }

    #[test]
    fn camel_case_query_matches_dotted_page_file() {
        let dotted = score("src/pages/Bookmarks.page.tsx", "bookmarksPage").expect("dotted page");
        let other = score("src/pages/History.page.tsx", "bookmarksPage");
        assert!(other.is_none() || dotted > other.unwrap());
        assert!(score("src/pages/Bookmarks.page.tsx", "bookmarkspage").is_some());
        assert!(score("src/pages/Bookmarks.page.tsx", "bookmarks.page").is_some());
        assert!(score("src/pages/Bookmarks.page.tsx", "BookmarksPage").is_some());
        assert!(score("src/pages/bookmark-page.ts", "bookmarksPage").is_some());
        assert!(score("src/pages/bookmarks_page.ts", "bookmarksPage").is_some());
    }

    #[test]
    fn camel_case_tokens_split_on_case_and_separators() {
        assert_eq!(split_tokens("bookmarksPage"), vec!["bookmarks", "page"]);
        assert_eq!(
            split_tokens("Bookmarks.page.tsx"),
            vec!["bookmarks", "page", "tsx"]
        );
        assert_eq!(split_tokens("XMLParser"), vec!["xml", "parser"]);
    }

    #[test]
    fn exact_filename_outranks_partial_matches() {
        let exact = score("src/search.ts", "search.ts").unwrap();
        let partial = score("src/search/index.ts", "search.ts").unwrap();
        assert!(exact > partial, "{exact} vs {partial}");
        let named = score("src/components/SearchBox.tsx", "SearchBox").unwrap();
        let nested = score("src/components/SearchBoxPanel.tsx", "SearchBox").unwrap();
        assert!(named > nested, "{named} vs {nested}");
    }

    #[test]
    fn acronym_and_prefix_tokens_match() {
        assert!(score("src/components/AgentComposer.tsx", "agentComp").is_some());
        assert!(score("src/components/AgentComposer.tsx", "ac").is_some());
        assert!(score("src/pages/Bookmarks.page.tsx", "bp").is_some());
        assert!(score("src/pages/Bookmarks.page.tsx", "bookPage").is_some());
    }

    #[test]
    fn typos_still_find_the_file() {
        assert!(score("src/pages/Bookmarks.page.tsx", "bookmraks").is_some());
        assert!(score("src/components/AgentComposer.tsx", "AgentCompser").is_some());
    }

    #[test]
    fn extension_queries_match_the_suffix() {
        assert!(score("src/pages/Bookmarks.page.tsx", ".tsx").is_some());
        assert!(score("src/main.rs", ".tsx").is_none());
    }

    #[test]
    fn indices_land_on_the_matched_filename() {
        let indices = match_indices("src/pages/Bookmarks.page.tsx", "bookmarksPage");
        assert!(!indices.is_empty(), "{indices:?}");
        let path: Vec<char> = "src/pages/Bookmarks.page.tsx".chars().collect();
        let marked: String = indices.iter().map(|index| path[*index as usize]).collect();
        assert_eq!(marked.to_lowercase(), "bookmarkspage");
    }
}
