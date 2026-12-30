mod cache;
mod classify;
mod currency;
mod dict_parse;
mod html;
mod math;
mod tech_dict;
mod text_ops;
mod time;
mod units;

use cache::{CacheEntry, DictionaryPayload, LruCache, MissCache};
use classify::{classify_text, TextClassification};
use currency::{detect_and_convert_currency, CurrencyConversion};
use dict_parse::{parse_dict_response, ParseDictRequest};
use math::{evaluate_math, MathResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::slice;
use std::sync::Mutex;
use tech_dict::{dict_query_keys, DictQueryKeys};
use time::{detect_and_convert_time, TimeConversion};
use units::{detect_and_convert_unit, UnitConversion};

static CACHE: Mutex<Option<LruCache>> = Mutex::new(None);
static MISS_CACHE: Mutex<Option<MissCache>> = Mutex::new(None);

fn with_cache<R, F: FnOnce(&mut LruCache) -> R>(f: F) -> R {
    let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let cache = guard.get_or_insert_with(LruCache::new);
    f(cache)
}

fn with_miss_cache<R, F: FnOnce(&mut MissCache) -> R>(f: F) -> R {
    let mut guard = MISS_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let mc = guard.get_or_insert_with(MissCache::new);
    f(mc)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeRequest {
    pub text: String,
    #[serde(default = "default_metric")]
    pub preferred_metrics_system: String,
    #[serde(default = "default_true")]
    pub bidirectional_units: bool,
    #[serde(default)]
    pub convert_currencies: bool,
    #[serde(default)]
    pub convert_metrics: bool,
    #[serde(default)]
    pub convert_time: bool,
    #[serde(default)]
    pub perform_math: bool,
    #[serde(default = "default_usd")]
    pub primary_currency: String,
    #[serde(default)]
    pub secondary_currency: String,
    #[serde(default)]
    pub rates: HashMap<String, f64>,
    #[serde(default)]
    pub local_tz_offset_minutes: i32,
}

fn default_metric() -> String {
    "metric".to_string()
}
fn default_true() -> bool {
    true
}
fn default_usd() -> String {
    "USD".to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeResponse {
    pub classification: TextClassification,
    pub currency: Option<CurrencyConversion>,
    pub unit: Option<UnitConversion>,
    pub math: Option<MathResult>,
    pub time: Option<TimeConversion>,
}

pub fn analyze_and_convert(req: &AnalyzeRequest) -> AnalyzeResponse {
    let classification = classify_text(&req.text);

    let currency = if req.convert_currencies && !req.rates.is_empty() {
        detect_and_convert_currency(
            &classification.normalized,
            &req.primary_currency,
            &req.secondary_currency,
            &req.rates,
        )
    } else {
        None
    };

    let skip_pound = currency
        .as_ref()
        .map_or(false, |c| c.from_currency == "GBP");

    let unit = if req.convert_metrics {
        detect_and_convert_unit(
            &classification.normalized,
            &req.preferred_metrics_system,
            req.bidirectional_units,
            skip_pound,
        )
    } else {
        None
    };

    let math = if req.perform_math && unit.is_none() && currency.is_none() {
        evaluate_math(&classification.normalized)
    } else {
        None
    };

    let time = if req.convert_time {
        detect_and_convert_time(
            &classification.normalized,
            &req.preferred_metrics_system,
            req.local_tz_offset_minutes,
        )
    } else {
        None
    };

    AnalyzeResponse {
        classification,
        currency,
        unit,
        math,
        time,
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheGetRequest {
    kind: String,
    text: String,
    target_lang: String,
    #[serde(default)]
    now_ms: u64,
    #[serde(default)]
    allow_fuzzy: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheGetResponse {
    hit: bool,
    fuzzy: bool,
    entry: Option<CacheEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachePutRequest {
    kind: String,
    text: String,
    target_lang: String,
    entry: CacheEntry,
    #[serde(default)]
    max_entries: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheStatsResponse {
    entries: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StripHtmlRequest {
    html: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StripHtmlResponse {
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtractIdWikiRequest {
    extract: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtractIdWikiResponse {
    definitions: Vec<String>,
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, len.max(1));
        }
    }
}

#[no_mangle]
pub extern "C" fn free_result(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, len, len);
        }
    }
}

fn read_input(ptr: *const u8, len: usize) -> &'static str {
    if ptr.is_null() || len == 0 {
        return "";
    }
    let bytes = unsafe { slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(bytes).unwrap_or("")
}

fn pack_output(json: String) -> u64 {
    let bytes = json.into_bytes().into_boxed_slice();
    let len = bytes.len();
    let ptr = Box::into_raw(bytes) as *mut u8;
    ((ptr as usize as u64) << 32) | (len as u64)
}

#[no_mangle]
pub extern "C" fn wasm_analyze_and_convert(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    match serde_json::from_str::<AnalyzeRequest>(input) {
        Ok(req) => {
            let res = analyze_and_convert(&req);
            pack_output(serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string()))
        }
        Err(e) => pack_output(format!(r#"{{"error":{:?}}}"#, e.to_string())),
    }
}

#[no_mangle]
pub extern "C" fn wasm_cache_get(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let resp = match serde_json::from_str::<CacheGetRequest>(input) {
        Ok(req) => {
            let found = with_cache(|c| {
                c.get(&req.kind, &req.text, &req.target_lang, req.now_ms, req.allow_fuzzy)
            });
            match found {
                Some((entry, fuzzy)) => CacheGetResponse {
                    hit: true,
                    fuzzy,
                    entry: Some(entry),
                },
                None => CacheGetResponse {
                    hit: false,
                    fuzzy: false,
                    entry: None,
                },
            }
        }
        Err(_) => CacheGetResponse {
            hit: false,
            fuzzy: false,
            entry: None,
        },
    };
    pack_output(serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"hit":false}"#.to_string()))
}

#[no_mangle]
pub extern "C" fn wasm_cache_put(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    if let Ok(req) = serde_json::from_str::<CachePutRequest>(input) {
        let count = with_cache(|c| {
            c.put(&req.kind, &req.text, &req.target_lang, req.entry, req.max_entries);
            c.len()
        });
        return pack_output(format!(r#"{{"ok":true,"entries":{}}}"#, count));
    }
    pack_output(r#"{"ok":false}"#.to_string())
}

#[no_mangle]
pub extern "C" fn wasm_cache_stats() -> u64 {
    let entries = with_cache(|c| c.len());
    pack_output(serde_json::to_string(&CacheStatsResponse { entries }).unwrap())
}

#[no_mangle]
pub extern "C" fn wasm_cache_clear() -> u64 {
    with_cache(|c| c.clear());
    with_miss_cache(|m| m.clear());
    pack_output(r#"{"ok":true,"entries":0}"#.to_string())
}

#[no_mangle]
pub extern "C" fn wasm_cache_export() -> u64 {
    let json = with_cache(|c| c.export_json());
    pack_output(json)
}

#[no_mangle]
pub extern "C" fn wasm_cache_import(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let imported = with_cache(|c| c.import_json(input));
    let total = with_cache(|c| c.len());
    pack_output(format!(r#"{{"imported":{},"entries":{}}}"#, imported, total))
}

#[no_mangle]
pub extern "C" fn wasm_strip_html(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let raw = match serde_json::from_str::<StripHtmlRequest>(input) {
        Ok(r) => r.html,
        Err(_) => input.to_string(),
    };
    let text = html::strip_html(&raw);
    pack_output(serde_json::to_string(&StripHtmlResponse { text }).unwrap())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DictQueryKeysRequest {
    text: String,
}

#[no_mangle]
pub extern "C" fn wasm_dict_query_keys(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let text = match serde_json::from_str::<DictQueryKeysRequest>(input) {
        Ok(r) => r.text,
        Err(_) => input.to_string(),
    };
    let keys = dict_query_keys(&text);
    pack_output(serde_json::to_string(&keys).unwrap_or_else(|_| r#"{"norm":"","compact":"","stems":[]}"#.to_string()))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreflightProviderReq {
    id: String,
    cache_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DictPreflightRequest {
    text: String,
    #[serde(default)]
    target_lang: String,
    #[serde(default)]
    now_ms: u64,
    #[serde(default = "default_true")]
    cache_enabled: bool,
    #[serde(default)]
    providers: Vec<PreflightProviderReq>,
    #[serde(default)]
    translation_providers: Vec<PreflightProviderReq>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreflightProviderState {
    cached: Option<DictionaryPayload>,
    missed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DictPreflightResponse {
    clean_term: String,
    norm_term: String,
    word_count: usize,
    is_likely_indonesian: bool,
    query_keys: DictQueryKeys,
    cached_translation: Option<CacheEntry>,
    provider_states: HashMap<String, PreflightProviderState>,
    translation_provider_states: HashMap<String, CacheEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MissPutRequest {
    provider_key: String,
    norm_term: String,
    #[serde(default)]
    now_ms: u64,
}

#[no_mangle]
pub extern "C" fn wasm_parse_dict_response(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let resp = match serde_json::from_str::<ParseDictRequest>(input) {
        Ok(req) => match parse_dict_response(&req) {
            Some(dict) => serde_json::json!({ "ok": true, "dictionary": dict }),
            None => serde_json::json!({ "ok": false }),
        },
        Err(_) => serde_json::json!({ "ok": false }),
    };
    pack_output(serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":false}"#.to_string()))
}

#[no_mangle]
pub extern "C" fn wasm_dict_preflight(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let Ok(req) = serde_json::from_str::<DictPreflightRequest>(input) else {
        return pack_output(r#"{"error":"invalid"}"#.to_string());
    };

    let cls = classify_text(&req.text);
    let clean_term = if cls.word_count == 1 {
        let trimmed = cls.normalized.trim_matches(|c: char| {
            matches!(
                c,
                '.' | ',' | '!' | '?' | ';' | ':' | '"' | '\'' | '(' | ')' | '«' | '»' | '“' | '”' | '—' | '–' | '-'
            )
        });
        if trimmed.is_empty() {
            cls.normalized.clone()
        } else {
            trimmed.to_string()
        }
    } else {
        cls.normalized.clone()
    };
    let norm_term = clean_term.to_lowercase();
    let query_keys = dict_query_keys(&req.text);

    let cached_translation = if req.cache_enabled && !req.target_lang.trim().is_empty() {
        with_cache(|c| c.get("translate", &req.text, &req.target_lang, req.now_ms, false).map(|(e, _)| e))
    } else {
        None
    };

    let mut provider_states = HashMap::with_capacity(req.providers.len());
    for p in &req.providers {
        if p.id == "tech_sqlite" {
            provider_states.insert(
                p.id.clone(),
                PreflightProviderState {
                    cached: None,
                    missed: false,
                },
            );
            continue;
        }
        let cached = if req.cache_enabled {
            with_cache(|c| {
                c.get("dict_prov", &clean_term, &p.cache_key, req.now_ms, false)
                    .and_then(|(e, _)| e.dictionary)
            })
        } else {
            None
        };
        let missed = if cached.is_none() {
            with_miss_cache(|m| m.has_miss(&p.cache_key, &norm_term, req.now_ms))
        } else {
            false
        };
        provider_states.insert(p.id.clone(), PreflightProviderState { cached, missed });
    }

    let mut translation_provider_states = HashMap::with_capacity(req.translation_providers.len());
    if req.cache_enabled {
        for tp in &req.translation_providers {
            if let Some((entry, _)) = with_cache(|c| c.get("tr_prov", &req.text, &tp.cache_key, req.now_ms, false)) {
                translation_provider_states.insert(tp.id.clone(), entry);
            }
        }
    }

    let resp = DictPreflightResponse {
        clean_term,
        norm_term,
        word_count: cls.word_count,
        is_likely_indonesian: cls.is_likely_indonesian,
        query_keys,
        cached_translation,
        provider_states,
        translation_provider_states,
    };
    pack_output(serde_json::to_string(&resp).unwrap_or_else(|_| "{}".to_string()))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CleanAiRequest {
    text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatchHeadwordRequest {
    query: String,
    dict_word: String,
}

#[no_mangle]
pub extern "C" fn wasm_clean_ai_response(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let raw = match serde_json::from_str::<CleanAiRequest>(input) {
        Ok(r) => r.text,
        Err(_) => input.to_string(),
    };
    let text = text_ops::clean_ai_response(&raw);
    pack_output(serde_json::to_string(&serde_json::json!({ "text": text })).unwrap_or_else(|_| r#"{"text":""}"#.to_string()))
}

#[no_mangle]
pub extern "C" fn wasm_match_headword(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let close = match serde_json::from_str::<MatchHeadwordRequest>(input) {
        Ok(r) => text_ops::is_close_headword_match(&r.query, &r.dict_word),
        Err(_) => false,
    };
    pack_output(format!(r#"{{"close":{}}}"#, if close { "true" } else { "false" }))
}

#[no_mangle]
pub extern "C" fn wasm_parse_translation_response(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let resp = match serde_json::from_str::<text_ops::ParseTranslationRequest>(input) {
        Ok(req) => match text_ops::parse_translation_response(&req) {
            Some(parsed) => serde_json::json!({
                "ok": true,
                "translation": parsed.translation,
                "srcLang": parsed.src_lang,
                "provider": parsed.provider,
            }),
            None => serde_json::json!({ "ok": false }),
        },
        Err(_) => serde_json::json!({ "ok": false }),
    };
    pack_output(serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":false}"#.to_string()))
}

#[no_mangle]
pub extern "C" fn wasm_miss_put(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    if let Ok(req) = serde_json::from_str::<MissPutRequest>(input) {
        with_miss_cache(|m| m.put_miss(&req.provider_key, &req.norm_term, req.now_ms));
        return pack_output(r#"{"ok":true}"#.to_string());
    }
    pack_output(r#"{"ok":false}"#.to_string())
}

#[no_mangle]
pub extern "C" fn wasm_miss_clear() -> u64 {
    with_miss_cache(|m| m.clear());
    pack_output(r#"{"ok":true}"#.to_string())
}

#[no_mangle]
pub extern "C" fn wasm_extract_id_wiktionary(ptr: *const u8, len: usize) -> u64 {
    let input = read_input(ptr, len);
    let raw = match serde_json::from_str::<ExtractIdWikiRequest>(input) {
        Ok(r) => r.extract,
        Err(_) => input.to_string(),
    };
    let definitions = html::extract_id_wiktionary_defs(&raw);
    pack_output(serde_json::to_string(&ExtractIdWikiResponse { definitions }).unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rates() -> HashMap<String, f64> {
        let mut m = HashMap::new();
        m.insert("USD".into(), 1.0);
        m.insert("EUR".into(), 0.92);
        m.insert("GBP".into(), 0.79);
        m.insert("AUD".into(), 1.53);
        m.insert("RUB".into(), 92.0);
        m.insert("IDR".into(), 15700.0);
        m
    }

    #[test]
    fn test_all_unit_conversions_and_screenshot_bugs() {
        // 205lbs -> 92.99 kg (screenshot 4 failed to convert!)
        let r = detect_and_convert_unit("205lbs", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "kg");
        assert!((r.converted_value - 92.99).abs() < 0.05);

        // Bidirectional: 93kg -> 205.03 lbs
        let r = detect_and_convert_unit("93kg", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "lbs");
        assert!((r.converted_value - 205.03).abs() < 0.1);

        // Temperature positive & negative
        let r = detect_and_convert_unit("102.2°F", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "°C");
        assert!((r.converted_value - 39.0).abs() < 0.05);

        let r = detect_and_convert_unit("39°C", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "°F");
        assert!((r.converted_value - 102.2).abs() < 0.05);

        let r = detect_and_convert_unit("-40°F", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "°C");
        assert!((r.converted_value - (-40.0)).abs() < 0.01);

        // CRITICAL screenshot 3 bug: "62.14mph — 100km/h" NEVER produces 38.61 mph!
        let r = detect_and_convert_unit("62.14mph — 100km/h", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "km/h");
        assert!((r.converted_value - 100.0).abs() < 0.05);

        // Same string with imperial preference -> converts 100km/h -> 62.14 mph
        let r = detect_and_convert_unit("62.14mph — 100km/h", "imperial", true, false).unwrap();
        assert_eq!(r.target_unit, "mph");
        assert!((r.converted_value - 62.14).abs() < 0.05);

        // Screenshot 5 bug: "60 miles"
        let r = detect_and_convert_unit("60 miles", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "km");
        assert!((r.converted_value - 96.56).abs() < 0.05);

        // Volume
        let r = detect_and_convert_unit("2.5 gal", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "L");
        assert!((r.converted_value - 9.46).abs() < 0.05);

        let r = detect_and_convert_unit("4 qt", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "L");
        assert!((r.converted_value - 3.79).abs() < 0.05);

        let r = detect_and_convert_unit("3.79 L", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "gal");
        assert!((r.converted_value - 1.0).abs() < 0.02);

        // Feet/inches
        let r = detect_and_convert_unit("5'10\"", "metric", true, false).unwrap();
        assert_eq!(r.target_unit, "cm");
        assert!((r.converted_value - 177.8).abs() < 0.1);
    }

    #[test]
    fn test_all_currency_conversions() {
        let rates = sample_rates();

        // 71,52 AUD -> USD
        let r = detect_and_convert_currency("71,52 AUD", "USD", "", &rates).unwrap();
        assert_eq!(r.from_currency, "AUD");
        assert_eq!(r.target_currency, "USD");
        assert!((r.original_amount - 71.52).abs() < 0.001);

        // CRITICAL screenshot 7 bug: "$71,52" when primary=USD and secondary="—"
        let r = detect_and_convert_currency("$71,52", "USD", "—", &rates).unwrap();
        assert_eq!(r.from_currency, "USD");
        assert_eq!(r.target_currency, "EUR");
        assert!((r.original_amount - 71.52).abs() < 0.001);

        // 248 dollars
        let r = detect_and_convert_currency("248 dollars", "IDR", "", &rates).unwrap();
        assert_eq!(r.from_currency, "USD");
        assert_eq!(r.target_currency, "IDR");
        assert!((r.original_amount - 248.0).abs() < 0.001);

        // 3334,29 RUB
        let r = detect_and_convert_currency("3334,29 RUB", "USD", "", &rates).unwrap();
        assert_eq!(r.from_currency, "RUB");
        assert!((r.original_amount - 3334.29).abs() < 0.001);

        // 2 million euros
        let r = detect_and_convert_currency("2 million euros", "USD", "", &rates).unwrap();
        assert_eq!(r.from_currency, "EUR");
        assert!((r.original_amount - 2_000_000.0).abs() < 0.1);

        // 5,000.99 GBP
        let r = detect_and_convert_currency("5,000.99 GBP", "USD", "", &rates).unwrap();
        assert_eq!(r.from_currency, "GBP");
        assert!((r.original_amount - 5000.99).abs() < 0.001);
    }

    #[test]
    fn test_safe_math() {
        let r = evaluate_math("(12 + 8) * 3 / 2").unwrap();
        assert!((r.value - 30.0).abs() < 0.0001);
        assert_eq!(r.formatted, "30");

        let r = evaluate_math("2^10").unwrap();
        assert!((r.value - 1024.0).abs() < 0.0001);

        assert!(evaluate_math("+628123456789").is_none());
        assert!(evaluate_math("42").is_none());
        assert!(evaluate_math("1/0").is_none());
        assert!(evaluate_math("2026-12-28").is_none());
        assert!(evaluate_math("alert(1)").is_none());
    }

    #[test]
    fn test_time_conversion() {
        let r = detect_and_convert_time("3:30 PM", "metric", 420).unwrap();
        assert_eq!(r.converted, "15:30");

        let r = detect_and_convert_time("19:00", "imperial", 420).unwrap();
        assert_eq!(r.converted, "7:00 PM");

        // 10:00 UTC -> 17:00 WIB (UTC+7 = 420)
        let r = detect_and_convert_time("10:00 UTC", "metric", 420).unwrap();
        assert_eq!(r.converted, "17:00");
    }

    #[test]
    fn test_classify_and_html_and_cache() {
        let c = classify_text("ephemeral");
        assert!(c.is_single_word);
        assert_eq!(c.word_count, 1);
        assert_eq!(c.script_hint, "latin");

        let c2 = classify_text("Cras pharetra");
        assert!(!c2.is_single_word);
        assert_eq!(c2.word_count, 2);

        let cleaned = html::strip_html("Lasting for a <a href=\"/x\">short</a> period &amp; brief&nbsp;time.");
        assert_eq!(cleaned, "Lasting for a short period & brief time.");

        let mut cache = LruCache::new();
        cache.put(
            "translate",
            "walk",
            "id",
            CacheEntry {
                translation: Some("berjalan".into()),
                explanation: None,
                src_lang: Some("en".into()),
                dictionary: None,
                provider: Some("google".into()),
                model: None,
                timestamp_ms: 1000,
            },
            Some(200),
        );
        // Exact hit
        let (e, fuzzy) = cache.get("translate", "WALK", "id", 2000, true).unwrap();
        assert!(!fuzzy);
        assert_eq!(e.translation.as_deref(), Some("berjalan"));
        // Stemmed hit
        let (e2, fuzzy2) = cache.get("translate", "walking", "id", 2000, true).unwrap();
        assert!(fuzzy2);
        assert_eq!(e2.translation.as_deref(), Some("berjalan"));
        // Export/import roundtrip
        let dumped = cache.export_json();
        cache.clear();
        assert_eq!(cache.len(), 0);
        assert_eq!(cache.import_json(&dumped), 1);
    }

    #[test]
    fn test_indonesian_optimizations() {
        let rates = sample_rates();

        // Rp 50.000,- -> USD
        let r = detect_and_convert_currency("Rp 50.000,-", "IDR", "USD", &rates).unwrap();
        assert_eq!(r.from_currency, "IDR");
        assert_eq!(r.target_currency, "USD");
        assert!((r.original_amount - 50_000.0).abs() < 0.01);

        // Rp 150rb -> USD
        let r = detect_and_convert_currency("Rp 150rb", "IDR", "USD", &rates).unwrap();
        assert_eq!(r.from_currency, "IDR");
        assert!((r.original_amount - 150_000.0).abs() < 0.01);

        // 2,5 jt IDR -> USD
        let r = detect_and_convert_currency("2,5 jt IDR", "IDR", "USD", &rates).unwrap();
        assert_eq!(r.from_currency, "IDR");
        assert!((r.original_amount - 2_500_000.0).abs() < 0.1);

        // $71,52 -> IDR (formatted with dot thousands separator, no decimals!)
        let r = detect_and_convert_currency("$71,52", "IDR", "USD", &rates).unwrap();
        assert_eq!(r.from_currency, "USD");
        assert_eq!(r.target_currency, "IDR");
        assert!(r.formatted_amount.contains('.'));
        assert!(!r.formatted_amount.contains(','));
        assert!(!r.formatted_amount.contains(' '));

        // Verify exact dot thousands formatting: 248 USD -> 3.893.600 IDR (with rate 15700)
        let r2 = detect_and_convert_currency("248 dollars", "IDR", "USD", &rates).unwrap();
        assert_eq!(r2.formatted_amount, "3.893.600");

        // Verify comma decimal formatting: 205lbs -> 92,99 kg
        let u_lbs = detect_and_convert_unit("205lbs", "metric", true, false).unwrap();
        assert_eq!(u_lbs.formatted_value, "92,99");

        // Verify math dot thousands formatting: 2^10 -> 1.024
        assert_eq!(evaluate_math("2^10").unwrap().formatted, "1.024");

        // Indonesian units: 5 ons -> 500 g, 10 inci -> 25.4 cm
        let u = detect_and_convert_unit("5 ons", "metric", true, false).unwrap();
        assert_eq!(u.target_unit, "g");
        assert!((u.converted_value - 500.0).abs() < 0.01);

        let u2 = detect_and_convert_unit("10 inci", "metric", true, false).unwrap();
        assert_eq!(u2.target_unit, "cm");
        assert!((u2.converted_value - 25.4).abs() < 0.01);

        // Indonesian detection
        assert!(classify_text("sementara").is_likely_indonesian);
        assert!(classify_text("ini adalah buku yang bagus").is_likely_indonesian);
        assert!(!classify_text("ephemeral").is_likely_indonesian);

        // Indonesian stemmer cache hit: "makannya" -> "makan"
        let mut cache = LruCache::new();
        cache.put(
            "translate",
            "makan",
            "en",
            CacheEntry {
                translation: Some("eat".into()),
                explanation: None,
                src_lang: Some("id".into()),
                dictionary: None,
                provider: Some("Google Translate".into()),
                model: None,
                timestamp_ms: 1000,
            },
            Some(200),
        );
        let (e, fuzzy) = cache.get("translate", "makannya", "en", 2000, true).unwrap();
        assert!(fuzzy);
        assert_eq!(e.translation.as_deref(), Some("eat"));

        // id.wiktionary MediaWiki extractor on real "fana" extract
        let sample = "\n== Bahasa Indonesia ==\n\ndapat rusak (hilang, mati); tidak kekal: Segala yang ada di dunia fana belaka\n\n“fana” di Kamus Besar Bahasa Indonesia, edisi VI (Daring), Jakarta: Badan Pengembangan dan Pembinaan Bahasa, 2016.\n\n== Bahasa Nias ==\n\nsenapan\n";
        let defs = html::extract_id_wiktionary_defs(sample);
        assert_eq!(defs.len(), 1);
        assert!(defs[0].contains("tidak kekal"));
        assert!(!defs[0].contains("senapan"));

        // Regression tests: bare "in" in prose must NOT match inches
        assert!(detect_and_convert_unit("2026 in review", "metric", true, false).is_none());
        assert!(detect_and_convert_unit("3 in 1", "metric", true, false).is_none());
        assert_eq!(detect_and_convert_unit("12 in", "metric", true, false).unwrap().target_unit, "cm");
        assert_eq!(detect_and_convert_unit("12in", "metric", true, false).unwrap().target_unit, "cm");
        assert_eq!(detect_and_convert_unit("5.5 in.", "metric", true, false).unwrap().target_unit, "cm");

        // Regression test: punctuation-trimmed single-word cache key
        let mut c2 = LruCache::new();
        c2.put(
            "translate",
            "ephemeral",
            "id",
            CacheEntry {
                translation: Some("sementara".into()),
                explanation: None,
                src_lang: Some("en".into()),
                dictionary: None,
                provider: Some("Google Translate".into()),
                model: None,
                timestamp_ms: 1000,
            },
            Some(200),
        );
        let (hit_e, hit_fuzzy) = c2.get("translate", "ephemeral.", "id", 2000, false).unwrap();
        assert!(!hit_fuzzy);
        assert_eq!(hit_e.translation.as_deref(), Some("sementara"));
    }

    #[test]
    fn test_dict_query_keys() {
        // Whitespace & punctuation normalization
        let k1 = dict_query_keys("  Buffer   Overflow.  ");
        assert_eq!(k1.norm, "buffer overflow");
        assert_eq!(k1.compact, "bufferoverflow");
        assert!(k1.stems.is_empty());

        // Hyphen/underscore compacting
        let k2 = dict_query_keys("zero-day");
        let k3 = dict_query_keys("zero day");
        let k4 = dict_query_keys("zero_day");
        assert_eq!(k2.compact, "zeroday");
        assert_eq!(k2.compact, k3.compact);
        assert_eq!(k2.compact, k4.compact);

        // English stems
        let ex = dict_query_keys("exploits");
        assert!(ex.stems.contains(&"exploit".to_string()));

        let vu = dict_query_keys("vulnerabilities");
        assert!(vu.stems.contains(&"vulnerability".to_string()));

        let enc = dict_query_keys("encrypting");
        assert!(enc.stems.contains(&"encrypt".to_string()));

        let dbg = dict_query_keys("debugging");
        assert!(dbg.stems.contains(&"debug".to_string()));

        let pat = dict_query_keys("patched");
        assert!(pat.stems.contains(&"patch".to_string()));

        // Indonesian stems
        let id1 = dict_query_keys("enkripsinya");
        assert!(id1.stems.contains(&"enkripsi".to_string()));

        let id2 = dict_query_keys("mengenkripsi");
        assert!(id2.stems.contains(&"enkripsi".to_string()));

        // Single token should never include itself in stems
        assert!(!ex.stems.contains(&"exploits".to_string()));
    }

    #[test]
    fn test_wasm_parse_dict_response() {
        // Oxford Languages (SaaS)
        let ox = parse_dict_response(&ParseDictRequest {
            provider: "oxford".into(),
            word: "SaaS".into(),
            raw_json: r#"{"src":"en","definitions":[{"pos":"noun","base_form":"SaaS","entry":[{"gloss":"a method of software delivery.","label_info":{"subject":["Computing"]}}]}]}"#.into(),
            prefer_id_section: false,
            lang: "en".into(),
            source_name: String::new(),
            json_path: String::new(),
        }).unwrap();
        assert_eq!(ox.source.as_deref(), Some("Oxford Languages"));
        assert_eq!(ox.category.as_deref(), Some("Computing"));
        assert_eq!(ox.meanings[0].part_of_speech, "noun");

        // Wiktionary HTML stripped in Rust
        let wk = parse_dict_response(&ParseDictRequest {
            provider: "wiktionary".into(),
            word: "SaaS".into(),
            raw_json: r#"{"en":[{"partOfSpeech":"Noun","definitions":[{"definition":"<span class=\"x\">Acronym</span> of <a href=\"/w\">software &amp; service</a>."}]}]}"#.into(),
            prefer_id_section: false,
            lang: "en".into(),
            source_name: String::new(),
            json_path: String::new(),
        }).unwrap();
        assert_eq!(wk.meanings[0].definitions[0], "Acronym of software & service.");

        // id.wiktionary KBBI
        let kb = parse_dict_response(&ParseDictRequest {
            provider: "id_wiktionary".into(),
            word: "fana".into(),
            raw_json: r#"{"query":{"pages":[{"title":"fana","extract":"\n== Bahasa Indonesia ==\n\ntidak kekal\n\n“fana” di Kamus Besar Bahasa Indonesia.\n"}]}}"#.into(),
            prefer_id_section: true,
            lang: "id".into(),
            source_name: String::new(),
            json_path: String::new(),
        }).unwrap();
        assert_eq!(kb.source.as_deref(), Some("Wiktionary ID (KBBI)"));
        assert!(kb.meanings[0].definitions[0].contains("tidak kekal"));

        // Wikipedia
        let wp = parse_dict_response(&ParseDictRequest {
            provider: "wikipedia".into(),
            word: "Rust".into(),
            raw_json: r#"{"query":{"pages":[{"pageid":123,"title":"Rust","extract":"A systems programming language."}]}}"#.into(),
            prefer_id_section: false,
            lang: "en".into(),
            source_name: String::new(),
            json_path: String::new(),
        }).unwrap();
        assert_eq!(wp.source_url.as_deref(), Some("https://en.wikipedia.org/?curid=123"));

        // FreeDictionaryAPI.com v1 custom parser
        let fd = parse_dict_response(&ParseDictRequest {
            provider: "custom".into(),
            word: "SaaS".into(),
            raw_json: r#"{"word":"SaaS","entries":[{"partOfSpeech":"noun","pronunciations":[{"text":"/sæs/"}],"senses":[{"definition":"Acronym of software as a service."}]}]}"#.into(),
            prefer_id_section: false,
            lang: "en".into(),
            source_name: "FreeDictionaryAPI".into(),
            json_path: String::new(),
        }).unwrap();
        assert_eq!(fd.source.as_deref(), Some("FreeDictionaryAPI"));
        assert_eq!(fd.phonetic.as_deref(), Some("/sæs/"));

        // Dot-path custom parser
        let dp = parse_dict_response(&ParseDictRequest {
            provider: "custom".into(),
            word: "foo".into(),
            raw_json: r#"{"data":{"defs":["first def"]}}"#.into(),
            prefer_id_section: false,
            lang: "en".into(),
            source_name: "DotAPI".into(),
            json_path: "data.defs".into(),
        }).unwrap();
        assert_eq!(dp.meanings[0].definitions[0], "first def");
    }

    #[test]
    fn test_dict_preflight_and_miss_cache() {
        let mut mc = MissCache::new();
        assert!(!mc.has_miss("kbbi", "saas", 1_000));
        mc.put_miss("kbbi", "saas", 1_000);
        assert!(mc.has_miss("kbbi", "saas", 2_000));
        // Expires after 10 minutes
        assert!(!mc.has_miss("kbbi", "saas", 1_000 + 10 * 60 * 1000 + 1));
        // Never caches tech_sqlite misses
        mc.put_miss("tech_sqlite", "foo", 1_000);
        assert!(!mc.has_miss("tech_sqlite", "foo", 2_000));
        // Clear works
        mc.put_miss("oxford", "xyz", 1_000);
        assert!(mc.has_miss("oxford", "xyz", 2_000));
        mc.clear();
        assert!(!mc.has_miss("oxford", "xyz", 2_000));
    }

    #[test]
    fn test_text_ops_and_ai_cache_fields() {
        // clean_ai_response
        let cleaned = text_ops::clean_ai_response(
            "<think>internal reasoning</think>\n```text\n## Title\n**Arti:** sandi\n\n\n\nContoh: AES\n```"
        );
        assert_eq!(cleaned, "Title\nArti: sandi\n\nContoh: AES");

        let long_in = "a".repeat(950);
        let trunc = text_ops::clean_ai_response(&long_in);
        assert!(trunc.ends_with('…'));
        assert!(trunc.chars().count() <= 898);

        // is_close_headword_match
        assert!(text_ops::is_close_headword_match("ciphers", "cipher"));
        assert!(text_ops::is_close_headword_match("zero day", "zero-day"));
        assert!(text_ops::is_close_headword_match("incorporating", "incorporate"));
        assert!(!text_ops::is_close_headword_match("ciphers", "encryption"));

        // parse_translation_response (all 5 providers)
        let c5 = text_ops::parse_translation_response(&text_ops::ParseTranslationRequest {
            provider: "clients5".into(),
            raw_json: r#"[["menggabungkan","en"]]"#.into(),
            source_lang: Some("auto".into()),
        }).unwrap();
        assert_eq!(c5.translation, "menggabungkan");
        assert_eq!(c5.src_lang, "en");

        let gtx = text_ops::parse_translation_response(&text_ops::ParseTranslationRequest {
            provider: "gtx".into(),
            raw_json: r#"{"sentences":[{"trans":"sandi"}],"src":"en"}"#.into(),
            source_lang: None,
        }).unwrap();
        assert_eq!(gtx.translation, "sandi");

        let mm = text_ops::parse_translation_response(&text_ops::ParseTranslationRequest {
            provider: "mymemory".into(),
            raw_json: r#"{"responseStatus":200,"responseData":{"translatedText":"halo"}}"#.into(),
            source_lang: Some("en".into()),
        }).unwrap();
        assert_eq!(mm.translation, "halo");
        assert!(text_ops::parse_translation_response(&text_ops::ParseTranslationRequest {
            provider: "mymemory".into(),
            raw_json: r#"{"responseStatus":429,"responseData":{"translatedText":"limit"}}"#.into(),
            source_lang: Some("en".into()),
        }).is_none());

        let dl = text_ops::parse_translation_response(&text_ops::ParseTranslationRequest {
            provider: "deepl_free".into(),
            raw_json: r#"{"translations":[{"detected_source_language":"EN","text":"menggabungkan"}]}"#.into(),
            source_lang: None,
        }).unwrap();
        assert_eq!(dl.src_lang, "en");
        assert_eq!(dl.translation, "menggabungkan");

        let lt = text_ops::parse_translation_response(&text_ops::ParseTranslationRequest {
            provider: "libretranslate".into(),
            raw_json: r#"{"translatedText":"enkripsi","detectedLanguage":{"language":"en"}}"#.into(),
            source_lang: None,
        }).unwrap();
        assert_eq!(lt.translation, "enkripsi");

        // CacheEntry explanation + model round-trip
        let mut cache = LruCache::new();
        cache.put(
            "ai_explain",
            "cipher",
            "groq:id",
            CacheEntry {
                translation: None,
                explanation: Some("Arti: algoritma sandi".into()),
                src_lang: Some("id".into()),
                dictionary: None,
                provider: Some("Groq".into()),
                model: Some("openai/gpt-oss-20b".into()),
                timestamp_ms: 10_000,
            },
            None,
        );
        let (hit, _) = cache.get("ai_explain", "cipher", "groq:id", 11_000, false).unwrap();
        assert_eq!(hit.explanation.as_deref(), Some("Arti: algoritma sandi"));
        assert_eq!(hit.model.as_deref(), Some("openai/gpt-oss-20b"));
    }
}
