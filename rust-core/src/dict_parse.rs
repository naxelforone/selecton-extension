use crate::cache::{DictMeaning, DictionaryPayload};
use crate::html::{extract_id_wiktionary_defs, strip_html};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseDictRequest {
    pub provider: String,
    pub word: String,
    pub raw_json: String,
    #[serde(default)]
    pub prefer_id_section: bool,
    #[serde(default)]
    pub lang: String,
    #[serde(default)]
    pub source_name: String,
    #[serde(default)]
    pub json_path: String,
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            let hex = b"0123456789ABCDEF";
            out.push(hex[(b >> 4) as usize] as char);
            out.push(hex[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn clean_opt_str(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn get_by_dot_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut cur = root;
    for part in path.split('.').map(str::trim).filter(|p| !p.is_empty()) {
        match cur {
            Value::Object(map) => cur = map.get(part)?,
            Value::Array(arr) => {
                let idx = part.parse::<usize>().ok()?;
                cur = arr.get(idx)?;
            }
            _ => return None,
        }
    }
    Some(cur)
}

fn push_unique(vec: &mut Vec<String>, s: String, limit: usize) {
    if vec.len() < limit && !s.is_empty() && !vec.iter().any(|x| x == &s) {
        vec.push(s);
    }
}

fn parse_oxford(json: &Value, fallback_word: &str) -> Option<DictionaryPayload> {
    let defs_arr = json.get("definitions")?.as_array()?;
    if defs_arr.is_empty() {
        return None;
    }

    let mut headword = fallback_word.trim().to_string();
    if let Some(bf) = clean_opt_str(defs_arr[0].get("base_form")) {
        headword = bf;
    }

    let mut category: Option<String> = None;
    let mut example: Option<String> = None;
    let mut meanings = Vec::new();

    for item in defs_arr.iter().take(2) {
        let Some(entries) = item.get("entry").and_then(Value::as_array) else {
            continue;
        };
        let pos = clean_opt_str(item.get("pos")).unwrap_or_default();
        let mut defs = Vec::new();
        for entry in entries.iter().take(2) {
            if let Some(g) = clean_opt_str(entry.get("gloss")) {
                defs.push(g);
            }
            if category.is_none() {
                category = entry
                    .get("label_info")
                    .and_then(|li| li.get("subject"))
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
            if example.is_none() {
                example = clean_opt_str(entry.get("example"));
            }
        }
        if !defs.is_empty() {
            meanings.push(DictMeaning {
                part_of_speech: pos,
                definitions: defs,
                synonyms: Vec::new(),
            });
        }
    }

    if meanings.is_empty() {
        return None;
    }

    let phonetic = json
        .get("sentences")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|s| clean_opt_str(s.get("src_translit")));

    let mut synonyms = Vec::new();
    if let Some(synsets) = json.get("synsets").and_then(Value::as_array) {
        'outer: for grp in synsets {
            if let Some(entries) = grp.get("entry").and_then(Value::as_array) {
                for ent in entries {
                    if let Some(syns) = ent.get("synonym").and_then(Value::as_array) {
                        for syn in syns {
                            if let Some(s) = syn.as_str() {
                                push_unique(&mut synonyms, s.trim().to_string(), 5);
                                if synonyms.len() >= 5 {
                                    break 'outer;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Some(DictionaryPayload {
        word: headword,
        phonetic,
        audio_url: None,
        meanings,
        synonyms,
        source: Some("Oxford Languages".to_string()),
        source_url: None,
        category,
        id_gloss: None,
        example,
    })
}

fn parse_free_dict(json: &Value, fallback_word: &str, source_name: &str) -> Option<DictionaryPayload> {
    let item = json.as_array()?.first()?;
    let mut phonetic = clean_opt_str(item.get("phonetic"));
    let mut audio_url = None;
    if let Some(ph_arr) = item.get("phonetics").and_then(Value::as_array) {
        for p in ph_arr {
            if phonetic.is_none() {
                phonetic = clean_opt_str(p.get("text"));
            }
            if audio_url.is_none() {
                audio_url = clean_opt_str(p.get("audio"));
            }
        }
    }

    let mut meanings = Vec::new();
    let mut all_synonyms = Vec::new();
    let mut example = None;

    if let Some(m_arr) = item.get("meanings").and_then(Value::as_array) {
        for m in m_arr.iter().take(3) {
            let mut defs = Vec::new();
            if let Some(d_arr) = m.get("definitions").and_then(Value::as_array) {
                for d in d_arr.iter().take(2) {
                    if let Some(dt) = clean_opt_str(d.get("definition")) {
                        defs.push(dt);
                    }
                    if example.is_none() {
                        example = clean_opt_str(d.get("example"));
                    }
                }
            }
            let mut m_syns = Vec::new();
            if let Some(s_arr) = m.get("synonyms").and_then(Value::as_array) {
                for s in s_arr.iter().take(5) {
                    if let Some(st) = s.as_str() {
                        let t = st.trim().to_string();
                        if !t.is_empty() {
                            m_syns.push(t.clone());
                            push_unique(&mut all_synonyms, t, 6);
                        }
                    }
                }
            }
            if !defs.is_empty() {
                meanings.push(DictMeaning {
                    part_of_speech: clean_opt_str(m.get("partOfSpeech")).unwrap_or_default(),
                    definitions: defs,
                    synonyms: m_syns,
                });
            }
        }
    }

    if meanings.is_empty() {
        return None;
    }

    let source_url = item
        .get("sourceUrls")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .map(String::from);

    Some(DictionaryPayload {
        word: clean_opt_str(item.get("word")).unwrap_or_else(|| fallback_word.trim().to_string()),
        phonetic,
        audio_url,
        meanings,
        synonyms: all_synonyms,
        source: Some(source_name.to_string()),
        source_url,
        category: None,
        id_gloss: None,
        example,
    })
}

fn parse_id_wiktionary(json: &Value, fallback_word: &str) -> Option<DictionaryPayload> {
    let page = json.get("query")?.get("pages")?.as_array()?.first()?;
    if page.get("missing").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    let extract = page.get("extract")?.as_str()?;
    let defs = extract_id_wiktionary_defs(extract);
    if defs.is_empty() {
        return None;
    }
    let clean_word = fallback_word.trim().to_lowercase();
    Some(DictionaryPayload {
        word: clean_opt_str(page.get("title")).unwrap_or_else(|| fallback_word.trim().to_string()),
        phonetic: None,
        audio_url: None,
        meanings: vec![DictMeaning {
            part_of_speech: "Bahasa Indonesia".to_string(),
            definitions: defs,
            synonyms: Vec::new(),
        }],
        synonyms: Vec::new(),
        source: Some("Wiktionary ID (KBBI)".to_string()),
        source_url: Some(format!("https://id.wiktionary.org/wiki/{}", percent_encode(&clean_word))),
        category: None,
        id_gloss: None,
        example: None,
    })
}

fn parse_wiktionary(json: &Value, fallback_word: &str, lang: &str, prefer_id: bool) -> Option<DictionaryPayload> {
    let map = json.as_object()?;
    let clean_lang = if lang.trim().is_empty() { "en" } else { lang.trim() };
    let id_sec = map.get("id").and_then(Value::as_array).filter(|a| !a.is_empty());
    let used_id = prefer_id && id_sec.is_some();

    let entries = if used_id {
        id_sec
    } else {
        map.get(clean_lang)
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .or_else(|| map.get("en").and_then(Value::as_array).filter(|a| !a.is_empty()))
            .or(id_sec)
            .or_else(|| map.values().find_map(|v| v.as_array().filter(|a| !a.is_empty())))
    }?;

    let mut meanings = Vec::new();
    for entry in entries.iter().take(3) {
        let mut defs = Vec::new();
        if let Some(d_arr) = entry.get("definitions").and_then(Value::as_array) {
            for d in d_arr.iter().take(2) {
                if let Some(raw_def) = d.get("definition").and_then(Value::as_str) {
                    let cleaned = strip_html(raw_def);
                    if !cleaned.is_empty() {
                        defs.push(cleaned);
                    }
                }
            }
        }
        if !defs.is_empty() {
            meanings.push(DictMeaning {
                part_of_speech: clean_opt_str(entry.get("partOfSpeech")).unwrap_or_default(),
                definitions: defs,
                synonyms: Vec::new(),
            });
        }
    }

    if meanings.is_empty() {
        return None;
    }

    Some(DictionaryPayload {
        word: fallback_word.trim().to_string(),
        phonetic: None,
        audio_url: None,
        meanings,
        synonyms: Vec::new(),
        source: Some(if used_id {
            "Wiktionary (ID)".to_string()
        } else {
            format!("Wiktionary · {}", clean_lang)
        }),
        source_url: Some(format!(
            "https://{}.wiktionary.org/wiki/{}",
            clean_lang,
            percent_encode(fallback_word.trim())
        )),
        category: None,
        id_gloss: None,
        example: None,
    })
}

fn parse_wikipedia(json: &Value, fallback_word: &str, lang: &str) -> Option<DictionaryPayload> {
    let page = json.get("query")?.get("pages")?.as_array()?.first()?;
    let extract = page.get("extract")?.as_str()?;
    let cleaned = extract.replace("\n\n\n", "\n\n").trim().to_string();
    if cleaned.is_empty() {
        return None;
    }
    let clean_lang = if lang.trim().is_empty() { "en" } else { lang.trim() };
    let source_url = page
        .get("pageid")
        .and_then(Value::as_u64)
        .map(|id| format!("https://{}.wikipedia.org/?curid={}", clean_lang, id));

    Some(DictionaryPayload {
        word: clean_opt_str(page.get("title")).unwrap_or_else(|| fallback_word.trim().to_string()),
        phonetic: None,
        audio_url: None,
        meanings: vec![DictMeaning {
            part_of_speech: String::new(),
            definitions: vec![cleaned],
            synonyms: Vec::new(),
        }],
        synonyms: Vec::new(),
        source: Some(format!("Wikipedia · {}", clean_lang)),
        source_url,
        category: None,
        id_gloss: None,
        example: None,
    })
}

fn parse_custom(json: &Value, fallback_word: &str, source_name: &str, json_path: &str) -> Option<DictionaryPayload> {
    let source = if source_name.trim().is_empty() {
        "Custom Dictionary".to_string()
    } else {
        source_name.trim().to_string()
    };
    let headword = clean_opt_str(json.get("word"))
        .or_else(|| json.as_array().and_then(|a| a.first()).and_then(|v| clean_opt_str(v.get("word"))))
        .unwrap_or_else(|| fallback_word.trim().to_string());

    // 1. Explicit dot-path
    if !json_path.trim().is_empty() {
        if let Some(val) = get_by_dot_path(json, json_path) {
            let defs: Vec<String> = if let Some(arr) = val.as_array() {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(collapse_ws)
                    .filter(|s| !s.is_empty())
                    .take(2)
                    .collect()
            } else if let Some(s) = val.as_str() {
                let c = collapse_ws(s);
                if c.is_empty() { Vec::new() } else { vec![c] }
            } else {
                Vec::new()
            };
            if !defs.is_empty() {
                return Some(DictionaryPayload {
                    word: headword,
                    phonetic: None,
                    audio_url: None,
                    meanings: vec![DictMeaning { part_of_speech: String::new(), definitions: defs, synonyms: Vec::new() }],
                    synonyms: Vec::new(),
                    source: Some(source),
                    source_url: None,
                    category: None,
                    id_gloss: None,
                    example: None,
                });
            }
        }
    }

    // 2. Oxford Official API v2
    if let Some(results) = json.get("results").and_then(Value::as_array) {
        let mut meanings = Vec::new();
        let mut phonetic = None;
        let mut audio_url = None;
        let mut example = None;
        let res_word = results
            .first()
            .and_then(|r| clean_opt_str(r.get("word")).or_else(|| clean_opt_str(r.get("id"))))
            .unwrap_or_else(|| headword.clone());

        for res in results.iter().take(2) {
            if let Some(lex_arr) = res.get("lexicalEntries").and_then(Value::as_array) {
                for lex in lex_arr.iter().take(2) {
                    let pos = lex
                        .get("lexicalCategory")
                        .and_then(|c| clean_opt_str(c.get("text")).or_else(|| clean_opt_str(c.get("id"))))
                        .unwrap_or_default()
                        .to_lowercase();
                    let mut defs = Vec::new();
                    if let Some(entries) = lex.get("entries").and_then(Value::as_array) {
                        for ent in entries {
                            if phonetic.is_none() {
                                if let Some(prs) = ent.get("pronunciations").and_then(Value::as_array) {
                                    for pr in prs {
                                        if phonetic.is_none() {
                                            phonetic = clean_opt_str(pr.get("phoneticSpelling"));
                                        }
                                        if audio_url.is_none() {
                                            audio_url = clean_opt_str(pr.get("audioFile"));
                                        }
                                    }
                                }
                            }
                            if let Some(senses) = ent.get("senses").and_then(Value::as_array) {
                                for sense in senses {
                                    if let Some(sd) = sense.get("definitions").and_then(Value::as_array) {
                                        for d in sd {
                                            if let Some(s) = d.as_str() {
                                                let c = collapse_ws(s);
                                                if !c.is_empty() && defs.len() < 2 {
                                                    defs.push(c);
                                                }
                                            }
                                        }
                                    }
                                    if example.is_none() {
                                        example = sense
                                            .get("examples")
                                            .and_then(Value::as_array)
                                            .and_then(|a| a.first())
                                            .and_then(|e| clean_opt_str(e.get("text")));
                                    }
                                    if defs.len() >= 2 {
                                        break;
                                    }
                                }
                            }
                            if defs.len() >= 2 {
                                break;
                            }
                        }
                    }
                    if !defs.is_empty() {
                        meanings.push(DictMeaning { part_of_speech: pos, definitions: defs, synonyms: Vec::new() });
                    }
                    if meanings.len() >= 2 {
                        break;
                    }
                }
            }
            if meanings.len() >= 2 {
                break;
            }
        }
        if !meanings.is_empty() {
            return Some(DictionaryPayload {
                word: res_word,
                phonetic,
                audio_url,
                meanings,
                synonyms: Vec::new(),
                source: Some(source),
                source_url: None,
                category: None,
                id_gloss: None,
                example,
            });
        }
    }

    // 3. FreeDictionaryAPI.com v1
    if let Some(entries) = json.get("entries").and_then(Value::as_array) {
        let mut meanings = Vec::new();
        let mut phonetic = None;
        let mut example = None;
        let mut synonyms = Vec::new();
        for ent in entries.iter().take(2) {
            if phonetic.is_none() {
                phonetic = ent
                    .get("pronunciations")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(|p| clean_opt_str(p.get("text")));
            }
            let mut defs = Vec::new();
            if let Some(senses) = ent.get("senses").and_then(Value::as_array) {
                for s in senses {
                    if let Some(dt) = clean_opt_str(s.get("definition")) {
                        if defs.len() < 2 {
                            defs.push(collapse_ws(&dt));
                        }
                    }
                    if example.is_none() {
                        example = s
                            .get("examples")
                            .and_then(Value::as_array)
                            .and_then(|a| a.first())
                            .and_then(Value::as_str)
                            .map(collapse_ws)
                            .filter(|x| !x.is_empty());
                    }
                    if let Some(syns) = s.get("synonyms").and_then(Value::as_array) {
                        for syn in syns {
                            if let Some(st) = syn.as_str() {
                                push_unique(&mut synonyms, st.trim().to_string(), 5);
                            }
                        }
                    }
                    if defs.len() >= 2 {
                        break;
                    }
                }
            }
            if !defs.is_empty() {
                meanings.push(DictMeaning {
                    part_of_speech: clean_opt_str(ent.get("partOfSpeech")).unwrap_or_default(),
                    definitions: defs,
                    synonyms: Vec::new(),
                });
            }
        }
        if !meanings.is_empty() {
            return Some(DictionaryPayload {
                word: headword,
                phonetic,
                audio_url: None,
                meanings,
                synonyms,
                source: Some(source),
                source_url: None,
                category: None,
                id_gloss: None,
                example,
            });
        }
    }

    // 4. Free Dictionary API v2 array format
    if let Some(parsed) = parse_free_dict(json, fallback_word, &source) {
        return Some(parsed);
    }

    // 5. Merriam-Webster Collegiate API
    if let Some(item) = json.as_array().and_then(|a| a.first()) {
        if let Some(shortdef) = item.get("shortdef").and_then(Value::as_array) {
            let defs: Vec<String> = shortdef
                .iter()
                .filter_map(Value::as_str)
                .map(collapse_ws)
                .filter(|s| !s.is_empty())
                .take(2)
                .collect();
            if !defs.is_empty() {
                let phonetic = item
                    .get("hwi")
                    .and_then(|h| h.get("prs"))
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(|p| clean_opt_str(p.get("mw")));
                let mw_word = item
                    .get("meta")
                    .and_then(|m| clean_opt_str(m.get("id")))
                    .map(|id| id.split(':').next().unwrap_or(&id).to_string())
                    .unwrap_or(headword);
                return Some(DictionaryPayload {
                    word: mw_word,
                    phonetic,
                    audio_url: None,
                    meanings: vec![DictMeaning {
                        part_of_speech: clean_opt_str(item.get("fl")).unwrap_or_default(),
                        definitions: defs,
                        synonyms: Vec::new(),
                    }],
                    synonyms: Vec::new(),
                    source: Some(source),
                    source_url: None,
                    category: None,
                    id_gloss: None,
                    example: None,
                });
            }
        }
    }

    // 6. API Ninjas / generic flat JSON
    if let Some(def_str) = clean_opt_str(json.get("definition")) {
        let mut defs: Vec<String> = def_str
            .split('\n')
            .map(|s| s.trim().to_string())
            .filter(|s| s.len() >= 3)
            .take(2)
            .collect();
        if defs.is_empty() {
            defs.push(def_str.chars().take(320).collect());
        }
        return Some(DictionaryPayload {
            word: headword,
            phonetic: None,
            audio_url: None,
            meanings: vec![DictMeaning { part_of_speech: String::new(), definitions: defs, synonyms: Vec::new() }],
            synonyms: Vec::new(),
            source: Some(source),
            source_url: None,
            category: None,
            id_gloss: None,
            example: None,
        });
    }
    if let Some(arr) = json.get("definitions").and_then(Value::as_array) {
        let defs: Vec<String> = arr
            .iter()
            .filter_map(|v| {
                v.as_str().map(collapse_ws).or_else(|| {
                    clean_opt_str(v.get("definition"))
                        .or_else(|| clean_opt_str(v.get("gloss")))
                        .or_else(|| clean_opt_str(v.get("text")))
                        .map(|s| collapse_ws(&s))
                })
            })
            .filter(|s| !s.is_empty())
            .take(2)
            .collect();
        if !defs.is_empty() {
            return Some(DictionaryPayload {
                word: headword,
                phonetic: None,
                audio_url: None,
                meanings: vec![DictMeaning { part_of_speech: String::new(), definitions: defs, synonyms: Vec::new() }],
                synonyms: Vec::new(),
                source: Some(source),
                source_url: None,
                category: None,
                id_gloss: None,
                example: None,
            });
        }
    }

    None
}

pub fn parse_dict_response(req: &ParseDictRequest) -> Option<DictionaryPayload> {
    let json: Value = serde_json::from_str(&req.raw_json).ok()?;
    match req.provider.trim() {
        "oxford" => parse_oxford(&json, &req.word),
        "free_dict" => parse_free_dict(&json, &req.word, "Free Dictionary"),
        "id_wiktionary" => parse_id_wiktionary(&json, &req.word),
        "wiktionary" => parse_wiktionary(&json, &req.word, &req.lang, req.prefer_id_section),
        "wikipedia" => parse_wikipedia(&json, &req.word, &req.lang),
        _ => parse_custom(&json, &req.word, &req.source_name, &req.json_path),
    }
}
