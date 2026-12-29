export const DEFAULT_DICTIONARY_PROVIDERS = [
  { id: 'tech_sqlite', name: 'Technical Dictionary (SQLite)', type: 'builtin', enabled: true },
  { id: 'oxford', name: 'Oxford Languages', type: 'builtin', enabled: true },
  { id: 'kbbi', name: 'KBBI (Wiktionary ID)', type: 'builtin', enabled: true },
  { id: 'free_dict', name: 'Free Dictionary API', type: 'builtin', enabled: true },
  { id: 'wiktionary', name: 'Wiktionary (EN)', type: 'builtin', enabled: true },
  { id: 'wikipedia', name: 'Wikipedia', type: 'builtin', enabled: true },
];

const BUILTIN_IDS = new Set(DEFAULT_DICTIONARY_PROVIDERS.map((p) => p.id));

export function normalizeProvidersList(rawProviders) {
  const list = Array.isArray(rawProviders) ? rawProviders : [];
  const seen = new Set();
  const out = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    if (BUILTIN_IDS.has(id)) {
      const def = DEFAULT_DICTIONARY_PROVIDERS.find((p) => p.id === id);
      out.push({
        id,
        name: String(item.name || def.name).trim() || def.name,
        type: 'builtin',
        enabled: item.enabled !== false,
      });
    } else {
      const url = String(item.url || '').trim();
      if (!url) continue;
      out.push({
        id,
        name: String(item.name || 'Custom Dictionary').trim() || 'Custom Dictionary',
        type: String(item.type || 'custom_json').trim() || 'custom_json',
        url,
        appId: String(item.appId || '').trim(),
        apiKey: String(item.apiKey || '').trim(),
        jsonPath: String(item.jsonPath || '').trim(),
        enabled: item.enabled !== false,
      });
    }
  }

  // Merge any missing built-in providers (e.g. after upgrading from an older version)
  for (const def of DEFAULT_DICTIONARY_PROVIDERS) {
    if (!seen.has(def.id)) {
      out.push({ ...def });
    }
  }

  return out;
}

export function resolveProviderOrder(
  rawProviders,
  { isLikelyIndonesian = false, techDictionaryEnabled = true, isEligibleForTech = true } = {}
) {
  const normalized = normalizeProvidersList(rawProviders);
  let ordered = normalized.filter((p) => {
    if (p.enabled === false) return false;
    if (p.id === 'tech_sqlite' && (!techDictionaryEnabled || !isEligibleForTech)) return false;
    return true;
  });

  // For clearly Indonesian words, promote KBBI right after local SQLite so English-only dicts don't hijack it
  if (isLikelyIndonesian) {
    const kbbiIdx = ordered.findIndex((p) => p.id === 'kbbi');
    if (kbbiIdx > -1) {
      const [kbbi] = ordered.splice(kbbiIdx, 1);
      const insertAt = ordered[0] && ordered[0].id === 'tech_sqlite' ? 1 : 0;
      ordered.splice(insertAt, 0, kbbi);
    }
  }

  return ordered;
}

export function getProviderOrderSignature(providers) {
  return (providers || [])
    .filter((p) => p.id !== 'tech_sqlite')
    .map((p) => p.id)
    .join(',');
}

