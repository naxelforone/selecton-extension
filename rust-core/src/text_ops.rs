use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseTranslationRequest {
    pub provider: String,
    pub raw_json: String,
    #[serde(default)]
    pub source_lang: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTranslation {
    pub translation: String,
    pub src_lang: String,
    pub provider: String,
}

fn find_ci(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || from + n.len() > h.len() {
        return None;
    }
    for i in from..=(h.len() - n.len()) {
        let mut matched = true;
        for j in 0..n.len() {
            if !h[i + j].eq_ignore_ascii_case(&n[j]) {
                matched = false;
                break;
            }
        }
        if matched {
            return Some(i);
        }
    }
    None
}

/// Linear-time cleanup for AI explanations:
/// strips `<think>...</think>`, outer markdown code fences, leading `#` headings,
/// `**bold**` markers, collapses 3+ newlines, and truncates safely at 900 chars.
pub fn clean_ai_response(raw: &str) -> String {
    let mut s = raw.trim().to_string();

    // Strip <think>...</think> blocks case-insensitively
    let mut stripped = String::with_capacity(s.len());
    let mut cursor = 0usize;
    while let Some(open) = find_ci(&s, "<think>", cursor) {
        stripped.push_str(&s[cursor..open]);
        if let Some(close) = find_ci(&s, "</think>", open + 7) {
            cursor = close + 8;
        } else {
            cursor = s.len();
            break;
        }
    }
    if cursor > 0 {
        stripped.push_str(&s[cursor..]);
        s = stripped;
    }

    let trimmed = s.trim();

    // Strip outer markdown code fence (```lang ... ```)
    let mut unfenced = trimmed;
    if unfenced.starts_with("```") {
        if let Some(nl) = unfenced.find('\n') {
            let lang_tag = unfenced[3..nl].trim();
            if lang_tag
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                unfenced = &unfenced[nl + 1..];
            }
        } else if unfenced.len() > 3 {
            unfenced = &unfenced[3..];
        }
    }
    if unfenced.ends_with("```") {
        unfenced = &unfenced[..unfenced.len() - 3];
    }

    // Strip leading `#` heading markers per line and `**` bold wrappers
    let mut line_cleaned = String::with_capacity(unfenced.len());
    for (idx, line) in unfenced.trim().split('\n').enumerate() {
        if idx > 0 {
            line_cleaned.push('\n');
        }
        let mut l = line;
        let hash_count = l.bytes().take_while(|&b| b == b'#').count();
        if (1..=4).contains(&hash_count) && l.as_bytes().get(hash_count) == Some(&b' ') {
            l = &l[hash_count + 1..];
        }
        line_cleaned.push_str(l);
    }

    let no_bold = strip_double_asterisks(&line_cleaned);

    // Collapse 3+ consecutive newlines to 2
    let mut out = String::with_capacity(no_bold.len());
    let mut nl_run = 0usize;
    for ch in no_bold.trim().chars() {
        if ch == '\n' {
            nl_run += 1;
            if nl_run <= 2 {
                out.push(ch);
            }
        } else {
            if ch != '\r' {
                nl_run = 0;
                out.push(ch);
            }
        }
    }

    let final_s = out.trim();
    if final_s.chars().count() > 900 {
        let mut cut = String::with_capacity(910);
        for ch in final_s.chars().take(897) {
            cut.push(ch);
        }
        let t = cut.trim_end();
        format!("{}…", t)
    } else {
        final_s.to_string()
    }
}

fn strip_double_asterisks(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("**") {
        let after_start = &rest[start + 2..];
        if let Some(end) = after_start.find("**") {
            let inner = &after_start[..end];
            if !inner.contains('\n') {
                out.push_str(&rest[..start]);
                out.push_str(inner);
                rest = &after_start[end + 2..];
                continue;
            }
        }
        out.push_str(&rest[..start + 2]);
        rest = after_start;
    }
    out.push_str(rest);
    out
}

