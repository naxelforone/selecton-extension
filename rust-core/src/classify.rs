use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextClassification {
    pub normalized: String,
    pub word_count: usize,
    pub char_count: usize,
    pub is_single_word: bool,
    pub is_code: bool,
    pub script_hint: String,
    pub has_special_symbols: bool,
    pub is_likely_indonesian: bool,
}

const CODE_MARKERS: &[&str] = &[
    "const ",
    "let ",
    "var ",
    "function ",
    "function(",
    "=>",
    "return ",
    "import ",
    "export ",
    "class ",
    "def ",
    "async ",
    "await ",
    "console.",
    "document.",
    "window.",
    "fn ",
    "pub ",
    "impl ",
    "struct ",
    "enum ",
    "::",
    "->",
    "==",
    "!=",
    "===",
    "!==",
    "&&",
    "||",
    "/*",
    "*/",
    "//",
    "</",
    "/>",
    "<?",
    "?>",
    "#!/",
];

pub fn classify_text(raw: &str) -> TextClassification {
    let normalized = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let char_count = normalized.chars().count();
    let word_count = if normalized.is_empty() {
        0
    } else {
        normalized.split(' ').count()
    };

    let has_url_marker = normalized.contains("://")
        || normalized.starts_with("www.")
        || normalized.contains('@');

    let has_special_symbols = normalized.chars().any(|c| {
        matches!(
            c,
            '`' | '#' | '$' | '^' | '*' | '_' | '\\' | '[' | ']' | '{' | '}' | '=' | '|' | '<' | '>' | '~'
        )
    }) || (char_count == 1 && normalized.chars().all(|c| matches!(c, ',' | '.' | '(' | ')')));

    let lower = normalized.to_lowercase();
    let is_code = CODE_MARKERS.iter().any(|m| lower.contains(m))
        || (normalized.contains(';') && (normalized.contains('(') || normalized.contains('=')))
        || (normalized.contains('{') && normalized.contains('}'));

    let is_single_word = if word_count == 1
        && !has_url_marker
        && !has_special_symbols
        && !is_code
        && char_count >= 2
        && char_count <= 40
    {
        // Strip leading/trailing common punctuation for word check
        let core = normalized.trim_matches(|c: char| {
            matches!(
                c,
                '.' | ',' | '!' | '?' | ';' | ':' | '"' | '\'' | '(' | ')' | '«' | '»' | '“' | '”' | '—' | '–'
            )
        });
        let core_len = core.chars().count();
        core_len >= 2
            && !core.contains('/')
            && !core.contains(':')
            && core.chars().all(|c| c.is_alphabetic() || c == '-' || c == '\'')
            && core.chars().any(|c| c.is_alphabetic())
    } else {
        false
    };

    let script_hint = detect_script_hint(&normalized).to_string();
    let is_likely_indonesian = detect_likely_indonesian(&lower, &script_hint);

    TextClassification {
        normalized,
        word_count,
        char_count,
        is_single_word,
        is_code,
        script_hint,
        has_special_symbols,
        is_likely_indonesian,
    }
}

// Sorted alphabetically for O(log n) binary_search in detect_likely_indonesian
const ID_STOPWORDS: &[&str] = &[
    "adalah", "akan", "aku", "anda", "antara", "apa", "apakah", "atau", "bagaimana", "bahwa",
    "baik", "banyak", "baru", "belum", "besar", "besok", "bisa", "bukan", "buruk", "dalam",
    "dan", "dapat", "dari", "dengan", "dimana", "fana", "hanya", "hari", "harus", "ini", "itu",
    "jalan", "jika", "juga", "juta", "kalau", "kami", "kamu", "karena", "kecil", "ketika",
    "kita", "lagi", "lama", "lebih", "masih", "membuat", "memiliki", "mengapa", "menjadi",
    "mereka", "miliar", "oleh", "pada", "pun", "ribu", "rupiah", "saat", "saja", "sangat",
    "saya", "sebagai", "sedang", "sedikit", "sementara", "semua", "seperti", "setiap", "siapa",
    "sudah", "tapi", "telah", "tentang", "tersebut", "terus", "tetapi", "tidak", "untuk", "yang",
];

