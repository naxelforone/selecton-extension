import {
  initWasm,
  wasmAnalyzeAndConvert,
  wasmCacheGet,
  wasmCachePut,
  wasmCacheStats,
  wasmCacheClear,
  wasmStripHtml,
  wasmExtractIdWiktionary,
} from '../background/wasm-bridge.js';
import {
  initTechDb,
  lookupTechTerm,
  getTechDbSummaryAndTerms,
  upsertTechTerm,
  deleteTechTerm,
  exportTechSqliteBytes,
  importTechSqliteBytes,
  resetTechDbToBuiltin,
} from '../background/tech-db.js';
import {
  DEFAULT_DICTIONARY_PROVIDERS,
  resolveProviderOrder,
  getProviderOrderSignature,
  parseOxfordLanguagesResponse,
  parseCustomProviderResponse,
  buildCustomProviderRequest,
} from '../background/dict-providers.js';

// Warm up WASM and SQLite dictionary lazily on startup (non-blocking)
initWasm().catch((e) => console.warn('SelectON WASM init warning:', e));
initTechDb().catch((e) => console.warn('SelectON SQLite DB init warning:', e));

function isEligibleTechQuery(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 64) return false;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 4;
}

// In-flight deduplication map: cacheKey -> Promise
const inFlightTranslations = new Map();
const inFlightDictionary = new Map();

// Circuit breaker for Google Translate `gtx` endpoint (429 rate limits)
let gtxCooldownUntil = 0;
const GTX_COOLDOWN_MS = 5 * 60 * 1000;

// Circuit breaker for local LLM endpoint when server isn't running
let localLlmCooldownUntil = 0;
const LOCAL_LLM_COOLDOWN_MS = 60 * 1000;

function stripEdgePunctuation(word) {
  return String(word || '')
    .trim()
    .replace(/^[.,!?;:"'()«»“”—–-]+|[.,!?;:"'()«»“”—–-]+$/g, '');
}

// Helper: fetch with AbortController timeout
async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4500) {
  const res = await fetchWithTimeout(url, options, timeoutMs);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function normalizeLang(lang) {
  if (!lang) return 'en';
  return String(lang).trim().toLowerCase().split(/[-_]/)[0] || 'en';
}

function cleanTargetLang(lang) {
  if (!lang) return 'en';
  const raw = String(lang).trim();
  // Preserve Chinese variants (zh-CN, zh-TW)
  if (/^zh[-_](cn|tw|hk|hans|hant)/i.test(raw)) {
    return raw.replace('_', '-');
  }
  return raw.split(/[-_]/)[0] || 'en';
}

/// Primary message listener
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.type) return false;

  switch (request.type) {
    case 'selecton-open-new-tab': {
      chrome.tabs.create({
        url: request.url,
        active: request.focused !== false,
        index: sender && sender.tab ? sender.tab.index + 1 : undefined,
      });
      sendResponse({ ok: true });
      return false;
    }

    case 'selecton-no-clipboard-permission-message': {
      displayNotification(
        'Clipboard access was not granted',
        'Could not paste to this field without clipboard access'
      );
      sendResponse({ ok: true });
      return false;
    }

    case 'check_currencies': {
      fetchCurrencyRates(request.debugMode, request.currenciesList);
      return false;
    }

    case 'background_fetch': {
      backgroundFetch(request.url, request.timeoutMs || 4500, sendResponse);
      return true;
    }

    case 'wasm_analyze': {
      wasmAnalyzeAndConvert(request.payload)
        .then((res) => sendResponse({ ok: true, data: res }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    case 'translate_fast': {
      handleTranslateFast(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err && err.message ? err.message : 'Translation failed',
          })
        );
      return true;
    }

    case 'dictionary_lookup': {
      handleDictionaryLookup(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err && err.message ? err.message : 'Dictionary lookup failed',
          })
        );
      return true;
    }

    case 'cache_stats': {
      wasmCacheStats()
        .then((res) => sendResponse({ ok: true, entries: res ? res.entries : 0 }))
        .catch(() => sendResponse({ ok: false, entries: 0 }));
      return true;
    }

    case 'cache_clear': {
      wasmCacheClear()
        .then(() => sendResponse({ ok: true, entries: 0 }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    case 'test_local_ai': {
      testLocalAiConnection(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, message: err.message }));
      return true;
    }

    case 'tech_db_query': {
      getTechDbSummaryAndTerms(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Query failed' }));
      return true;
    }

    case 'tech_db_upsert': {
      upsertTechTerm(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Save failed' }));
      return true;
    }

    case 'tech_db_delete': {
      const target = request.payload ? (request.payload.id ?? request.payload.term) : undefined;
      deleteTechTerm(target)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Delete failed' }));
      return true;
    }

    case 'tech_db_export': {
      exportTechSqliteBytes()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Export failed' }));
      return true;
    }

    case 'tech_db_import': {
      const p = request.payload || {};
      importTechSqliteBytes(p.bytes || [], p.mode || 'replace')
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Import failed' }));
      return true;
    }

    case 'tech_db_reset': {
      resetTechDbToBuiltin()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Reset failed' }));
      return true;
    }

    default:
      return false;
  }
});

/// Extension install / update notification (MV3 safe — uses chrome.tabs.create)
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('options/test-page.html') });
  } else if (details.reason === 'update' && !details.temporary) {
    let shouldShowNotification = true;
    const storageKey = 'showUpdateNotification';

    chrome.storage.local.get([storageKey], (val) => {
      if (val[storageKey] !== null && val[storageKey] !== undefined) {
        shouldShowNotification = val[storageKey];
      }

      if (shouldShowNotification) {
        const manifest = chrome.runtime.getManifest();
        displayNotification(
          chrome.i18n.getMessage('updateNotificationTitle', manifest.version) ||
            `SelectON updated to ${manifest.version}`,
          chrome.i18n.getMessage('updateNotificationMessage') ||
            'Rust/WASM engine and Brave optimizations active.',
          chrome.runtime.getURL('options/test-page.html')
        );
      }
    });
  }
});