export function parseOxfordLanguagesResponse(json, fallbackWord = '') {
  if (!json || typeof json !== 'object') return null;
  const defsArray = Array.isArray(json.definitions) ? json.definitions : [];
  if (defsArray.length === 0) return null;

  let headword = String(fallbackWord || '').trim();
  let category = null;
  let example = null;
  const meanings = [];

  for (const item of defsArray.slice(0, 2)) {
    if (!item || !Array.isArray(item.entry)) continue;
    if (!headword && item.base_form) headword = String(item.base_form).trim();
    const pos = String(item.pos || '').trim();
    const defs = [];

    for (const entry of item.entry.slice(0, 2)) {
      if (!entry || typeof entry.gloss !== 'string') continue;
      const gloss = entry.gloss.trim();
      if (!gloss) continue;
      defs.push(gloss);

      if (!category) {
        const subject = entry.label_info && Array.isArray(entry.label_info.subject)
          ? entry.label_info.subject[0]
          : null;
        if (subject) category = String(subject).trim();
      }
      if (!example && typeof entry.example === 'string' && entry.example.trim()) {
        example = entry.example.trim();
      }
    }

    if (defs.length > 0) {
      meanings.push({
        partOfSpeech: pos,
        definitions: defs,
        synonyms: [],
      });
    }
  }

  if (meanings.length === 0) return null;

  const phonetic =
    json.sentences &&
    Array.isArray(json.sentences) &&
    json.sentences[0] &&
    typeof json.sentences[0].src_translit === 'string' &&
    json.sentences[0].src_translit.trim()
      ? json.sentences[0].src_translit.trim()
      : null;

  const synSet = new Set();
  if (Array.isArray(json.synsets)) {
    for (const synGroup of json.synsets) {
      if (!synGroup || !Array.isArray(synGroup.entry)) continue;
      for (const e of synGroup.entry) {
        if (!e || !Array.isArray(e.synonym)) continue;
        for (const s of e.synonym) {
          if (typeof s === 'string' && s.trim()) {
            synSet.add(s.trim());
            if (synSet.size >= 5) break;
          }
        }
        if (synSet.size >= 5) break;
      }
      if (synSet.size >= 5) break;
    }
  }

  return {
    word: (defsArray[0] && defsArray[0].base_form) ? String(defsArray[0].base_form).trim() : headword,
    phonetic,
    audioUrl: null,
    meanings,
    synonyms: Array.from(synSet).slice(0, 5),
    source: 'Oxford Languages',
    sourceUrl: null,
    category,
    example,
    idGloss: null,
  };
}