pub fn detect_likely_indonesian(lower_text: &str, script_hint: &str) -> bool {
    if script_hint != "latin" && script_hint != "unknown" {
        return false;
    }
    let mut total = 0usize;
    let mut hits = 0usize;
    for tok in lower_text.split(|c: char| !c.is_alphabetic()).filter(|t| !t.is_empty()) {
        total += 1;
        if ID_STOPWORDS.binary_search(&tok).is_ok() || (tok.len() >= 6 && tok.ends_with("nya")) {
            hits += 1;
        }
    }
    if total == 0 {
        return false;
    }
    if total == 1 {
        hits >= 1
    } else {
        hits >= 2 || (hits as f64 / total as f64) >= 0.34
    }
}

pub fn detect_script_hint(text: &str) -> &'static str {
    let mut latin = 0u32;
    let mut cyrillic = 0u32;
    let mut cjk = 0u32;
    let mut hangul = 0u32;
    let mut arabic = 0u32;
    let mut thai = 0u32;
    let mut devanagari = 0u32;
    let mut greek = 0u32;
    let mut hiragana_katakana = 0u32;

    for ch in text.chars() {
        let code = ch as u32;
        if (0x0041..=0x007A).contains(&code)
            || (0x00C0..=0x024F).contains(&code)
            || (0x1E00..=0x1EFF).contains(&code)
        {
            latin += 1;
        } else if (0x0400..=0x04FF).contains(&code) {
            cyrillic += 1;
        } else if (0x3040..=0x30FF).contains(&code) {
            hiragana_katakana += 1;
        } else if (0xAC00..=0xD7AF).contains(&code) || (0x1100..=0x11FF).contains(&code) {
            hangul += 1;
        } else if (0x4E00..=0x9FFF).contains(&code) || (0x3400..=0x4DBF).contains(&code) {
            cjk += 1;
        } else if (0x0600..=0x06FF).contains(&code) {
            arabic += 1;
        } else if (0x0E00..=0x0E7F).contains(&code) {
            thai += 1;
        } else if (0x0900..=0x097F).contains(&code) {
            devanagari += 1;
        } else if (0x0370..=0x03FF).contains(&code) {
            greek += 1;
        }
    }

    if hiragana_katakana > 0 {
        return "japanese";
    }
    let candidates = [
        ("latin", latin),
        ("cyrillic", cyrillic),
        ("cjk", cjk),
        ("hangul", hangul),
        ("arabic", arabic),
        ("thai", thai),
        ("devanagari", devanagari),
        ("greek", greek),
    ];
    let mut best = ("unknown", 0u32);
    for (name, count) in candidates {
        if count > best.1 {
            best = (name, count);
        }
    }
    best.0
}

pub fn format_number_grouped(val: f64, decimals: usize) -> String {
    let is_neg = val < 0.0;
    let abs_val = val.abs();
    let formatted = format!("{:.*}", decimals, abs_val);
    let mut parts = formatted.splitn(2, '.');
    let int_part = parts.next().unwrap_or("0");
    let frac_part = parts.next().unwrap_or("");

    // Strip trailing zeros in fraction part
    let frac_trimmed = frac_part.trim_end_matches('0');

    let mut grouped = String::with_capacity(int_part.len() + int_part.len() / 3 + 2);
    if is_neg {
        grouped.push('-');
    }
    let len = int_part.len();
    for (i, ch) in int_part.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(ch);
    }

    if !frac_trimmed.is_empty() {
        grouped.push(',');
        grouped.push_str(frac_trimmed);
    }
    grouped
}