fn norm_alnum_lower(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// Fast alphanumeric inflection check matching the JS `isCloseHeadwordMatch` semantics.
pub fn is_close_headword_match(query: &str, dict_word: &str) -> bool {
    let q = norm_alnum_lower(query);
    let w = norm_alnum_lower(dict_word);
    if q.is_empty() || w.is_empty() {
        return false;
    }
    if q == w {
        return true;
    }
    if is_simple_inflection(&q, &w) || is_simple_inflection(&w, &q) {
        return true;
    }
    false
}

fn is_simple_inflection(form: &str, base: &str) -> bool {
    if form.len() == base.len() + 1 && form.starts_with(base) && form.ends_with('s') {
        return true;
    }
    if form.len() == base.len() + 2 && form.starts_with(base) && form.ends_with("es") {
        return true;
    }
    if let Some(stem) = form.strip_suffix("ies") {
        if base.len() == stem.len() + 1 && base.starts_with(stem) && base.ends_with('y') {
            return true;
        }
    }
    if form.len() == base.len() + 2 && form.starts_with(base) && form.ends_with("ed") {
        return true;
    }
    if form.len() == base.len() + 1 && form.starts_with(base) && form.ends_with('d') {
        return true;
    }
    if form.len() == base.len() + 3 && form.starts_with(base) && form.ends_with("ing") {
        return true;
    }
    if let Some(stem) = form.strip_suffix("ing") {
        if base.len() == stem.len() + 1 && base.starts_with(stem) && base.ends_with('e') {
            return true;
        }
    }
    false
}

fn normalize_lang_base(lang: &str) -> String {
    let t = lang.trim().to_ascii_lowercase();
    t.split(|c| c == '-' || c == '_').next().unwrap_or("").to_string()
}

/// Parses raw HTTP JSON bodies from translation providers inside Rust/WASM.
pub fn parse_translation_response(req: &ParseTranslationRequest) -> Option<ParsedTranslation> {
    let v: Value = serde_json::from_str(&req.raw_json).ok()?;
    let prov = req.provider.trim().to_ascii_lowercase();
    let fallback_src = req.source_lang.as_deref().unwrap_or("");

    match prov.as_str() {
        "clients5" => {
            let arr = v.as_array()?;
            let first = arr.first()?;
            let (translation, src_lang) = if let Some(inner) = first.as_array() {
                let t = inner.first().and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                let s = inner.get(1).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                (t, s)
            } else if first.is_string() {
                let joined = arr
                    .iter()
                    .filter_map(|x| x.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                (joined.trim().to_string(), String::new())
            } else {
                return None;
            };
            if translation.is_empty() {
                return None;
            }
            Some(ParsedTranslation {
                translation,
                src_lang,
                provider: "Google Translate".to_string(),
            })
        }
        "gtx" => {
            let mut translation = String::new();
            if let Some(sentences) = v.get("sentences").and_then(|x| x.as_array()) {
                for s in sentences {
                    if let Some(t) = s.get("trans").and_then(|x| x.as_str()) {
                        translation.push_str(t);
                    }
                }
            }
            if translation.trim().is_empty() {
                if let Some(t) = v
                    .get("dict")
                    .and_then(|x| x.as_array())
                    .and_then(|a| a.first())
                    .and_then(|d| d.get("terms"))
                    .and_then(|x| x.as_array())
                    .and_then(|a| a.first())
                    .and_then(|x| x.as_str())
                {
                    translation = t.to_string();
                }
            }
            let translation = translation.trim().to_string();
            if translation.is_empty() {
                return None;
            }
            let src_lang = v.get("src").and_then(|x| x.as_str()).unwrap_or("").to_string();
            Some(ParsedTranslation {
                translation,
                src_lang,
                provider: "Google Translate".to_string(),
            })
        }
        "mymemory" => {
            if v.get("responseStatus").and_then(|x| x.as_i64()) == Some(429) {
                return None;
            }
            let translation = v
                .get("responseData")
                .and_then(|d| d.get("translatedText"))
                .and_then(|x| x.as_str())?
                .trim()
                .to_string();
            if translation.is_empty() {
                return None;
            }
            let src = if fallback_src.is_empty() || fallback_src.eq_ignore_ascii_case("auto") {
                "en".to_string()
            } else {
                normalize_lang_base(fallback_src)
            };
            Some(ParsedTranslation {
                translation,
                src_lang: src,
                provider: "MyMemory".to_string(),
            })
        }
        "deepl_free" => {
            let item = v.get("translations").and_then(|x| x.as_array())?.first()?;
            let translation = item.get("text").and_then(|x| x.as_str())?.trim().to_string();
            if translation.is_empty() {
                return None;
            }
            let src_lang = item
                .get("detected_source_language")
                .and_then(|x| x.as_str())
                .unwrap_or(fallback_src)
                .to_ascii_lowercase();
            Some(ParsedTranslation {
                translation,
                src_lang,
                provider: "DeepL Free".to_string(),
            })
        }
        "libretranslate" => {
            let translation = v.get("translatedText").and_then(|x| x.as_str())?.trim().to_string();
            if translation.is_empty() {
                return None;
            }
            let src_lang = v
                .get("detectedLanguage")
                .and_then(|d| d.get("language"))
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| {
                    if fallback_src.is_empty() || fallback_src.eq_ignore_ascii_case("auto") {
                        String::new()
                    } else {
                        normalize_lang_base(fallback_src)
                    }
                });
            Some(ParsedTranslation {
                translation,
                src_lang,
                provider: "LibreTranslate".to_string(),
            })
        }
        _ => None,
    }
}