function displayNotification(title, message, link, image) {
  chrome.notifications.create(
    {
      type: 'basic',
      iconUrl: image ?? './assets/icons/logo-new.png',
      title,
      message,
    },
    (notificationId) => {
      if (link) {
        chrome.notifications.onClicked.addListener(function handleClick(id) {
          if (id === notificationId) {
            chrome.tabs.create({ url: link, active: true });
            chrome.notifications.onClicked.removeListener(handleClick);
          }
        });
      }
    }
  );
}

async function backgroundFetch(url, timeoutMs, callback) {
  try {
    const data = await fetchJsonWithTimeout(url, {}, timeoutMs);
    callback(data);
  } catch (error) {
    callback(null);
  }
}

// =======================
// Fast Translation Engine
// =======================

async function translateViaClients5(text, sourceLang, targetLang, timeoutMs = 3500) {
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(text)}`;
  const json = await fetchJsonWithTimeout(url, {}, timeoutMs);

  let translation = '';
  let srcLang = '';
  if (Array.isArray(json)) {
    const first = json[0];
    if (Array.isArray(first)) {
      translation = first[0] || '';
      srcLang = first[1] || '';
    } else if (typeof first === 'string') {
      translation = json.join(' ');
    }
  }
  if (!translation) throw new Error('Empty clients5 translation');
  return { translation: String(translation).trim(), srcLang, provider: 'Google Translate' };
}

async function translateViaGtx(text, sourceLang, targetLang, timeoutMs = 3000) {
  if (Date.now() < gtxCooldownUntil) {
    throw new Error('gtx in 429 cooldown');
  }
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&dt=t&dt=bd&dj=1&q=${encodeURIComponent(text)}`;
  try {
    const json = await fetchJsonWithTimeout(url, {}, timeoutMs);
    let translation = '';
    if (json && Array.isArray(json.sentences)) {
      translation = json.sentences.map((s) => s.trans || '').join('');
    }
    if (!translation && json && json.dict && json.dict[0] && json.dict[0].terms) {
      translation = json.dict[0].terms[0];
    }
    if (!translation) throw new Error('Empty gtx translation');
    return {
      translation: String(translation).trim(),
      srcLang: json.src || '',
      provider: 'Google Translate',
    };
  } catch (err) {
    if (err && err.status === 429) {
      gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
    }
    throw err;
  }
}

