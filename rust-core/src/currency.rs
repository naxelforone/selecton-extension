use crate::classify::{
    find_multiplier_after, find_number_spans, format_number_grouped, parse_currency_number,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrencyConversion {
    pub original_amount: f64,
    pub from_currency: String,
    pub from_symbol: Option<String>,
    pub target_currency: String,
    pub target_symbol: Option<String>,
    pub converted_amount: f64,
    pub formatted_amount: String,
    pub search_query: String,
}

/// Ordered longest-symbol-first so "HK$", "NT$", "A$", "C$", "R$" match before "$".
const SYMBOLS: &[(&str, &str)] = &[
    ("US$", "USD"),
    ("HK$", "HKD"),
    ("NT$", "TWD"),
    ("A$", "AUD"),
    ("C$", "CAD"),
    ("R$", "BRL"),
    ("S$", "SGD"),
    ("NZ$", "NZD"),
    ("Rp.", "IDR"),
    ("Rp", "IDR"),
    ("RM", "MYR"),
    ("Kč", "CZK"),
    ("zł", "PLN"),
    ("лв", "BGN"),
    ("€", "EUR"),
    ("£", "GBP"),
    ("¥", "JPY"),
    ("₽", "RUB"),
    ("₹", "INR"),
    ("₩", "KRW"),
    ("₺", "TRY"),
    ("฿", "THB"),
    ("₫", "VND"),
    ("₴", "UAH"),
    ("₸", "KZT"),
    ("₱", "PHP"),
    ("₪", "ILS"),
    ("₦", "NGN"),
    ("₡", "CRC"),
    ("₮", "MNT"),
    ("₿", "BTC"),
    ("$", "USD"),
];

const KEYWORDS: &[(&str, &str)] = &[
    ("australian dollars", "AUD"),
    ("australian dollar", "AUD"),
    ("canadian dollars", "CAD"),
    ("canadian dollar", "CAD"),
    ("british pounds", "GBP"),
    ("british pound", "GBP"),
    ("us dollars", "USD"),
    ("us dollar", "USD"),
    ("dollars", "USD"),
    ("dollar", "USD"),
    ("dolar", "USD"),
    ("долларов", "USD"),
    ("доллара", "USD"),
    ("доллар", "USD"),
    ("euros", "EUR"),
    ("euro", "EUR"),
    ("евро", "EUR"),
    ("rupiah", "IDR"),
    ("perak", "IDR"),
    ("rupees", "INR"),
    ("rupee", "INR"),
    ("рупий", "INR"),
    ("pounds", "GBP"),
    ("pound", "GBP"),
    ("фунтов стерлингов", "GBP"),
    ("rubles", "RUB"),
    ("ruble", "RUB"),
    ("рублей", "RUB"),
    ("руб", "RUB"),
    ("yuan", "CNY"),
    ("юаней", "CNY"),
    ("yen", "JPY"),
    ("йен", "JPY"),
    ("円", "JPY"),
    ("baht", "THB"),
    ("lira", "TRY"),
    ("pesos", "MXN"),
    ("peso", "MXN"),
    ("hryvnia", "UAH"),
    ("гривен", "UAH"),
    ("грн", "UAH"),
    ("тенге", "KZT"),
    ("bitcoins", "BTC"),
    ("bitcoin", "BTC"),
    ("биткоин", "BTC"),
];

const KNOWN_CODES: &[&str] = &[
    "AUD", "BGN", "BRL", "BYN", "CAD", "CHF", "CNY", "CRC", "CZK", "DKK", "EUR", "GBP", "HKD",
    "HUF", "IDR", "ILS", "INR", "IRR", "JPY", "KRW", "KPW", "KZT", "MNT", "MXN", "MYR", "NGN",
    "NOK", "NZD", "PHP", "PLN", "RON", "RUB", "SAR", "SEK", "SGD", "THB", "TRY", "TWD", "UAH",
    "USD", "VND", "ZAR", "BTC", "ETH", "LTC", "ADA", "XRP", "DOGE", "BCH", "EOS", "XMR", "ZEC",
];

fn symbol_for_code(code: &str) -> Option<&'static str> {
    match code {
        "USD" => Some("$"),
        "EUR" => Some("€"),
        "GBP" => Some("£"),
        "JPY" => Some("¥"),
        "CNY" => Some("¥"),
        "AUD" => Some("A$"),
        "CAD" => Some("C$"),
        "BRL" => Some("R$"),
        "HKD" => Some("HK$"),
        "TWD" => Some("NT$"),
        "IDR" => Some("Rp"),
        "INR" => Some("₹"),
        "KRW" => Some("₩"),
        "RUB" => Some("₽"),
        "TRY" => Some("₺"),
        "THB" => Some("฿"),
        "VND" => Some("₫"),
        "UAH" => Some("₴"),
        "KZT" => Some("₸"),
        "PHP" => Some("₱"),
        "ILS" => Some("₪"),
        "NGN" => Some("₦"),
        "PLN" => Some("zł"),
        "CZK" => Some("Kč"),
        "MYR" => Some("RM"),
        "BTC" => Some("₿"),
        _ => None,
    }
}

fn match_symbol_at_end(prefix: &str) -> Option<(&'static str, &'static str)> {
    let trimmed = prefix.trim_end();
    for (sym, code) in SYMBOLS {
        if trimmed.ends_with(sym) {
            return Some((sym, code));
        }
    }
    None
}