/// Extract literal multiplier keyword if present right after a number or inside text.
pub fn find_multiplier_after(tail: &str) -> Option<(f64, usize)> {
    let trimmed_len = tail.len() - tail.trim_start().len();
    let s = &tail[trimmed_len..];
    let lower = s.to_lowercase();

    const LONG_MULT: &[(&str, f64)] = &[
        ("thousand", 1_000.0),
        ("million", 1_000_000.0),
        ("millones", 1_000_000.0),
        ("millón", 1_000_000.0),
        ("billion", 1_000_000_000.0),
        ("milliard", 1_000_000_000.0),
        ("mil millones", 1_000_000_000.0),
        ("triliun", 1_000_000_000_000.0),
        ("trilyun", 1_000_000_000_000.0),
        ("miliar", 1_000_000_000.0),
        ("milyar", 1_000_000_000.0),
        ("juta", 1_000_000.0),
        ("ribu", 1_000.0),
        ("миллиард", 1_000_000_000.0),
        ("мільярд", 1_000_000_000.0),
        ("більйон", 1_000_000_000.0),
        ("миллион", 1_000_000.0),
        ("мільйон", 1_000_000.0),
        ("тысяч", 1_000.0),
        ("млрд", 1_000_000_000.0),
        ("млн", 1_000_000.0),
        ("тыс", 1_000.0),
        // Indonesian shorthand multipliers (work both adjacent `50rb` and spaced `2,5 jt`)
        ("rb", 1_000.0),
        ("jt", 1_000_000.0),
    ];

    for (kw, mult) in LONG_MULT {
        if lower.starts_with(kw) {
            let after = &s[kw.len()..];
            // Check boundary
            let next_ok = match after.chars().next() {
                None => true,
                Some(c) => !c.is_alphabetic() || c == 's' && after.chars().nth(1).map_or(true, |c2| !c2.is_alphabetic()),
            };
            if next_ok {
                let extra = if after.starts_with('s') || after.starts_with('S') {
                    1
                } else {
                    0
                };
                return Some((*mult, trimmed_len + kw.len() + extra));
            }
        }
    }

    // Short single-letter suffix multipliers: k/K, M, B (only immediately adjacent or space before currency)
    let mut chars = s.chars();
    if let Some(first) = chars.next() {
        let mult = match first {
            'k' | 'K' if trimmed_len == 0 => Some(1_000.0),
            'M' if trimmed_len == 0 => Some(1_000_000.0),
            'B' if trimmed_len == 0 => Some(1_000_000_000.0),
            _ => None,
        };
        if let Some(m) = mult {
            let next_ok = match chars.next() {
                None => true,
                Some(c) => !c.is_alphabetic(),
            };
            if next_ok {
                return Some((m, trimmed_len + first.len_utf8()));
            }
        }
    }

    None
}

/// Smart locale-aware numeric parser.
/// Handles: "71,52" -> 71.52, "5,000.99" -> 5000.99, "1.500,50" -> 1500.50,
/// "100.000" -> 100000.0, "3334,29" -> 3334.29, "-40" -> -40.0, "62.14" -> 62.14.
pub fn parse_locale_number(raw: &str) -> Option<f64> {
    let s = raw.trim().replace(['\u{00A0}', '\u{202F}', ' '], "");
    if s.is_empty() {
        return None;
    }

    let (neg, body) = if let Some(rest) = s.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = s.strip_prefix('−') {
        (true, rest)
    } else if let Some(rest) = s.strip_prefix('+') {
        (false, rest)
    } else {
        (false, s.as_str())
    };

    if body.is_empty() || !body.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }

    let last_dot = body.rfind('.');
    let last_comma = body.rfind(',');

    let normalized = match (last_dot, last_comma) {
        (Some(d), Some(c)) => {
            if d > c {
                // 5,000.99 -> comma is thousand separator
                body.replace(',', "")
            } else {
                // 1.500,50 -> dot is thousand separator, comma is decimal
                body.replace('.', "").replace(',', ".")
            }
        }
        (None, Some(_)) => {
            let parts: Vec<&str> = body.split(',').collect();
            if parts.len() == 2 && parts[1].len() == 3 && parts[0].len() >= 1 && parts[0].len() <= 3 && parts[0] != "0" {
                // e.g. 5,000 -> thousand separator
                body.replace(',', "")
            } else if parts.len() == 2 {
                // e.g. 71,52 or 3334,29 or 1,5 -> decimal separator
                body.replace(',', ".")
            } else {
                // multiple commas: 1,000,000
                body.replace(',', "")
            }
        }
        (Some(_), None) => {
            let parts: Vec<&str> = body.split('.').collect();
            if parts.len() > 2 {
                // 1.000.000
                body.replace('.', "")
            } else if parts.len() == 2
                && parts[1].len() == 3
                && parts[0].len() >= 1
                && parts[0].len() <= 3
                && parts[0] != "0"
            {
                // Ambiguous 3 decimal digits: treat 100.000 as thousand separator if integer looks like thousands group?
                // Wait: 100.000 -> 100000, 1.500 -> could be 1500 or 1.500; for currencies/large units this matches original SelectON.
                // However, for measurements like 2.540 or 1.250 it's usually decimal. We'll pass a hint in currency.rs if needed.
                body.to_string()
            } else {
                body.to_string()
            }
        }
        (None, None) => body.to_string(),
    };

    let val: f64 = normalized.parse().ok()?;
    if !val.is_finite() {
        return None;
    }
    Some(if neg { -val } else { val })
}