async function translateViaMyMemory(text, sourceLang, targetLang, timeoutMs = 3800) {
  const sl = sourceLang === 'auto' ? 'en' : normalizeLang(sourceLang);
  const tl = cleanTargetLang(targetLang);
  if (sl === normalizeLang(tl)) throw new Error('Same source and target');
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
    text
  )}&langpair=${encodeURIComponent(`${sl}|${tl}`)}`;
  const json = await fetchJsonWithTimeout(url, {}, timeoutMs);
  const translated = json && json.responseData && json.responseData.translatedText;
  if (!translated || json.responseStatus === 429) {
    throw new Error('MyMemory empty or rate limited');
  }
  return {
    translation: String(translated).trim(),
    srcLang: sl,
    provider: 'MyMemory',
  };
}

async function translateOnlineChain(text, sourceLang, targetLang) {
  let result = null;
  // Primary: clients5 (fast & reliable)
  try {
    result = await translateViaClients5(text, sourceLang, targetLang, 3500);
  } catch (_) {}

  // Fallback 1: gtx (circuit-broken on 429)
  if (!result) {
    try {
      result = await translateViaGtx(text, sourceLang, targetLang, 2800);
    } catch (_) {}
  }

  // Fallback 2: MyMemory
  if (!result) {
    result = await translateViaMyMemory(text, sourceLang, targetLang, 3800);
  }

  // Auto id <-> en reverse translation:
  // Only switch to id->en if Google explicitly detected Indonesian, OR the reversed result is genuinely different from input.
  // This prevents English acronyms like "SaaS" from being falsely labeled "Google Translate (id→en) · id".
  const tlBase = normalizeLang(targetLang);
  const srcBase = normalizeLang(result && result.srcLang);
  const sameAsInput =
    result &&
    result.translation &&
    result.translation.replaceAll(' ', '').toLowerCase() === text.replaceAll(' ', '').toLowerCase();

  if (tlBase === 'id' && (srcBase === 'id' || sameAsInput)) {
    try {
      const reversed = await translateViaClients5(text, 'id', 'en', 3000);
      const reversedSame =
        reversed &&
        reversed.translation &&
        reversed.translation.replaceAll(' ', '').toLowerCase() === text.replaceAll(' ', '').toLowerCase();
      if (reversed && reversed.translation && (srcBase === 'id' || !reversedSame)) {
        return {
          ...reversed,
          srcLang: 'id',
          provider: `${reversed.provider} (id→en)`,
        };
      }
    } catch (_) {}
  }

  return result;
}

// =======================
// Local AI Translation
// =======================

async function translateViaBrowserAi(text, sourceLang, targetLang) {
  const TranslatorApi = self.Translator || (self.translation && self.translation.createTranslator);
  if (!TranslatorApi) throw new Error('Browser Translator API unavailable');

  const tl = normalizeLang(targetLang);
  const sl = sourceLang && sourceLang !== 'auto' ? normalizeLang(sourceLang) : 'en';
  if (sl === tl) throw new Error('Same language');

  if (self.Translator && self.Translator.create) {
    const translator = await self.Translator.create({
      sourceLanguage: sl,
      targetLanguage: tl,
    });
    const out = await translator.translate(text);
    if (translator.destroy) translator.destroy();
    if (!out) throw new Error('Empty browser translation');
    return { translation: String(out).trim(), srcLang: sl, provider: 'Local AI (Browser)' };
  }

  const translator = await self.translation.createTranslator({
    sourceLanguage: sl,
    targetLanguage: tl,
  });
  const out = await translator.translate(text);
  if (!out) throw new Error('Empty browser translation');
  return { translation: String(out).trim(), srcLang: sl, provider: 'Local AI (Browser)' };
}

async function translateViaLocalLlm(text, targetLang, endpoint, model, timeoutMs = 4500) {
  if (Date.now() < localLlmCooldownUntil) {
    throw new Error('Local LLM in unreachable cooldown');
  }
  const base = String(endpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const tlBase = normalizeLang(targetLang);
  const isIdTarget = tlBase === 'id';
  const systemMsg = isIdTarget
    ? 'Anda adalah penerjemah ringkas yang akurat ke Bahasa Indonesia alami. Balas HANYA dengan hasil terjemahan.'
    : 'You are a concise, natural translator. Output only the translation.';
  const prompt = isIdTarget
    ? `Terjemahkan kata atau frasa berikut ke dalam Bahasa Indonesia yang alami dan ringkas (bukan terjemahan kaku). Jika teks sudah berbahasa Indonesia, terjemahkan ke Bahasa Inggris yang ringkas. Balas HANYA dengan hasil terjemahannya tanpa tanda kutip atau penjelasan:\n${text}`
    : `Translate this word or short phrase into ${targetLang}. If it is already in ${targetLang}, translate it into natural concise English. Reply ONLY with the concise translation, no explanations, no quotes:\n${text}`;

  // Detect OpenAI-compatible (/v1) vs Ollama native (/api/generate)
  const isOpenAiCompat = /\/v1$/i.test(base) || base.includes('/chat/completions');
  try {
    if (isOpenAiCompat) {
      const url = base.includes('/chat/completions') ? base : `${base}/chat/completions`;
      const json = await fetchJsonWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: model || 'qwen2.5:1.5b',
            messages: [
              { role: 'system', content: systemMsg },
              { role: 'user', content: prompt },
            ],
            temperature: 0,
            max_tokens: 96,
          }),
        },
        timeoutMs
      );
      const out = json?.choices?.[0]?.message?.content?.trim();
      if (!out) throw new Error('Empty OpenAI-compat response');
      return { translation: out, srcLang: '', provider: 'Local AI' };
    }

    const json = await fetchJsonWithTimeout(
      `${base}/api/generate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model || 'qwen2.5:1.5b',
          prompt,
          stream: false,
          keep_alive: '10m',
          options: {
            temperature: 0,
            num_predict: 96,
          },
        }),
      },
      timeoutMs
    );
    const out = json && json.response ? String(json.response).trim() : '';
    if (!out) throw new Error('Empty Ollama response');
    return { translation: out, srcLang: '', provider: 'Local AI (Ollama)' };
  } catch (err) {
    // Avoid spamming failed localhost requests for 60s when Ollama isn't running
    localLlmCooldownUntil = Date.now() + LOCAL_LLM_COOLDOWN_MS;
    throw err;
  }
}

async function translateViaLocalAi(text, sourceLang, targetLang, cfg) {
  const provider = cfg.localAiProvider || 'auto';
  if (provider === 'off') throw new Error('Local AI disabled');

  if (provider === 'browser' || provider === 'auto') {
    try {
      return await translateViaBrowserAi(text, sourceLang, targetLang);
    } catch (e) {
      if (provider === 'browser') throw e;
    }
  }

  if (provider === 'ollama' || provider === 'auto') {
    return translateViaLocalLlm(
      text,
      targetLang,
      cfg.localAiEndpoint || 'http://127.0.0.1:11434',
      cfg.localAiModel || 'qwen2.5:1.5b',
      5000
    );
  }

  throw new Error('No Local AI backend available');
}

