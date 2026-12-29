use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DictQueryKeys {
    pub norm: String,
    pub compact: String,
    pub stems: Vec<String>,
}

pub fn norm_key(raw: &str) -> String {
    let collapsed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    collapsed
        .trim_matches(|c: char| {
            matches!(
                c,
                '.' | ',' | '!' | '?' | ';' | ':' | '"' | '\'' | '(' | ')' | '«' | '»' | '“' | '”' | '—' | '–'
            )
        })
        .trim()
        .to_string()
}

pub fn compact_key(norm: &str) -> String {
    norm.chars()
        .filter(|c| *c != '-' && *c != '_' && !c.is_whitespace())
        .collect()
}

fn push_unique(out: &mut Vec<String>, base: &str, cand: String) {
    if !cand.is_empty() && cand != base && !out.iter().any(|x| x == &cand) {
        out.push(cand);
    }
}

pub fn candidate_stems(norm: &str) -> Vec<String> {
    let mut out = Vec::new();
    if norm.len() <= 3 || norm.contains(' ') {
        return out;
    }

    // English morphological stems
    if let Some(s) = norm.strip_suffix("ies") {
        if s.len() >= 2 {
            push_unique(&mut out, norm, format!("{}y", s));
        }
    }
    if let Some(s) = norm.strip_suffix("ing") {
        if s.len() >= 3 {
            push_unique(&mut out, norm, s.to_string());
            push_unique(&mut out, norm, format!("{}e", s));
            let chars: Vec<char> = s.chars().collect();
            if chars.len() >= 2 && chars[chars.len() - 1] == chars[chars.len() - 2] {
                push_unique(&mut out, norm, chars[..chars.len() - 1].iter().collect());
            }
        }
    }
    if let Some(s) = norm.strip_suffix("ied") {
        if s.len() >= 2 {
            push_unique(&mut out, norm, format!("{}y", s));
        }
    }
    if let Some(s) = norm.strip_suffix("ed") {
        if s.len() >= 3 {
            push_unique(&mut out, norm, s.to_string());
            push_unique(&mut out, norm, format!("{}e", s));
            let chars: Vec<char> = s.chars().collect();
            if chars.len() >= 2 && chars[chars.len() - 1] == chars[chars.len() - 2] {
                push_unique(&mut out, norm, chars[..chars.len() - 1].iter().collect());
            }
        }
    }
    if let Some(s) = norm.strip_suffix("es") {
        if s.len() >= 3 {
            push_unique(&mut out, norm, s.to_string());
        }
    }
    if let Some(s) = norm.strip_suffix('s') {
        if !norm.ends_with("ss") && s.len() >= 2 {
            push_unique(&mut out, norm, s.to_string());
        }
    }

    // Indonesian morphological suffixes (-nya, -lah, -kah, -kan, -an)
    for suf in ["nya", "lah", "kah", "kan", "an"] {
        if let Some(s) = norm.strip_suffix(suf) {
            if s.len() >= 4 {
                push_unique(&mut out, norm, s.to_string());
                for pre in ["meng", "mem", "men", "ber", "ter", "me", "di"] {
                    if let Some(root) = s.strip_prefix(pre) {
                        if root.len() >= 4 {
                            push_unique(&mut out, norm, root.to_string());
                        }
                    }
                }
            }
        }
    }

    // Indonesian prefixes (meng-, mem-, men-, ber-, ter-, me-, di-)
    for pre in ["meng", "mem", "men", "ber", "ter", "me", "di"] {
        if let Some(root) = norm.strip_prefix(pre) {
            if root.len() >= 4 {
                push_unique(&mut out, norm, root.to_string());
            }
        }
    }

    out
}

pub fn dict_query_keys(text: &str) -> DictQueryKeys {
    let norm = norm_key(text);
    let compact = compact_key(&norm);
    let stems = candidate_stems(&norm);
    DictQueryKeys {
        norm,
        compact,
        stems,
    }
}