function getByDotPath(obj, dotPath) {
  const parts = String(dotPath || '')
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

function cleanDefinitionText(val) {
  if (typeof val === 'string') return val.replace(/\s+/g, ' ').trim();
  return '';
}

export function parseCustomProviderResponse(json, provider = {}, fallbackWord = '') {
  if (!json || (typeof json !== 'object' && !Array.isArray(json))) return null;
  const source = String(provider.name || 'Custom Dictionary').trim() || 'Custom Dictionary';
  const word = String(
    (!Array.isArray(json) && json.word) ||
      (Array.isArray(json) && json[0] && json[0].word) ||
      fallbackWord ||
      ''
  ).trim();

  // 1. Explicit dot-path if configured
  if (provider.jsonPath && String(provider.jsonPath).trim()) {
    const val = getByDotPath(json, provider.jsonPath);
    const defs = Array.isArray(val)
      ? val.map(cleanDefinitionText).filter(Boolean).slice(0, 2)
      : [cleanDefinitionText(val)].filter(Boolean);
    if (defs.length > 0) {
      return {
        word,
        phonetic: null,
        audioUrl: null,
        meanings: [{ partOfSpeech: '', definitions: defs, synonyms: [] }],
        synonyms: [],
        source,
        sourceUrl: null,
      };
    }
  }

  // 2. Oxford Official API v2
  if (!Array.isArray(json) && Array.isArray(json.results)) {
    const meanings = [];
    let phonetic = null;
    let audioUrl = null;
    let example = null;
    const headword = (json.results[0] && (json.results[0].word || json.results[0].id)) || word;
    for (const res of json.results.slice(0, 2)) {
      const lexEntries = Array.isArray(res.lexicalEntries) ? res.lexicalEntries : [];
      for (const lex of lexEntries.slice(0, 2)) {
        const pos = (lex.lexicalCategory && (lex.lexicalCategory.text || lex.lexicalCategory.id)) || '';
        const defs = [];
        for (const ent of Array.isArray(lex.entries) ? lex.entries : []) {
          if (!phonetic && Array.isArray(ent.pronunciations)) {
            const p = ent.pronunciations.find((pr) => pr && (pr.phoneticSpelling || pr.audioFile));
            if (p) {
              phonetic = p.phoneticSpelling || null;
              audioUrl = audioUrl || p.audioFile || null;
            }
          }
          for (const sense of Array.isArray(ent.senses) ? ent.senses : []) {
            if (Array.isArray(sense.definitions)) {
              for (const d of sense.definitions) {
                const cd = cleanDefinitionText(d);
                if (cd) defs.push(cd);
                if (defs.length >= 2) break;
              }
            }
            if (!example && Array.isArray(sense.examples) && sense.examples[0] && sense.examples[0].text) {
              example = cleanDefinitionText(sense.examples[0].text);
            }
            if (defs.length >= 2) break;
          }
          if (defs.length >= 2) break;
        }
        if (defs.length > 0) {
          meanings.push({ partOfSpeech: String(pos).toLowerCase(), definitions: defs, synonyms: [] });
        }
        if (meanings.length >= 2) break;
      }
      if (meanings.length >= 2) break;
    }
    if (meanings.length > 0) {
      return { word: String(headword || word), phonetic, audioUrl, meanings, synonyms: [], source, sourceUrl: null, example };
    }
  }

  // 3. FreeDictionaryAPI.com v1
  if (!Array.isArray(json) && Array.isArray(json.entries)) {
    const meanings = [];
    let phonetic = null;
    let example = null;
    const synSet = new Set();
    for (const ent of json.entries.slice(0, 2)) {
      if (!phonetic && Array.isArray(ent.pronunciations) && ent.pronunciations[0] && ent.pronunciations[0].text) {
        phonetic = String(ent.pronunciations[0].text).trim();
      }
      const defs = [];
      for (const s of Array.isArray(ent.senses) ? ent.senses : []) {
        const d = cleanDefinitionText(s && s.definition);
        if (d) defs.push(d);
        if (!example && s && Array.isArray(s.examples) && s.examples[0]) {
          example = cleanDefinitionText(s.examples[0]);
        }
        if (s && Array.isArray(s.synonyms)) {
          s.synonyms.forEach((syn) => {
            if (typeof syn === 'string' && syn.trim()) synSet.add(syn.trim());
          });
        }
        if (defs.length >= 2) break;
      }
      if (defs.length > 0) {
        meanings.push({
          partOfSpeech: String(ent.partOfSpeech || '').trim(),
          definitions: defs,
          synonyms: [],
        });
      }
    }
    if (meanings.length > 0) {
      return {
        word,
        phonetic,
        audioUrl: null,
        meanings,
        synonyms: Array.from(synSet).slice(0, 5),
        source,
        sourceUrl: null,
        example,
      };
    }
  }

  // 4. Free Dictionary API v2 (dictionaryapi.dev array format)
  if (Array.isArray(json) && json[0] && Array.isArray(json[0].meanings)) {
    const item = json[0];
    let phonetic = item.phonetic || null;
    let audioUrl = null;
    if (Array.isArray(item.phonetics)) {
      for (const p of item.phonetics) {
        if (!phonetic && p && p.text) phonetic = p.text;
        if (!audioUrl && p && p.audio) audioUrl = p.audio;
      }
    }
    const meanings = [];
    const synSet = new Set();
    let example = null;
    for (const m of item.meanings.slice(0, 2)) {
      const defs = [];
      for (const d of (m.definitions || []).slice(0, 2)) {
        const cd = cleanDefinitionText(d && d.definition);
        if (cd) defs.push(cd);
        if (!example && d && d.example) example = cleanDefinitionText(d.example);
      }
      (m.synonyms || []).slice(0, 5).forEach((s) => synSet.add(s));
      if (defs.length > 0) {
        meanings.push({ partOfSpeech: m.partOfSpeech || '', definitions: defs, synonyms: [] });
      }
    }
    if (meanings.length > 0) {
      return {
        word: item.word || word,
        phonetic,
        audioUrl,
        meanings,
        synonyms: Array.from(synSet).slice(0, 5),
        source,
        sourceUrl: (item.sourceUrls && item.sourceUrls[0]) || null,
        example,
      };
    }
  }

  // 5. Merriam-Webster Collegiate API
  if (Array.isArray(json) && json[0] && typeof json[0] === 'object' && Array.isArray(json[0].shortdef)) {
    const item = json[0];
    const defs = item.shortdef.map(cleanDefinitionText).filter(Boolean).slice(0, 2);
    if (defs.length > 0) {
      const phonetic =
        item.hwi && Array.isArray(item.hwi.prs) && item.hwi.prs[0] && item.hwi.prs[0].mw
          ? String(item.hwi.prs[0].mw)
          : null;
      return {
        word: (item.meta && item.meta.id ? String(item.meta.id).split(':')[0] : word) || word,
        phonetic,
        audioUrl: null,
        meanings: [{ partOfSpeech: String(item.fl || '').trim(), definitions: defs, synonyms: [] }],
        synonyms: [],
        source,
        sourceUrl: null,
      };
    }
  }

  // 6. API Ninjas / generic flat JSON ({ definition } or { definitions: [...] })
  if (!Array.isArray(json)) {
    if (typeof json.definition === 'string' && json.definition.trim()) {
      const raw = json.definition.trim();
      const lines = raw
        .split(/\n+|\s*\d+\.\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 3)
        .slice(0, 2);
      const defs = lines.length > 0 ? lines : [raw.slice(0, 320)];
      return {
        word: json.word ? String(json.word) : word,
        phonetic: null,
        audioUrl: null,
        meanings: [{ partOfSpeech: '', definitions: defs, synonyms: [] }],
        synonyms: [],
        source,
        sourceUrl: null,
      };
    }
    if (Array.isArray(json.definitions)) {
      const defs = json.definitions
        .map((d) => (typeof d === 'string' ? cleanDefinitionText(d) : cleanDefinitionText(d && (d.definition || d.gloss || d.text))))
        .filter(Boolean)
        .slice(0, 2);
      if (defs.length > 0) {
        return {
          word: json.word ? String(json.word) : word,
          phonetic: null,
          audioUrl: null,
          meanings: [{ partOfSpeech: '', definitions: defs, synonyms: [] }],
          synonyms: [],
          source,
          sourceUrl: null,
        };
      }
    }
  }

  return null;
}

export function buildCustomProviderRequest(provider, word) {
  const urlTemplate = String((provider && provider.url) || '').trim();
  if (!urlTemplate) {
    throw new Error('Custom provider URL is missing');
  }
  const encodedWord = encodeURIComponent(String(word || '').trim());
  const apiKey = String((provider && provider.apiKey) || '').trim();
  const appId = String((provider && provider.appId) || '').trim();
  const usedKeyInUrl = urlTemplate.includes('%k');

  const url = urlTemplate
    .replaceAll('%s', encodedWord)
    .replaceAll('%k', encodeURIComponent(apiKey));

  const headers = { Accept: 'application/json' };
  const type = String((provider && provider.type) || 'custom_json').trim();

  if (type === 'oxford_official') {
    if (appId) headers.app_id = appId;
    if (apiKey) headers.app_key = apiKey;
  } else if (type === 'api_ninjas') {
    if (apiKey) headers['X-Api-Key'] = apiKey;
  } else if (type === 'custom_json' && apiKey && !usedKeyInUrl) {
    if (/^bearer\s+/i.test(apiKey)) {
      headers.Authorization = apiKey;
    } else {
      headers['X-Api-Key'] = apiKey;
    }
  }

  return { url, headers };
}