async function testLocalAiConnection(cfg) {
  // Always clear cooldown when user explicitly tests the connection
  localLlmCooldownUntil = 0;
  const provider = cfg.localAiProvider || 'auto';
  const endpoint = String(cfg.localAiEndpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const model = cfg.localAiModel || 'qwen2.5:1.5b';

  if (provider === 'off') {
    return { ok: true, message: 'Offline cache mode active (no Local AI server required).' };
  }

  if (provider === 'browser') {
    const avail = !!(self.Translator || (self.translation && self.translation.createTranslator));
    return {
      ok: avail,
      message: avail
        ? 'Browser built-in Translator API is available!'
        : 'Browser built-in Translator API is not exposed in this Brave version.',
    };
  }

  try {
    const res = await fetchWithTimeout(`${endpoint}/api/tags`, {}, 2500);
    if (res.ok) {
      const json = await res.json();
      const models = (json.models || []).map((m) => m.name);
      const hasModel = models.some((n) => n === model || n.startsWith(model + ':'));
      return {
        ok: true,
        message: hasModel
          ? `Connected to Ollama! Model "${model}" is ready.`
          : `Connected to Ollama (${models.length} models), but "${model}" was not found.`,
      };
    }
  } catch (_) {}

  try {
    const modelsUrl = /\/v1$/i.test(endpoint) ? `${endpoint}/models` : `${endpoint}/v1/models`;
    const res = await fetchWithTimeout(modelsUrl, {}, 2500);
    if (res.ok) {
      return { ok: true, message: 'Connected to OpenAI-compatible Local AI endpoint!' };
    }
  } catch (_) {}

  return {
    ok: false,
    message: `Could not reach ${endpoint}. Make sure Ollama or your local LLM server is running.`,
  };
}

// =======================
// Single-Word Dictionary
// =======================

async function fetchFreeDictionary(word, timeoutMs = 2000) {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(
    word.toLowerCase()
  )}`;
  const json = await fetchJsonWithTimeout(url, {}, timeoutMs);
  if (!Array.isArray(json) || !json[0]) throw new Error('No Free Dictionary entry');

  const item = json[0];
  let phonetic = item.phonetic || null;
  let audioUrl = null;
  if (Array.isArray(item.phonetics)) {
    for (const p of item.phonetics) {
      if (!phonetic && p.text) phonetic = p.text;
      if (!audioUrl && p.audio) audioUrl = p.audio;
    }
  }

  const meanings = [];
  const allSynonyms = new Set();
  if (Array.isArray(item.meanings)) {
    for (const m of item.meanings.slice(0, 3)) {
      const defs = (m.definitions || [])
        .slice(0, 2)
        .map((d) => d.definition)
        .filter(Boolean);
      const syns = (m.synonyms || []).slice(0, 5);
      syns.forEach((s) => allSynonyms.add(s));
      if (defs.length > 0) {
        meanings.push({
          partOfSpeech: m.partOfSpeech || '',
          definitions: defs,
          synonyms: syns,
        });
      }
    }
  }

  if (meanings.length === 0) throw new Error('Empty Free Dictionary meanings');

  return {
    word: item.word || word,
    phonetic,
    audioUrl,
    meanings,
    synonyms: Array.from(allSynonyms).slice(0, 6),
    source: 'Dictionary',
    sourceUrl: (item.sourceUrls && item.sourceUrls[0]) || null,
  };
}

async function fetchIdWiktionaryMediaWiki(word, timeoutMs = 2400) {
  const cleanWord = word.trim().toLowerCase();
  const url = `https://id.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=600&format=json&formatversion=2&titles=${encodeURIComponent(
    cleanWord
  )}`;
  const json = await fetchJsonWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    timeoutMs
  );
  const page = json?.query?.pages?.[0];
  if (!page || page.missing || !page.extract) {
    throw new Error('No id.wiktionary extract');
  }
  const defs = await wasmExtractIdWiktionary(page.extract);
  if (!defs || defs.length === 0) throw new Error('Empty KBBI/id.wiktionary defs');
  return {
    word: page.title || word,
    phonetic: null,
    audioUrl: null,
    meanings: [
      {
        partOfSpeech: 'Bahasa Indonesia',
        definitions: defs,
        synonyms: [],
      },
    ],
    synonyms: [],
    source: 'Wiktionary ID (KBBI)',
    sourceUrl: `https://id.wiktionary.org/wiki/${encodeURIComponent(cleanWord)}`,
  };
}

async function fetchWiktionary(word, lang = 'en', timeoutMs = 2200, preferIdSection = false) {
  const cleanLang = normalizeLang(lang) || 'en';
  // NOTE: id.wiktionary.org REST API returns HTTP 501; always use MediaWiki API for Indonesian!
  if (cleanLang === 'id') {
    return fetchIdWiktionaryMediaWiki(word, timeoutMs);
  }
  const url = `https://${cleanLang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(
    word.toLowerCase()
  )}`;
  const json = await fetchJsonWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    timeoutMs
  );
  if (!json || typeof json !== 'object') throw new Error('Empty Wiktionary');

  // Only prefer Indonesian section when looking up an Indonesian word (avoids returning ID for EN loanwords like "data"/"bank")
  const idSection = Array.isArray(json.id) && json.id.length > 0 ? json.id : null;
  const usedId = preferIdSection && !!idSection;
  const entries = usedId
    ? idSection
    : (json[cleanLang] || json.en || idSection || Object.values(json)[0]);
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('No Wiktionary entries');
  }

  const meanings = [];
  for (const entry of entries.slice(0, 3)) {
    const rawDefs = (entry.definitions || []).slice(0, 2);
    const defs = [];
    for (const d of rawDefs) {
      if (d && d.definition) {
        const cleaned = await wasmStripHtml(d.definition);
        if (cleaned) defs.push(cleaned);
      }
    }
    if (defs.length > 0) {
      meanings.push({
        partOfSpeech: entry.partOfSpeech || '',
        definitions: defs,
        synonyms: [],
      });
    }
  }

  if (meanings.length === 0) throw new Error('No cleaned Wiktionary defs');

  return {
    word,
    phonetic: null,
    audioUrl: null,
    meanings,
    synonyms: [],
    source: usedId ? 'Wiktionary (ID)' : `Wiktionary · ${cleanLang}`,
    sourceUrl: `https://${cleanLang}.wiktionary.org/wiki/${encodeURIComponent(word)}`,
  };
}

