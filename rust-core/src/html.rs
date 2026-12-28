/// Fast HTML tag stripper and common HTML entity decoder for Wiktionary definitions.
pub fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut last_was_space = false;

    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => {
                if ch.is_whitespace() {
                    if !last_was_space && !out.is_empty() {
                        out.push(' ');
                        last_was_space = true;
                    }
                } else {
                    out.push(ch);
                    last_was_space = false;
                }
            }
            _ => {}
        }
    }

    let decoded = decode_entities(&out);
    decoded.trim().to_string()
}

fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut chars = s.char_indices().peekable();

    while let Some((i, ch)) = chars.next() {
        if ch != '&' {
            out.push(ch);
            continue;
        }
        if let Some(semi_rel) = s[i..].find(';') {
            if semi_rel > 1 && semi_rel <= 12 {
                let entity = &s[i + 1..i + semi_rel];
                let replacement = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    "nbsp" => Some(' '),
                    "ndash" => Some('–'),
                    "mdash" => Some('—'),
                    "hellip" => Some('…'),
                    "lsquo" => Some('‘'),
                    "rsquo" => Some('’'),
                    "ldquo" => Some('“'),
                    "rdquo" => Some('”'),
                    e if e.starts_with("#x") || e.starts_with("#X") => {
                        u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32)
                    }
                    e if e.starts_with('#') => e[1..].parse::<u32>().ok().and_then(char::from_u32),
                    _ => None,
                };
                if let Some(r) = replacement {
                    out.push(r);
                    // Advance iterator past ';'
                    while let Some((idx, _)) = chars.peek() {
                        if *idx <= i + semi_rel {
                            chars.next();
                        } else {
                            break;
                        }
                    }
                    continue;
                }
            }
        }
        out.push(ch);
    }

    out
}

/// Extract clean Bahasa Indonesia definitions from id.wiktionary.org MediaWiki plaintext extract.
/// Isolates `== Bahasa Indonesia ==` section and strips headers & KBBI citation boilerplate.
pub fn extract_id_wiktionary_defs(extract: &str) -> Vec<String> {
    let mut defs = Vec::new();
    let has_id_header = extract.lines().any(|l| {
        let t = l.trim().to_lowercase();
        t.starts_with("==") && t.contains("bahasa indonesia")
    });

    let mut in_id_section = !has_id_header;
    for raw_line in extract.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("==") && line.ends_with("==") {
            // Level-2 language heading (e.g. `== Bahasa Indonesia ==` vs `== Bahasa Nias ==`)
            if !line.starts_with("===") {
                if line.to_lowercase().contains("bahasa indonesia") {
                    in_id_section = true;
                } else if in_id_section {
                    break;
                }
            }
            continue;
        }
        if !in_id_section {
            continue;
        }
        let lower = line.to_lowercase();
        if lower.contains("kamus besar bahasa indonesia")
            || lower.contains("badan pengembangan dan pembinaan bahasa")
            || lower.starts_with("lihat pula")
            || lower.starts_with("referensi")
            || lower.starts_with("pranala luar")
        {
            continue;
        }
        let cleaned = strip_html(line);
        if cleaned.len() >= 3 {
            defs.push(cleaned);
            if defs.len() >= 3 {
                break;
            }
        }
    }

    defs
}
