use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictMeaning {
    pub part_of_speech: String,
    pub definitions: Vec<String>,
    #[serde(default)]
    pub synonyms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryPayload {
    pub word: String,
    #[serde(default)]
    pub phonetic: Option<String>,
    #[serde(default)]
    pub audio_url: Option<String>,
    #[serde(default)]
    pub meanings: Vec<DictMeaning>,
    #[serde(default)]
    pub synonyms: Vec<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub id_gloss: Option<String>,
    #[serde(default)]
    pub example: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheEntry {
    pub translation: Option<String>,
    #[serde(default)]
    pub explanation: Option<String>,
    #[serde(default)]
    pub src_lang: Option<String>,
    #[serde(default)]
    pub dictionary: Option<DictionaryPayload>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredItem {
    key: String,
    entry: CacheEntry,
    #[serde(default)]
    last_access: u64,
}

pub struct LruCache {
    map: HashMap<String, (CacheEntry, u64)>,
    access_counter: u64,
    max_entries: usize,
    ttl_ms: u64,
}

const DEFAULT_MAX_ENTRIES: usize = 2000;
const DEFAULT_TTL_MS: u64 = 30 * 24 * 60 * 60 * 1000; // 30 days

impl LruCache {
    pub fn new() -> Self {
        Self {
            map: HashMap::new(),
            access_counter: 0,
            max_entries: DEFAULT_MAX_ENTRIES,
            ttl_ms: DEFAULT_TTL_MS,
        }
    }

    pub fn make_key(kind: &str, text: &str, target_lang: &str) -> String {
        let mut norm_text = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        // Trim surrounding punctuation on single words so "ephemeral." and "ephemeral" share one cache entry
        if !norm_text.contains(' ') {
            let trimmed = norm_text.trim_matches(|c: char| {
                matches!(c, '.' | ',' | '!' | '?' | ';' | ':' | '"' | '\'' | '(' | ')' | '«' | '»' | '“' | '”')
            });
            if !trimmed.is_empty() {
                norm_text = trimmed.to_string();
            }
        }
        let norm_lang = target_lang.trim().to_lowercase();
        format!("{}|{}|{}", kind.trim().to_lowercase(), norm_lang, norm_text)
    }

    fn push_unique(out: &mut Vec<String>, cand: String) {
        if !out.iter().any(|x| x == &cand) {
            out.push(cand);
        }
    }

    fn simple_stems(word: &str) -> Vec<String> {
        let mut out = Vec::new();
        let w = word.trim().to_lowercase();
        if w.len() <= 3 || w.contains(' ') {
            return out;
        }
        // English inflections
        if let Some(s) = w.strip_suffix("ies") {
            if s.len() >= 2 {
                Self::push_unique(&mut out, format!("{}y", s));
            }
        }
        if let Some(s) = w.strip_suffix("ing") {
            if s.len() >= 3 {
                Self::push_unique(&mut out, s.to_string());
                Self::push_unique(&mut out, format!("{}e", s));
                let chars: Vec<char> = s.chars().collect();
                if chars.len() >= 2 && chars[chars.len() - 1] == chars[chars.len() - 2] {
                    Self::push_unique(&mut out, chars[..chars.len() - 1].iter().collect());
                }
            }
        }
        if let Some(s) = w.strip_suffix("ed") {
            if s.len() >= 3 {
                Self::push_unique(&mut out, s.to_string());
                Self::push_unique(&mut out, format!("{}e", s));
                if let Some(i) = s.strip_suffix('i') {
                    Self::push_unique(&mut out, format!("{}y", i));
                }
                let chars: Vec<char> = s.chars().collect();
                if chars.len() >= 2 && chars[chars.len() - 1] == chars[chars.len() - 2] {
                    Self::push_unique(&mut out, chars[..chars.len() - 1].iter().collect());
                }
            }
        }
        if let Some(s) = w.strip_suffix("es") {
            if s.len() >= 3 {
                Self::push_unique(&mut out, s.to_string());
            }
        }
        if let Some(s) = w.strip_suffix('s') {
            if !w.ends_with("ss") && s.len() >= 3 {
                Self::push_unique(&mut out, s.to_string());
            }
        }

        // Indonesian morphological suffixes (-nya, -lah, -kah, -kan, -an)
        for suf in ["nya", "lah", "kah", "kan", "an"] {
            if let Some(s) = w.strip_suffix(suf) {
                if s.len() >= 4 {
                    Self::push_unique(&mut out, s.to_string());
                    for pre in ["meng", "mem", "men", "ber", "ter", "me", "di"] {
                        if let Some(root) = s.strip_prefix(pre) {
                            if root.len() >= 4 {
                                Self::push_unique(&mut out, root.to_string());
                            }
                        }
                    }
                }
            }
        }
        // Indonesian prefixes
        for pre in ["meng", "mem", "men", "ber", "ter", "me", "di"] {
            if let Some(root) = w.strip_prefix(pre) {
                if root.len() >= 4 {
                    Self::push_unique(&mut out, root.to_string());
                }
            }
        }
        out
    }

    pub fn get(
        &mut self,
        kind: &str,
        text: &str,
        target_lang: &str,
        now_ms: u64,
        allow_fuzzy: bool,
    ) -> Option<(CacheEntry, bool)> {
        let key = Self::make_key(kind, text, target_lang);
        if let Some((entry, access)) = self.map.get_mut(&key) {
            if now_ms > 0 && entry.timestamp_ms > 0 && now_ms.saturating_sub(entry.timestamp_ms) > self.ttl_ms {
                self.map.remove(&key);
            } else {
                self.access_counter += 1;
                *access = self.access_counter;
                return Some((entry.clone(), false));
            }
        }

        if allow_fuzzy {
            for stem in Self::simple_stems(text) {
                let stem_key = Self::make_key(kind, &stem, target_lang);
                if let Some((entry, access)) = self.map.get_mut(&stem_key) {
                    if now_ms == 0 || entry.timestamp_ms == 0 || now_ms.saturating_sub(entry.timestamp_ms) <= self.ttl_ms {
                        self.access_counter += 1;
                        *access = self.access_counter;
                        return Some((entry.clone(), true));
                    }
                }
            }
        }

        None
    }

    pub fn put(
        &mut self,
        kind: &str,
        text: &str,
        target_lang: &str,
        entry: CacheEntry,
        max_entries: Option<usize>,
    ) {
        if let Some(max) = max_entries {
            if max >= 50 {
                self.max_entries = max;
            }
        }
        let key = Self::make_key(kind, text, target_lang);
        self.access_counter += 1;
        let acc = self.access_counter;
        self.map.insert(key, (entry, acc));
        self.evict_if_needed();
    }

    fn evict_if_needed(&mut self) {
        while self.map.len() > self.max_entries {
            let lru_key = self
                .map
                .iter()
                .min_by_key(|(_, (_, acc))| *acc)
                .map(|(k, _)| k.clone());
            if let Some(k) = lru_key {
                self.map.remove(&k);
            } else {
                break;
            }
        }
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.access_counter = 0;
    }

    pub fn export_json(&self) -> String {
        let mut items: Vec<StoredItem> = self
            .map
            .iter()
            .map(|(k, (e, acc))| StoredItem {
                key: k.clone(),
                entry: e.clone(),
                last_access: *acc,
            })
            .collect();
        items.sort_by_key(|item| item.last_access);
        serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn import_json(&mut self, json: &str) -> usize {
        let Ok(items) = serde_json::from_str::<Vec<StoredItem>>(json) else {
            return 0;
        };
        let mut count = 0usize;
        for item in items {
            self.access_counter += 1;
            let acc = self.access_counter;
            self.map.insert(item.key, (item.entry, acc));
            count += 1;
        }
        self.evict_if_needed();
        count
    }
}

const MISS_CACHE_MAX_ENTRIES: usize = 500;
const MISS_CACHE_TTL_MS: u64 = 10 * 60 * 1000;

pub struct MissCache {
    map: HashMap<String, u64>,
}

impl MissCache {
    pub fn new() -> Self {
        Self {
            map: HashMap::new(),
        }
    }

    fn make_key(provider_key: &str, norm_term: &str) -> String {
        format!("{}|{}", provider_key.trim().to_lowercase(), norm_term.trim().to_lowercase())
    }

    pub fn has_miss(&mut self, provider_key: &str, norm_term: &str, now_ms: u64) -> bool {
        let key = Self::make_key(provider_key, norm_term);
        if let Some(&ts) = self.map.get(&key) {
            if now_ms > 0 && now_ms.saturating_sub(ts) > MISS_CACHE_TTL_MS {
                self.map.remove(&key);
                return false;
            }
            return true;
        }
        false
    }

    pub fn put_miss(&mut self, provider_key: &str, norm_term: &str, now_ms: u64) {
        if provider_key.trim().eq_ignore_ascii_case("tech_sqlite") {
            return;
        }
        if self.map.len() >= MISS_CACHE_MAX_ENTRIES {
            if let Some(oldest_key) = self
                .map
                .iter()
                .min_by_key(|(_, ts)| **ts)
                .map(|(k, _)| k.clone())
            {
                self.map.remove(&oldest_key);
            }
        }
        let key = Self::make_key(provider_key, norm_term);
        self.map.insert(key, now_ms);
    }

    pub fn clear(&mut self) {
        self.map.clear();
    }
}
