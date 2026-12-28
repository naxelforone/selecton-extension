use crate::classify::{find_multiplier_after, find_number_spans, format_number_grouped, parse_locale_number};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum System {
    Metric,
    Imperial,
    Kelvin,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitConversion {
    pub original_value: f64,
    pub original_unit: String,
    pub converted_value: f64,
    pub formatted_value: String,
    pub target_unit: String,
    pub search_query: String,
    pub matched_text: String,
}

#[derive(Clone, Copy)]
struct UnitDef {
    token: &'static str,
    canonical: &'static str,
    system: System,
    target_unit: &'static str,
    kind: UnitKind,
    case_sensitive: bool,
    /// Require no trailing alphabetic char after token (checked automatically)
    /// Also for single-char tokens like `m`, `g`, `l`, `L`, `in`, verify word boundary carefully.
    strict_boundary: bool,
}

#[derive(Clone, Copy)]
enum UnitKind {
    Linear(f64),
    FToC,
    CToF,
    KToC,
    KToF,
}

impl UnitKind {
    fn convert(self, v: f64) -> f64 {
        match self {
            UnitKind::Linear(r) => v * r,
            UnitKind::FToC => (v - 32.0) * (5.0 / 9.0),
            UnitKind::CToF => (v * 9.0 / 5.0) + 32.0,
            UnitKind::KToC => v - 273.15,
            UnitKind::KToF => v * (9.0 / 5.0) - 459.67,
        }
    }
}

/// Ordered longest-token-first so "km/h" matches before "km", "fl oz" before "oz", "lbs" before "lb", "mph" before "m".
const UNIT_DEFS: &[UnitDef] = &[
    // Temperature
    UnitDef { token: "°f", canonical: "°F", system: System::Imperial, target_unit: "°C", kind: UnitKind::FToC, case_sensitive: false, strict_boundary: true },
    UnitDef { token: "°c", canonical: "°C", system: System::Metric, target_unit: "°F", kind: UnitKind::CToF, case_sensitive: false, strict_boundary: true },
    UnitDef { token: "°k", canonical: "°K", system: System::Kelvin, target_unit: "°C", kind: UnitKind::KToC, case_sensitive: false, strict_boundary: true },
    UnitDef { token: "fahrenheit", canonical: "°F", system: System::Imperial, target_unit: "°C", kind: UnitKind::FToC, case_sensitive: false, strict_boundary: true },
    UnitDef { token: "celsius", canonical: "°C", system: System::Metric, target_unit: "°F", kind: UnitKind::CToF, case_sensitive: false, strict_boundary: true },
    UnitDef { token: "celcius", canonical: "°C", system: System::Metric, target_unit: "°F", kind: UnitKind::CToF, case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kelvin", canonical: "°K", system: System::Kelvin, target_unit: "°C", kind: UnitKind::KToC, case_sensitive: false, strict_boundary: true },
    // Speed (before distance so km/h beats km)
    UnitDef { token: "km/h", canonical: "km/h", system: System::Metric, target_unit: "mph", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kmh", canonical: "km/h", system: System::Metric, target_unit: "mph", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kph", canonical: "km/h", system: System::Metric, target_unit: "mph", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "mph", canonical: "mph", system: System::Imperial, target_unit: "km/h", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    // Volume (fl oz before oz)
    UnitDef { token: "fl. oz.", canonical: "fl oz", system: System::Imperial, target_unit: "ml", kind: UnitKind::Linear(29.5735), case_sensitive: false, strict_boundary: false },
    UnitDef { token: "fl. oz", canonical: "fl oz", system: System::Imperial, target_unit: "ml", kind: UnitKind::Linear(29.5735), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "fl oz", canonical: "fl oz", system: System::Imperial, target_unit: "ml", kind: UnitKind::Linear(29.5735), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "gallons", canonical: "gal", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "gallon", canonical: "gal", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "galon", canonical: "gal", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "галлон", canonical: "gal", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(3.78541), case_sensitive: false, strict_boundary: false },
    UnitDef { token: "галон", canonical: "gal", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(3.78541), case_sensitive: false, strict_boundary: false },
    UnitDef { token: "gal", canonical: "gal", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "quarts", canonical: "qt", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(0.946353), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "quart", canonical: "qt", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(0.946353), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "qt", canonical: "qt", system: System::Imperial, target_unit: "L", kind: UnitKind::Linear(0.946353), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "liters", canonical: "L", system: System::Metric, target_unit: "gal", kind: UnitKind::Linear(1.0 / 3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "litres", canonical: "L", system: System::Metric, target_unit: "gal", kind: UnitKind::Linear(1.0 / 3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "liter", canonical: "L", system: System::Metric, target_unit: "gal", kind: UnitKind::Linear(1.0 / 3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "litre", canonical: "L", system: System::Metric, target_unit: "gal", kind: UnitKind::Linear(1.0 / 3.78541), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "ml", canonical: "ml", system: System::Metric, target_unit: "fl oz", kind: UnitKind::Linear(1.0 / 29.5735), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "l", canonical: "L", system: System::Metric, target_unit: "gal", kind: UnitKind::Linear(1.0 / 3.78541), case_sensitive: false, strict_boundary: true },
    // Mass
    UnitDef { token: "pounds", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "pound", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "libras", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "livres", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "фунтов", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "фунта", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "lbs", canonical: "lbs", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "lb", canonical: "lb", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "pon", canonical: "pon", system: System::Imperial, target_unit: "kg", kind: UnitKind::Linear(0.453592), case_sensitive: false, strict_boundary: true },
    // Indonesian metric ons = 100 grams (placed before oz)
    UnitDef { token: "ons", canonical: "ons", system: System::Metric, target_unit: "g", kind: UnitKind::Linear(100.0), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kilograms", canonical: "kg", system: System::Metric, target_unit: "lbs", kind: UnitKind::Linear(1.0 / 0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kilogram", canonical: "kg", system: System::Metric, target_unit: "lbs", kind: UnitKind::Linear(1.0 / 0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kg", canonical: "kg", system: System::Metric, target_unit: "lbs", kind: UnitKind::Linear(1.0 / 0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "кг", canonical: "kg", system: System::Metric, target_unit: "lbs", kind: UnitKind::Linear(1.0 / 0.453592), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "ounces", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "ounce", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "унций", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "унции", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "унция", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "oz.", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: false },
    UnitDef { token: "oz", canonical: "oz", system: System::Imperial, target_unit: "g", kind: UnitKind::Linear(28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "grams", canonical: "g", system: System::Metric, target_unit: "oz", kind: UnitKind::Linear(1.0 / 28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "gram", canonical: "g", system: System::Metric, target_unit: "oz", kind: UnitKind::Linear(1.0 / 28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "gramm", canonical: "g", system: System::Metric, target_unit: "oz", kind: UnitKind::Linear(1.0 / 28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "gramos", canonical: "g", system: System::Metric, target_unit: "oz", kind: UnitKind::Linear(1.0 / 28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "gr", canonical: "g", system: System::Metric, target_unit: "oz", kind: UnitKind::Linear(1.0 / 28.3495), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "g", canonical: "g", system: System::Metric, target_unit: "oz", kind: UnitKind::Linear(1.0 / 28.3495), case_sensitive: true, strict_boundary: true },
    // Distance
    UnitDef { token: "inches", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "inch", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "inci", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "pouces", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "pulgadas", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "дюймов", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "дюйма", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "in", canonical: "in", system: System::Imperial, target_unit: "cm", kind: UnitKind::Linear(2.54), case_sensitive: true, strict_boundary: true },
    UnitDef { token: "feet", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "foot", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kaki", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "pieds", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "pies", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "футов", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "фута", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "ft", canonical: "ft", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "miles", canonical: "miles", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "mile", canonical: "mile", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "mil", canonical: "mil", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "millas", canonical: "miles", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "milles", canonical: "miles", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "миль", canonical: "miles", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "мили", canonical: "miles", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "mi", canonical: "mi", system: System::Imperial, target_unit: "km", kind: UnitKind::Linear(1.60934), case_sensitive: true, strict_boundary: true },
    UnitDef { token: "yards", canonical: "yd", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.9144), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "yard", canonical: "yd", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.9144), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "ярдов", canonical: "yd", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.9144), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "yd", canonical: "yd", system: System::Imperial, target_unit: "m", kind: UnitKind::Linear(0.9144), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kilometers", canonical: "km", system: System::Metric, target_unit: "miles", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kilometres", canonical: "km", system: System::Metric, target_unit: "miles", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kilometer", canonical: "km", system: System::Metric, target_unit: "miles", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "kilómetros", canonical: "km", system: System::Metric, target_unit: "miles", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "km", canonical: "km", system: System::Metric, target_unit: "miles", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "км", canonical: "km", system: System::Metric, target_unit: "miles", kind: UnitKind::Linear(1.0 / 1.60934), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "centimeters", canonical: "cm", system: System::Metric, target_unit: "in", kind: UnitKind::Linear(1.0 / 2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "sentimeter", canonical: "cm", system: System::Metric, target_unit: "in", kind: UnitKind::Linear(1.0 / 2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "cm", canonical: "cm", system: System::Metric, target_unit: "in", kind: UnitKind::Linear(1.0 / 2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "см", canonical: "cm", system: System::Metric, target_unit: "in", kind: UnitKind::Linear(1.0 / 2.54), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "milimeter", canonical: "mm", system: System::Metric, target_unit: "in", kind: UnitKind::Linear(1.0 / 25.4), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "mm", canonical: "mm", system: System::Metric, target_unit: "in", kind: UnitKind::Linear(1.0 / 25.4), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "meters", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "metres", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "metros", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "mètres", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "meter", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: false, strict_boundary: true },
    UnitDef { token: "m.", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: true, strict_boundary: false },
    UnitDef { token: "m", canonical: "m", system: System::Metric, target_unit: "ft", kind: UnitKind::Linear(1.0 / 0.3048), case_sensitive: true, strict_boundary: true },
];

/// Try parsing feet/inches notation like `5'10"`, `5' 10"`, `6ft 2in`, `12"`.
fn try_parse_feet_inches(text: &str) -> Option<UnitConversion> {
    let trimmed = text.trim();
    // Pattern 1: 5'10" or 5' 10" or 5'
    if let Some(apos_pos) = trimmed.find(['\'', '’', '′']) {
        let before = trimmed[..apos_pos].trim();
        let after_idx = apos_pos + trimmed[apos_pos..].chars().next().unwrap().len_utf8();
        let after = trimmed[after_idx..].trim();
        if let Some(feet) = parse_locale_number(before) {
            let inches = if after.is_empty() {
                0.0
            } else {
                let inc_str = after.trim_end_matches(['"', '”', '″']).trim();
                if inc_str.is_empty() {
                    0.0
                } else {
                    match parse_locale_number(inc_str) {
                        Some(v) => v,
                        None => return None,
                    }
                }
            };
            let cm = feet * 30.48 + inches * 2.54;
            if cm.is_finite() && cm != 0.0 {
                return Some(UnitConversion {
                    original_value: feet,
                    original_unit: if inches > 0.0 {
                        format!("{}'{}\"", format_number_grouped(feet, 2), format_number_grouped(inches, 2))
                    } else {
                        format!("{}'", format_number_grouped(feet, 2))
                    },
                    converted_value: (cm * 100.0).round() / 100.0,
                    formatted_value: format_number_grouped(cm, 2),
                    target_unit: "cm".to_string(),
                    search_query: format!("{} to cm", trimmed),
                    matched_text: trimmed.to_string(),
                });
            }
        }
    }

    // Pattern 2: `6ft 2in`
    let lower = trimmed.to_lowercase();
    if let Some(ft_pos) = lower.find("ft") {
        let before = trimmed[..ft_pos].trim();
        let after = trimmed[ft_pos + 2..].trim();
        if let Some(feet) = parse_locale_number(before) {
            if !after.is_empty() && (after.to_lowercase().ends_with("in") || after.ends_with('"')) {
                let inc_clean = after
                    .trim_end_matches(['"', '”', '″'])
                    .trim_end_matches(|c: char| c.eq_ignore_ascii_case(&'n') || c.eq_ignore_ascii_case(&'i'))
                    .trim();
                if let Some(inches) = parse_locale_number(inc_clean) {
                    let cm = feet * 30.48 + inches * 2.54;
                    return Some(UnitConversion {
                        original_value: feet,
                        original_unit: format!("{}ft {}in", feet, inches),
                        converted_value: (cm * 100.0).round() / 100.0,
                        formatted_value: format_number_grouped(cm, 2),
                        target_unit: "cm".to_string(),
                        search_query: format!("{} to cm", trimmed),
                        matched_text: trimmed.to_string(),
                    });
                }
            }
        }
    }

    // Pattern 3: inches only e.g. `12"`
    if trimmed.ends_with(['"', '”', '″']) && !trimmed.contains(char::is_alphabetic) {
        let num_str = trimmed.trim_end_matches(['"', '”', '″']).trim();
        if let Some(inches) = parse_locale_number(num_str) {
            let cm = inches * 2.54;
            return Some(UnitConversion {
                original_value: inches,
                original_unit: "\"".to_string(),
                converted_value: (cm * 100.0).round() / 100.0,
                formatted_value: format_number_grouped(cm, 2),
                target_unit: "cm".to_string(),
                search_query: format!("{} inches to cm", inches),
                matched_text: trimmed.to_string(),
            });
        }
    }

    None
}

fn match_unit_at(tail: &str) -> Option<(&'static UnitDef, usize)> {
    let trimmed_len = tail.len() - tail.trim_start().len();
    let s = &tail[trimmed_len..];
    if s.is_empty() {
        return None;
    }

    // Normalize degree symbol variants (e.g. "deg F" or "ºF")
    let lower = s.to_lowercase();

    for def in UNIT_DEFS {
        let matched = if def.case_sensitive {
            s.starts_with(def.token)
        } else {
            lower.starts_with(def.token)
        };
        if !matched {
            continue;
        }
        let tok_len = def.token.len();
        if s.len() < tok_len || !s.is_char_boundary(tok_len) {
            continue;
        }
        let after = &s[tok_len..];
        if def.strict_boundary {
            let ok = match after.chars().next() {
                None => true,
                Some(c) => !c.is_alphabetic() && c != '/',
            };
            if !ok {
                continue;
            }
        }
        // Prevent bare "in" from matching English prose like "2026 in review" or "3 in 1"
        if def.token == "in" {
            let after_ws = after.trim_start();
            let has_space_before_word = after_ws.len() < after.len()
                && after_ws
                    .chars()
                    .next()
                    .map_or(false, |c| c.is_alphanumeric());
            if has_space_before_word {
                continue;
            }
        }
        return Some((def, trimmed_len + tok_len));
    }

    None
}

pub fn detect_and_convert_unit(
    text: &str,
    preferred_system: &str,
    bidirectional: bool,
    skip_pound: bool,
) -> Option<UnitConversion> {
    let trimmed = text.trim();
    if !trimmed.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }

    let pref = if preferred_system.eq_ignore_ascii_case("imperial") {
        System::Imperial
    } else {
        System::Metric
    };

    // First check feet/inches notation when concise
    if trimmed.len() <= 20 {
        if let Some(conv) = try_parse_feet_inches(trimmed) {
            if pref == System::Metric || bidirectional {
                return Some(conv);
            }
        }
    }

    let spans = find_number_spans(trimmed);
    if spans.is_empty() {
        return None;
    }

    struct Candidate {
        conv: UnitConversion,
        source_system: System,
    }

    let mut candidates: Vec<Candidate> = Vec::new();

    for (start, end, raw_num) in spans {
        let mut tail = &trimmed[end..];
        let mut mult = 1.0f64;
        let mut mult_consumed = 0usize;

        if let Some((m, consumed)) = find_multiplier_after(tail) {
            // Only apply multiplier if a unit follows after it
            let after_mult = &tail[consumed..];
            if match_unit_at(after_mult).is_some() {
                mult = m;
                mult_consumed = consumed;
                tail = after_mult;
            }
        }

        if let Some((def, unit_consumed)) = match_unit_at(tail) {
            if skip_pound && def.canonical == "lbs" && def.token.starts_with("pound") {
                continue;
            }

            // Skip ambiguous temperature-less "100 km/h" vs "62.14 mph" when user wants only preferred
            let is_preferred_target = match def.system {
                System::Metric => pref == System::Imperial,
                System::Imperial => pref == System::Metric,
                System::Kelvin => true,
            };

            if !bidirectional && !is_preferred_target {
                continue;
            }

            if let Some(base_val) = parse_locale_number(raw_num) {
                let value = base_val * mult;
                let (target_unit, converted_val) = if def.system == System::Kelvin && pref == System::Imperial {
                    ("°F", UnitKind::KToF.convert(value))
                } else {
                    (def.target_unit, def.kind.convert(value))
                };

                if !converted_val.is_finite() {
                    continue;
                }
                let rounded = (converted_val * 100.0).round() / 100.0;
                // Ignore exact zero unless temperature conversion (0°C -> 32°F, 32°F -> 0°C)
                let is_temp = def.canonical.starts_with('°');
                if value == 0.0 && !is_temp {
                    continue;
                }

                let matched_end = end + mult_consumed + unit_consumed;
                let matched_text = trimmed[start..matched_end].to_string();
                let formatted_value = format_number_grouped(rounded, 2);

                candidates.push(Candidate {
                    conv: UnitConversion {
                        original_value: value,
                        original_unit: def.canonical.to_string(),
                        converted_value: rounded,
                        formatted_value,
                        target_unit: target_unit.to_string(),
                        search_query: format!("{} {} to {}", value, def.canonical, target_unit),
                        matched_text,
                    },
                    source_system: def.system,
                });
            }
        }
    }

    if candidates.is_empty() {
        return None;
    }

    // Prefer candidate whose target system matches the user's preferred system.
    // E.g. for "62.14mph — 100km/h" with preferred=metric, prefer converting 62.14mph -> 100 km/h!
    if let Some(pos) = candidates.iter().position(|c| match c.source_system {
        System::Imperial => pref == System::Metric,
        System::Metric => pref == System::Imperial,
        System::Kelvin => true,
    }) {
        return Some(candidates.swap_remove(pos).conv);
    }

    Some(candidates.swap_remove(0).conv)
}