fn match_code_at_end(prefix: &str) -> Option<&'static str> {
    let trimmed = prefix.trim_end();
    let len = trimmed.len();
    for code in KNOWN_CODES {
        if len >= code.len() && trimmed.is_char_boundary(len - code.len()) {
            let candidate = &trimmed[len - code.len()..];
            if candidate.eq_ignore_ascii_case(code) {
                let before = &trimmed[..len - code.len()];
                let prev_ok = before.chars().next_back().map_or(true, |c| !c.is_alphabetic());
                if prev_ok {
                    return Some(code);
                }
            }
        }
    }
    None
}

fn match_symbol_or_code_or_keyword_at_start(tail: &str) -> Option<&'static str> {
    let trimmed = tail.trim_start();
    if trimmed.is_empty() {
        return None;
    }

    for (sym, code) in SYMBOLS {
        if trimmed.starts_with(sym) {
            // Avoid matching "Rp" inside "Rpm"
            let after = &trimmed[sym.len()..];
            if sym.chars().all(|c| c.is_ascii_alphabetic()) {
                if after.chars().next().map_or(true, |c| !c.is_alphabetic()) {
                    return Some(code);
                }
            } else {
                return Some(code);
            }
        }
    }

    for code in KNOWN_CODES {
        if trimmed.len() >= code.len() && trimmed.is_char_boundary(code.len()) {
            let cand = &trimmed[..code.len()];
            if cand.eq_ignore_ascii_case(code) {
                let after = &trimmed[code.len()..];
                if after.chars().next().map_or(true, |c| !c.is_alphabetic()) {
                    return Some(code);
                }
            }
        }
    }

    let lower = trimmed.to_lowercase();
    for (kw, code) in KEYWORDS {
        if lower.starts_with(kw) {
            let after = &trimmed[kw.len()..];
            if after.chars().next().map_or(true, |c| !c.is_alphabetic()) {
                return Some(code);
            }
        }
    }

    None
}

fn resolve_target_currency(
    from: &str,
    primary: &str,
    secondary: &str,
    rates: &HashMap<String, f64>,
) -> Option<String> {
    let p = primary.trim().to_uppercase();
    let s = secondary.trim().to_uppercase();

    let clean_primary = if !p.is_empty() && p != "—" && p != "-" && rates.contains_key(&p) {
        p
    } else {
        "USD".to_string()
    };

    if from != clean_primary {
        return Some(clean_primary);
    }

    // Primary matches detected currency -> use secondary if valid
    if !s.is_empty() && s != "—" && s != "-" && s != from && rates.contains_key(&s) {
        return Some(s);
    }

    // Auto fallback so "$71,52" always converts even when secondary is unset or "—"
    let fallback = if from == "USD" { "EUR" } else { "USD" };
    if rates.contains_key(fallback) && fallback != from {
        return Some(fallback.to_string());
    }

    None
}

pub fn detect_and_convert_currency(
    text: &str,
    primary: &str,
    secondary: &str,
    rates: &HashMap<String, f64>,
) -> Option<CurrencyConversion> {
    // Strip Indonesian trailing price markers like ",-" or ",-." (e.g. "Rp 50.000,-")
    let cleaned = text
        .trim()
        .replace(",-.", "")
        .replace(",-", "");
    let trimmed = cleaned.trim();
    if !trimmed.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }

    let spans = find_number_spans(trimmed);
    for (start, end, raw_num) in spans {
        let prefix = &trimmed[..start];
        let mut tail = &trimmed[end..];
        let mut mult = 1.0f64;

        if let Some((m, consumed)) = find_multiplier_after(tail) {
            mult = m;
            tail = &tail[consumed..];
        }

        // Priority: suffix symbol/code/keyword, then prefix symbol/code
        let from_code = match_symbol_or_code_or_keyword_at_start(tail)
            .or_else(|| match_symbol_at_end(prefix).map(|(_, code)| code))
            .or_else(|| match_code_at_end(prefix));

        let Some(from_curr) = from_code else {
            continue;
        };

        let Some(&from_rate) = rates.get(from_curr) else {
            continue;
        };
        if !from_rate.is_finite() || from_rate <= 0.0 {
            continue;
        }

        let Some(base_amount) = parse_currency_number(raw_num) else {
            continue;
        };
        let amount = base_amount * mult;
        if !amount.is_finite() || amount == 0.0 {
            continue;
        }

        let Some(target_curr) = resolve_target_currency(from_curr, primary, secondary, rates) else {
            continue;
        };
        let Some(&target_rate) = rates.get(&target_curr) else {
            continue;
        };
        if !target_rate.is_finite() || target_rate <= 0.0 {
            continue;
        }

        let converted = amount * (target_rate / from_rate);
        if !converted.is_finite() {
            continue;
        }

        let decimals = if target_curr == "IDR" && converted.abs() >= 1000.0 {
            0
        } else if converted.abs() >= 100.0 && converted.fract().abs() < 0.005 {
            0
        } else if converted.abs() < 0.1 {
            4
        } else {
            2
        };

        let rounded = if decimals == 0 {
            converted.round()
        } else if decimals == 4 {
            (converted * 10000.0).round() / 10000.0
        } else {
            (converted * 100.0).round() / 100.0
        };

        return Some(CurrencyConversion {
            original_amount: amount,
            from_currency: from_curr.to_string(),
            from_symbol: symbol_for_code(from_curr).map(|s| s.to_string()),
            target_currency: target_curr.clone(),
            target_symbol: symbol_for_code(&target_curr).map(|s| s.to_string()),
            converted_amount: rounded,
            formatted_amount: format_number_grouped(rounded, decimals),
            search_query: format!("{} {} to {}", amount, from_curr, target_curr),
        });
    }

    None
}
