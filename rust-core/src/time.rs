use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeConversion {
    pub converted: String,
    pub search_query: String,
}

fn tz_offset_minutes(tz: &str) -> Option<i32> {
    match tz {
        "UTC" | "GMT" | "WET" => Some(0),
        "BST" | "CET" | "WAT" | "MET" => Some(60),
        "CEST" | "EET" | "CAT" => Some(120),
        "EEST" | "MSK" | "EAT" => Some(180),
        "IST" => Some(330),
        "WIB" | "ICT" => Some(420),
        "WITA" | "SGT" | "CST_ASIA" | "HKT" | "AWST" => Some(480),
        "WIT" | "JST" | "KST" => Some(540),
        "ACST" => Some(570),
        "AEST" => Some(600),
        "AKST" => Some(-540),
        "HAST" => Some(-600),
        "PST" => Some(-480),
        "PDT" => Some(-420),
        "MST" => Some(-420),
        "MDT" => Some(-360),
        "CST" => Some(-360),
        "EST" => Some(-300),
        "EDT" => Some(-240),
        "AST" => Some(-240),
        "NST" => Some(-210),
        _ => None,
    }
}

fn parse_clock(token: &str) -> Option<(u32, u32)> {
    let parts: Vec<&str> = token.split(':').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }
    let h: u32 = parts[0].trim().parse().ok()?;
    let m: u32 = parts[1]
        .trim()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse()
        .ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some((h, m))
}

fn format_24(h: u32, m: u32) -> String {
    format!("{:02}:{:02}", h % 24, m % 60)
}

fn format_12(h: u32, m: u32) -> String {
    let h24 = h % 24;
    let suffix = if h24 >= 12 { "PM" } else { "AM" };
    let h12 = match h24 % 12 {
        0 => 12,
        x => x,
    };
    format!("{}:{:02} {}", h12, m % 60, suffix)
}

/// Converts 12h <-> 24h and timezone abbreviations to user's local timezone.
/// `local_tz_offset_minutes` matches `-(new Date().getTimezoneOffset())`, e.g. WIB (UTC+7) = +420, EST (UTC-5) = -300.
pub fn detect_and_convert_time(
    text: &str,
    preferred_system: &str,
    local_tz_offset_minutes: i32,
) -> Option<TimeConversion> {
    let trimmed = text.trim();
    if !trimmed.contains(':') || !trimmed.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }

    let tokens: Vec<&str> = trimmed
        .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .filter(|t| !t.is_empty())
        .collect();

    let mut time_token_idx = None;
    let mut base_hm = None;
    let mut attached_ampm: Option<&'static str> = None;

    for (idx, tok) in tokens.iter().enumerate() {
        let lower = tok.to_lowercase();
        let (clean, ampm) = if let Some(s) = lower.strip_suffix("am") {
            (s, Some("AM"))
        } else if let Some(s) = lower.strip_suffix("pm") {
            (s, Some("PM"))
        } else {
            (lower.as_str(), None)
        };
        if let Some(hm) = parse_clock(clean) {
            time_token_idx = Some(idx);
            base_hm = Some(hm);
            attached_ampm = ampm;
            break;
        }
    }

    let (idx, (mut h, m)) = (time_token_idx?, base_hm?);
    let mut ampm = attached_ampm;
    if ampm.is_none() {
        if let Some(next) = tokens.get(idx + 1) {
            let nl = next.to_ascii_uppercase();
            if nl == "AM" || nl == "A.M." {
                ampm = Some("AM");
            } else if nl == "PM" || nl == "P.M." {
                ampm = Some("PM");
            }
        }
    }

    let mut had_ampm = false;
    if let Some(modif) = ampm {
        had_ampm = true;
        if modif == "AM" {
            if h == 12 {
                h = 0;
            }
        } else if h < 12 {
            h += 12;
        }
    }

    // Check for timezone keyword
    let mut found_tz: Option<(&str, i32)> = None;
    for tok in &tokens {
        let up = tok.to_ascii_uppercase();
        if let Some(off) = tz_offset_minutes(&up) {
            found_tz = Some((tok, off));
            break;
        }
    }

    let is_metric = !preferred_system.eq_ignore_ascii_case("imperial");

    if let Some((tz_name, src_offset)) = found_tz {
        let src_total = (h as i32) * 60 + (m as i32);
        let local_total = (src_total - src_offset + local_tz_offset_minutes).rem_euclid(1440);
        let lh = (local_total / 60) as u32;
        let lm = (local_total % 60) as u32;
        let converted = if is_metric {
            format_24(lh, lm)
        } else {
            format_12(lh, lm)
        };
        return Some(TimeConversion {
            converted,
            search_query: format!("{:02}:{:02} {}", h, m, tz_name),
        });
    }

    // Pure 12h <-> 24h conversion
    if is_metric && had_ampm {
        Some(TimeConversion {
            converted: format_24(h, m),
            search_query: trimmed.to_string(),
        })
    } else if !is_metric && !had_ampm {
        Some(TimeConversion {
            converted: format_12(h, m),
            search_query: trimmed.to_string(),
        })
    } else {
        None
    }
}