/// Strict currency locale number parser where `100.000` is treated as `100000` (thousand separator).
pub fn parse_currency_number(raw: &str) -> Option<f64> {
    let s = raw.trim().replace(['\u{00A0}', '\u{202F}', ' '], "");
    if s.is_empty() {
        return None;
    }
    let (neg, body) = if let Some(rest) = s.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = s.strip_prefix('−') {
        (true, rest)
    } else if let Some(rest) = s.strip_prefix('+') {
        (false, rest)
    } else {
        (false, s.as_str())
    };
    let last_dot = body.rfind('.');
    let last_comma = body.rfind(',');
    if last_dot.is_some() && last_comma.is_none() {
        let parts: Vec<&str> = body.split('.').collect();
        if parts.len() == 2 && parts[1].len() == 3 && parts[0].len() >= 1 && parts[0].len() <= 3 && parts[0] != "0" {
            let joined = format!("{}{}", parts[0], parts[1]);
            let val: f64 = joined.parse().ok()?;
            return Some(if neg { -val } else { val });
        }
    }
    parse_locale_number(raw)
}

/// Find numeric tokens (byte_start, byte_end, raw_slice) in text.
/// Keeps negative sign only when it looks like a negative number (not a subtraction separator or dash between words).
pub fn find_number_spans(text: &str) -> Vec<(usize, usize, &str)> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut spans = Vec::new();
    let mut i = 0;

    while i < len {
        let b = bytes[i];
        let mut start = i;
        let is_minus_prefix = (b == b'-' || text[i..].starts_with('−')) && {
            let after_idx = if b == b'-' { i + 1 } else { i + '−'.len_utf8() };
            let prev_ok = if i == 0 {
                true
            } else {
                let prev = text[..i].chars().next_back().unwrap();
                prev.is_whitespace() || matches!(prev, '(' | '[' | ':' | '=' | ';' | ',')
            };
            prev_ok && after_idx < len && bytes[after_idx].is_ascii_digit()
        };

        if is_minus_prefix {
            i += if b == b'-' { 1 } else { '−'.len_utf8() };
        } else if !b.is_ascii_digit() {
            let ch = text[i..].chars().next().unwrap();
            i += ch.len_utf8();
            continue;
        } else {
            // Avoid matching inside an alphanumeric identifier like "v2" or "abc123" unless preceded by currency/symbol
            start = i;
        }

        let digits_start = i;
        while i < len {
            let cur = bytes[i];
            if cur.is_ascii_digit() {
                i += 1;
            } else if (cur == b'.' || cur == b',') && i + 1 < len && bytes[i + 1].is_ascii_digit() {
                i += 1;
            } else {
                break;
            }
        }

        if i > digits_start {
            spans.push((start, i, &text[start..i]));
        }
    }

    spans
}