async function fetchWikipediaSummary(text, lang = 'en', maxChars = 350, timeoutMs = 2500) {
  const cleanLang = normalizeLang(lang) || 'en';
  const title = encodeURIComponent(text.trim().replaceAll(' ', '_'));
  const url = `https://${cleanLang}.wikipedia.org/w/api.php?action=query&exsectionformat=plain&prop=extracts&origin=*&exchars=${maxChars}&exlimit=1&explaintext=1&formatversion=2&format=json&titles=${title}`;
  const json = await fetchJsonWithTimeout(url, {}, timeoutMs);
  const page = json?.query?.pages?.[0];
  if (!page || !page.extract) throw new Error('No Wikipedia extract');
  return {
    word: page.title || text,
    phonetic: null,
    audioUrl: null,
    meanings: [
      {
        partOfSpeech: '',
        definitions: [page.extract.replaceAll('\n\n\n', '\n\n').trim()],
        synonyms: [],
      },
    ],
    synonyms: [],
    source: `Wikipedia · ${cleanLang}`,
    sourceUrl: page.pageid ? `https://${cleanLang}.wikipedia.org/?curid=${page.pageid}` : null,
  };
}

async function fetchOxfordLanguages(word, timeoutMs = 2400) {
  if (Date.now() < gtxCooldownUntil) {
    throw new Error('gtx in 429 cooldown');
  }
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=en&dt=md&dt=ss&dt=rm&dj=1&q=${encodeURIComponent(
    word
  )}`;
  try {
    const json = await fetchJsonWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs);
    const parsed = parseOxfordLanguagesResponse(json, word);
    if (!parsed) throw new Error('No Oxford Languages entry');
    return parsed;
  } catch (err) {
    if (err && err.status === 429) {
      gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
    }
    throw err;
  }
}

async function fetchCustomDictionaryProvider(provider, word, timeoutMs = 2600) {
  const { url, headers } = buildCustomProviderRequest(provider, word);
  const json = await fetchJsonWithTimeout(url, { headers }, timeoutMs);
  const parsed = parseCustomProviderResponse(json, provider, word);
  if (!parsed) throw new Error(`No definition from ${provider.name || 'custom provider'}`);
  return parsed;
}

async function getStoredDictionaryProviders(passedProviders) {
  if (Array.isArray(passedProviders) && passedProviders.length > 0) {
    return passedProviders;
  }
  try {
    const data = await new Promise((resolve) => {
      chrome.storage.local.get(['dictionaryProviders'], (res) => resolve(res || {}));
    });
    if (Array.isArray(data.dictionaryProviders) && data.dictionaryProviders.length > 0) {
      return data.dictionaryProviders;
    }
  } catch (_) {}
  return DEFAULT_DICTIONARY_PROVIDERS;
}

function isSameNormalizedText(a, b) {
  return (
    String(a || '').replace(/\s+/g, '').toLowerCase() ===
    String(b || '').replace(/\s+/g, '').toLowerCase()
  );
}

async function lookupDictionaryByPriority(text, opts = {}) {
  const locale = cleanTargetLang(opts.locale || 'en');
  const langBase = normalizeLang(locale || 'en');
  const maxChars = Number(opts.maxChars) || 350;
  const cacheEnabled = opts.cacheEnabled !== false;
  const maxEntries = Number(opts.maxEntries) || 2000;
  const isLikelyIndonesian = Boolean(opts.isLikelyIndonesian);
  const techDictionaryEnabled = opts.techDictionaryEnabled !== false;
  const isEligibleForTech = isEligibleTechQuery(text);
  const wordCount = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  const cleanTerm = wordCount === 1 ? (stripEdgePunctuation(text) || text.trim()) : text.trim();
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  const rawProviders = await getStoredDictionaryProviders(opts.providers);
  const ordered = resolveProviderOrder(rawProviders, {
    isLikelyIndonesian,
    techDictionaryEnabled,
    isEligibleForTech,
  });

  if (ordered.length === 0) return null;

  const orderSig = getProviderOrderSignature(ordered);
  const onlineCacheLang = `${orderSig}|${langBase}`;
  let onlineCacheChecked = false;

  for (const provider of ordered) {
    if (provider.id === 'tech_sqlite') {
      try {
        const techDict = await lookupTechTerm(text);
        if (techDict) {
          return { dictionary: techDict, cached: false, fromTechDb: true };
        }
      } catch (_) {}
      continue;
    }

    if (!isOnline) continue;

    // Check online dictionary LRU cache once before hitting the first network provider
    if (cacheEnabled && !onlineCacheChecked) {
      onlineCacheChecked = true;
      try {
        const cached = await wasmCacheGet('dict', cleanTerm, onlineCacheLang, false);
        if (cached && cached.hit && cached.entry && cached.entry.dictionary) {
          return { dictionary: cached.entry.dictionary, cached: true, fromTechDb: false };
        }
      } catch (_) {}
    }

    let result = null;
    try {
      switch (provider.id) {
        case 'oxford': {
          if (wordCount <= 3) result = await fetchOxfordLanguages(cleanTerm, 2400);
          break;
        }
        case 'kbbi': {
          if (wordCount <= 2) result = await fetchIdWiktionaryMediaWiki(cleanTerm, 2400);
          break;
        }
        case 'free_dict': {
          if (wordCount <= 2) result = await fetchFreeDictionary(cleanTerm, 2000);
          break;
        }
        case 'wiktionary': {
          if (wordCount <= 2) {
            result = await fetchWiktionary(cleanTerm, 'en', 2000, isLikelyIndonesian);
          }
          break;
        }
        case 'wikipedia': {
          const primaryWiki = isLikelyIndonesian ? 'id' : (langBase || 'en');
          try {
            result = await fetchWikipediaSummary(cleanTerm, primaryWiki, maxChars, 2500);
          } catch (_) {
            const altWiki = primaryWiki === 'en' ? 'id' : 'en';
            result = await fetchWikipediaSummary(cleanTerm, altWiki, maxChars, 2200);
          }
          break;
        }
        default: {
          if (provider.url) {
            result = await fetchCustomDictionaryProvider(provider, cleanTerm, 2600);
          }
          break;
        }
      }
    } catch (_) {
      result = null;
    }

    if (result) {
      if (cacheEnabled) {
        wasmCachePut(
          'dict',
          cleanTerm,
          onlineCacheLang,
          {
            translation: null,
            srcLang: isLikelyIndonesian ? 'id' : langBase,
            dictionary: result,
            provider: result.source || provider.name || 'Dictionary',
          },
          maxEntries
        ).catch(() => {});
      }
      return { dictionary: result, cached: false, fromTechDb: false };
    }
  }

  return null;
}

async function detectLikelyIndonesian(text, payload = {}) {
  if (payload.isLikelyIndonesian === true) return true;
  if (payload.isLikelyIndonesian === false) return false;
  try {
    const analysis = await wasmAnalyzeAndConvert({ text });
    return Boolean(analysis && analysis.classification && analysis.classification.isLikelyIndonesian);
  } catch (_) {
    return false;
  }
}

async function handleDictionaryLookup(payload) {
  const text = String(payload.text || '').trim();
  const locale = cleanTargetLang(payload.locale || 'en');
  const maxChars = Number(payload.maxChars) || 350;
  const cacheEnabled = payload.cacheEnabled !== false;
  const maxEntries = Number(payload.cacheMaxEntries) || 2000;
  const isSingleWord = payload.isSingleWord !== false;
  const techDictionaryEnabled = payload.techDictionaryEnabled !== false;

  if (!text) return { ok: false, error: 'Empty text' };

  const key = `dict|${locale.toLowerCase()}|${text.toLowerCase()}`;
  if (inFlightDictionary.has(key)) {
    return inFlightDictionary.get(key);
  }

  const promise = (async () => {
    try {
      const isLikelyIndonesian = await detectLikelyIndonesian(text, payload);
      const found = await lookupDictionaryByPriority(text, {
        locale,
        maxChars,
        isSingleWord,
        isLikelyIndonesian,
        techDictionaryEnabled,
        providers: payload.dictionaryProviders,
        cacheEnabled,
        maxEntries,
      });

      if (found && found.dictionary) {
        return {
          ok: true,
          dictionary: found.dictionary,
          cached: Boolean(found.cached),
          fromTechDb: Boolean(found.fromTechDb),
        };
      }

      // Last fallback: Translate if every dictionary provider missed
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      if (isOnline) {
        try {
          const tr = await translateOnlineChain(text, 'auto', locale);
          if (tr && tr.translation && !isSameNormalizedText(tr.translation, text)) {
            return {
              ok: true,
              dictionary: null,
              translation: tr.translation,
              srcLang: tr.srcLang || '',
              provider: `${tr.provider} (fallback)`,
              cached: false,
              fromTechDb: false,
            };
          }
        } catch (_) {}
      }

      return { ok: false, error: 'No definition found' };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Dictionary lookup failed' };
    } finally {
      inFlightDictionary.delete(key);
    }
  })();

  inFlightDictionary.set(key, promise);
  return promise;
}

async function handleTranslateFast(payload) {
  const text = String(payload.text || '').trim();
  const sourceLang = payload.sourceLang || 'auto';
  const targetLang = cleanTargetLang(payload.targetLang || 'en');
  const targetBase = normalizeLang(targetLang);
  const wordsCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const maxDictWords = Math.max(1, Number(payload.dictionaryWordsAmount) || 1);
  const techDictionaryEnabled = payload.techDictionaryEnabled !== false;
  const isDictionaryFirst =
    payload.dictionaryLookupForSingleWord !== false && wordsCount <= maxDictWords;
  const cacheEnabled = payload.translationCacheEnabled !== false;
  const maxEntries = Number(payload.translationCacheMaxEntries) || 2000;
  const localAiEnabled = payload.localAiEnabled !== false;
  const fallbackMs = Math.max(400, Number(payload.localAiFallbackTimeoutMs) || 1200);

  if (!text) return { ok: false, error: 'Empty text' };

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  // Path A: Dictionary-first for selections matching "Max words for dictionary popup" (Translate as last fallback!)
  if (isDictionaryFirst) {
    const isLikelyIndonesian =
      sourceLang === 'id' ? true : await detectLikelyIndonesian(text, payload);

    const dictHit = await lookupDictionaryByPriority(text, {
      locale: targetLang,
      maxChars: Number(payload.maxChars) || 350,
      isSingleWord: wordsCount === 1,
      isLikelyIndonesian,
      techDictionaryEnabled,
      providers: payload.dictionaryProviders,
      cacheEnabled,
      maxEntries,
    }).catch(() => null);

    if (dictHit && dictHit.dictionary) {
      const dict = dictHit.dictionary;

      // Instant 0ms return for local SQLite hit when targeting Indonesian with an idGloss
      if (dictHit.fromTechDb && targetBase === 'id' && dict.idGloss) {
        return {
          ok: true,
          displayMode: 'dictionary_first',
          translation: dict.idGloss,
          srcLang: 'en',
          dictionary: dict,
          provider: dict.source || 'Tech DB',
          cached: false,
          fuzzy: false,
          fromTechDb: true,
        };
      }

      // Otherwise attach a compact secondary translation ONLY if fast (<= 450ms) and meaningfully different from input
      let secondaryTranslation = '';
      let secondarySrc = isLikelyIndonesian ? 'id' : 'en';
      if (isOnline) {
        try {
          let cachedTr = null;
          if (cacheEnabled) {
            const hit = await wasmCacheGet('translate', text, targetLang, false);
            if (hit && hit.hit && hit.entry && hit.entry.translation) {
              cachedTr = hit.entry;
            }
          }
          if (cachedTr) {
            if (!isSameNormalizedText(cachedTr.translation, text)) {
              secondaryTranslation = cachedTr.translation;
              secondarySrc = cachedTr.srcLang || secondarySrc;
            }
          } else {
            const trRes = await Promise.race([
              translateOnlineChain(text, sourceLang, targetLang).catch(() => null),
              new Promise((resolve) => setTimeout(() => resolve(null), 450)),
            ]);
            if (trRes && trRes.translation) {
              secondarySrc = trRes.srcLang || secondarySrc;
              if (!isSameNormalizedText(trRes.translation, text)) {
                secondaryTranslation = trRes.translation;
              }
              if (cacheEnabled && !isSameNormalizedText(trRes.translation, text)) {
                wasmCachePut(
                  'translate',
                  text,
                  targetLang,
                  {
                    translation: trRes.translation,
                    srcLang: secondarySrc,
                    dictionary: null,
                    provider: trRes.provider || 'Google Translate',
                  },
                  maxEntries
                ).catch(() => {});
              }
            }
          }
        } catch (_) {}
      }

      return {
        ok: true,
        displayMode: 'dictionary_first',
        translation: secondaryTranslation,
        srcLang: secondarySrc,
        dictionary: dict,
        provider: dict.source || 'Dictionary',
        cached: Boolean(dictHit.cached),
        fuzzy: false,
        fromTechDb: Boolean(dictHit.fromTechDb),
      };
    }
  }

  // Path B: Longer phrases OR Dictionary-first missed all providers -> Translate (last fallback for short words)
  let techDict = null;
  if (!isDictionaryFirst && techDictionaryEnabled && isEligibleTechQuery(text)) {
    try {
      techDict = await lookupTechTerm(text);
    } catch (_) {}
  }

  // 1. Exact L1 Rust/WASM cache check
  if (cacheEnabled) {
    try {
      const hit = await wasmCacheGet('translate', text, targetLang, false);
      if (hit && hit.hit && hit.entry && hit.entry.translation) {
        return {
          ok: true,
          displayMode: isDictionaryFirst ? 'translate_fallback' : 'translate_first',
          translation: hit.entry.translation,
          srcLang: hit.entry.srcLang || '',
          dictionary: techDict || hit.entry.dictionary || null,
          provider: hit.entry.provider || 'Google Translate',
          cached: true,
          fuzzy: false,
          fromTechDb: Boolean(techDict),
        };
      }
    } catch (_) {}
  }

  // 2. Deduplicate concurrent requests for the same phrase/targetLang
  const dedupeKey = `tr|${targetLang.toLowerCase()}|${isDictionaryFirst ? 'df' : 'tf'}|${techDict ? 't' : 'n'}|${text.toLowerCase()}`;
  if (inFlightTranslations.has(dedupeKey)) {
    return inFlightTranslations.get(dedupeKey);
  }

  const work = (async () => {
    try {
      let trResult = null;
      const dictResult = techDict;

      if (!isOnline) {
        if (localAiEnabled) {
          try {
            trResult = await translateViaLocalAi(text, sourceLang, targetLang, payload);
          } catch (_) {}
        }
        if (!trResult && techDict && targetBase === 'id' && techDict.idGloss) {
          return {
            ok: true,
            displayMode: 'dictionary_first',
            translation: techDict.idGloss,
            srcLang: 'en',
            dictionary: techDict,
            provider: techDict.source || 'Tech DB',
            cached: false,
            fromTechDb: true,
          };
        }
        if (!trResult && cacheEnabled) {
          const fuzzyHit = await wasmCacheGet('translate', text, targetLang, true);
          if (fuzzyHit && fuzzyHit.hit && fuzzyHit.entry && fuzzyHit.entry.translation) {
            return {
              ok: true,
              displayMode: isDictionaryFirst ? 'translate_fallback' : 'translate_first',
              translation: fuzzyHit.entry.translation,
              srcLang: fuzzyHit.entry.srcLang || '',
              dictionary: techDict || fuzzyHit.entry.dictionary || null,
              provider: `${fuzzyHit.entry.provider || 'Cache'} (stem)`,
              cached: true,
              fuzzy: true,
              fromTechDb: Boolean(techDict),
            };
          }
        }
      } else {
        const onlinePromise = translateOnlineChain(text, sourceLang, targetLang);

        if (localAiEnabled && (payload.localAiProvider || 'auto') !== 'off') {
          let timeoutHandle;
          const raceFallback = new Promise((resolve) => {
            timeoutHandle = setTimeout(() => resolve({ __slow: true }), fallbackMs);
          });

          try {
            const first = await Promise.race([
              onlinePromise.catch((e) => ({ __err: e })),
              raceFallback,
            ]);
            clearTimeout(timeoutHandle);

            if (first && !first.__slow && !first.__err) {
              trResult = first;
            } else {
              const aiPromise = translateViaLocalAi(text, sourceLang, targetLang, payload).catch(
                () => null
              );
              if (first && first.__slow) {
                const winner = await Promise.race([
                  aiPromise.then((r) => r || null),
                  onlinePromise.catch(() => null),
                ]);
                trResult = winner || (await aiPromise) || (await onlinePromise.catch(() => null));
              } else {
                trResult = await aiPromise;
              }
            }
          } finally {
            clearTimeout(timeoutHandle);
          }
        } else {
          trResult = await onlinePromise.catch(() => null);
        }

        if (
          trResult &&
          techDict &&
          targetBase === 'id' &&
          techDict.idGloss &&
          isSameNormalizedText(trResult.translation, text)
        ) {
          trResult = {
            translation: techDict.idGloss,
            srcLang: 'en',
            provider: techDict.source || 'Tech DB',
          };
        }

        if (!trResult && cacheEnabled) {
          const fuzzyHit = await wasmCacheGet('translate', text, targetLang, true);
          if (fuzzyHit && fuzzyHit.hit && fuzzyHit.entry && fuzzyHit.entry.translation) {
            return {
              ok: true,
              displayMode: isDictionaryFirst ? 'translate_fallback' : 'translate_first',
              translation: fuzzyHit.entry.translation,
              srcLang: fuzzyHit.entry.srcLang || '',
              dictionary: techDict || fuzzyHit.entry.dictionary || null,
              provider: `${fuzzyHit.entry.provider || 'Cache'} (stem)`,
              cached: true,
              fuzzy: true,
              fromTechDb: Boolean(techDict),
            };
          }
        }
      }

      if (!trResult || !trResult.translation) {
        if (techDict) {
          return {
            ok: true,
            displayMode: 'dictionary_first',
            translation: targetBase === 'id' && techDict.idGloss ? techDict.idGloss : '',
            srcLang: 'en',
            dictionary: techDict,
            provider: techDict.source || 'Tech DB',
            cached: false,
            fromTechDb: true,
          };
        }
        return { ok: false, error: 'No translation found' };
      }

      if (cacheEnabled) {
        wasmCachePut(
          'translate',
          text,
          targetLang,
          {
            translation: trResult.translation,
            srcLang: trResult.srcLang || '',
            dictionary: null,
            provider: trResult.provider || 'Google Translate',
          },
          maxEntries
        ).catch(() => {});
      }

      return {
        ok: true,
        displayMode: isDictionaryFirst ? 'translate_fallback' : 'translate_first',
        translation: trResult.translation,
        srcLang: trResult.srcLang || '',
        dictionary: dictResult || null,
        provider: trResult.provider || 'Google Translate',
        cached: false,
        fromTechDb: Boolean(techDict),
      };
    } finally {
      inFlightTranslations.delete(dedupeKey);
    }
  })();

  inFlightTranslations.set(dedupeKey, work);
  return work;
}

// =======================
// Currency Rates Updater
// =======================

const currencyUrls = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
  'https://latest.currency-api.pages.dev/v1/currencies/usd.json',
];
const urlToLoadCryptoCurrencies = 'https://min-api.cryptocompare.com/data/price?fsym=USD';
let isUpdating = false;

async function fetchCurrencyRates(debugMode, currenciesList) {
  if (!currenciesList || isUpdating) return;
  isUpdating = true;

  let today = new Date();
  const offset = today.getTimezoneOffset();
  today = new Date(today.getTime() - offset * 60 * 1000);
  today = today.toISOString().split('T')[0];

  const ratesObject = {};

  try {
    let jsonObj = null;
    for (const url of currencyUrls) {
      try {
        jsonObj = await fetchJsonWithTimeout(url, {}, 5000);
        if (jsonObj && jsonObj.date && jsonObj.usd) break;
      } catch (_) {}
    }

    if (!jsonObj || !jsonObj.date || !jsonObj.usd) {
      isUpdating = false;
      return;
    }

    const val = jsonObj.usd;
    const cryptoCurrencies = [];

    for (const key of Object.keys(currenciesList)) {
      const lowerKey = key.toLowerCase();
      if (currenciesList[key].crypto === true) cryptoCurrencies.push(key);
      if (val[lowerKey] !== null && val[lowerKey] !== undefined) {
        currenciesList[key].rate = val[lowerKey];
        ratesObject[key] = val[lowerKey];
      }
    }

    if (cryptoCurrencies.length > 0) {
      try {
        const cryptoVal = await fetchJsonWithTimeout(
          `${urlToLoadCryptoCurrencies}&tsyms=${cryptoCurrencies.join(',')}`,
          {},
          4500
        );
        for (const currency of cryptoCurrencies) {
          if (cryptoVal[currency] !== null && cryptoVal[currency] !== undefined) {
            currenciesList[currency].rate = cryptoVal[currency];
            ratesObject[currency] = cryptoVal[currency];
          }
        }
      } catch (_) {}
    }

    if (Object.keys(ratesObject).length > 0) {
      chrome.storage.local.set({
        ratesLastFetchedDate: today,
        rates: ratesObject,
      });
    }
    if (debugMode) console.log('SelectON updated currency rates:', Object.keys(ratesObject).length);
  } catch (error) {
    if (debugMode) console.log('SelectON currency update error:', error);
  } finally {
    isUpdating = false;
  }
}
