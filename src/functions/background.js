import {
  initWasm,
  wasmAnalyzeAndConvert,
  wasmCacheGet,
  wasmCachePut,
  wasmCacheStats,
  wasmCacheClear,
  wasmParseDictResponse,
  wasmDictPreflight,
  wasmMissPut,
  wasmMissClear,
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
  lookupTermNote,
  upsertTermNote,
  deleteTermNote,
  getTermNotes,
} from '../background/tech-db.js';
import {
  DEFAULT_DICTIONARY_PROVIDERS,
  resolveProviderOrder,
  getProviderShortLabel,
  raceProvidersByPriority,
  parseOxfordLanguagesResponse,
  parseCustomProviderResponse,
  buildCustomProviderRequest,
} from '../background/dict-providers.js';
import {
  DEFAULT_TRANSLATION_PROVIDERS,
  isCloseHeadwordMatch,
  resolveTranslationProviders,
  getTranslationProviderLabel,
  translateViaDeepLFree,
  translateViaLibreTranslate,
} from '../background/translate-providers.js';
import {
  hashContextSnippet,
  resolveAiExplainLanguage,
  resolveAiExplainProvider,
  runAiExplain,
} from '../background/ai-explain.js';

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
const inFlightAiExplain = new Map();

function recordProviderMiss(providerId, normKey) {
  if (providerId === 'tech_sqlite') return;
  wasmMissPut(providerId, normKey).catch(() => {});
}

function clearProviderMissCache() {
  wasmMissClear().catch(() => {});
}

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

// Helper: fetch with AbortController timeout + optional external AbortSignal linking
async function fetchWithTimeout(url, options = {}, timeoutMs = 4500, externalSignal = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let onExternalAbort = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      onExternalAbort = () => controller.abort();
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function fetchTextWithTimeout(url, options = {}, timeoutMs = 4500, externalSignal = null) {
  const res = await fetchWithTimeout(url, options, timeoutMs, externalSignal);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4500, externalSignal = null) {
  const res = await fetchWithTimeout(url, options, timeoutMs, externalSignal);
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

    case 'ai_explain': {
      handleAiExplain(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err && err.message ? err.message : 'AI explanation failed',
          })
        );
      return true;
    }

    case 'test_ai_explain': {
      handleTestAiExplain(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, message: err && err.message ? err.message : 'Test failed' }));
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
        .then((res) => {
          clearProviderMissCache();
          sendResponse(res);
        })
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Save failed' }));
      return true;
    }

    case 'tech_db_delete': {
      const target = request.payload ? (request.payload.id ?? request.payload.term) : undefined;
      deleteTechTerm(target)
        .then((res) => {
          clearProviderMissCache();
          sendResponse(res);
        })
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
        .then((res) => {
          clearProviderMissCache();
          sendResponse(res);
        })
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Import failed' }));
      return true;
    }

    case 'tech_db_reset': {
      resetTechDbToBuiltin()
        .then((res) => {
          clearProviderMissCache();
          sendResponse(res);
        })
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Reset failed' }));
      return true;
    }

    case 'tech_note_upsert': {
      upsertTermNote(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Save note failed' }));
      return true;
    }

    case 'tech_note_delete': {
      const target = request.payload ? (request.payload.id ?? request.payload.term) : undefined;
      deleteTermNote(target)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Delete note failed' }));
      return true;
    }

    case 'tech_note_list': {
      getTermNotes(request.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'List notes failed' }));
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

async function translateViaClients5(text, sourceLang, targetLang, timeoutMs = 3500, signal = null) {
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(text)}`;
  const json = await fetchJsonWithTimeout(url, {}, timeoutMs, signal);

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

async function translateViaGtx(text, sourceLang, targetLang, timeoutMs = 3000, signal = null) {
  if (Date.now() < gtxCooldownUntil) {
    throw new Error('gtx in 429 cooldown');
  }
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&dt=t&dt=bd&dj=1&q=${encodeURIComponent(text)}`;
  try {
    const json = await fetchJsonWithTimeout(url, {}, timeoutMs, signal);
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

async function getStoredTranslationProviders() {
  try {
    const data = await new Promise((resolve) => {
      chrome.storage.local.get(['translationProviders'], (res) => resolve(res || {}));
    });
    if (Array.isArray(data.translationProviders) && data.translationProviders.length > 0) {
      return resolveTranslationProviders(data.translationProviders);
    }
  } catch (_) {}
  return resolveTranslationProviders(DEFAULT_TRANSLATION_PROVIDERS);
}

async function getStoredAiConfig() {
  try {
    return await new Promise((resolve) => {
      chrome.storage.local.get(
        [
          'aiExplainProvider',
          'aiExplainLanguage',
          'aiExplainIncludeContext',
          'aiExplainGroqKey',
          'aiExplainGeminiKey',
          'aiExplainOpenRouterKey',
          'aiExplainModel',
          'localAiEndpoint',
          'localAiModel',
          'translationCacheEnabled',
          'translationCacheMaxEntries',
        ],
        (res) => resolve(res || {})
      );
    });
  } catch (_) {
    return {};
  }
}

async function handleAiExplain(payload = {}) {
  const text = String(payload.text || '').trim();
  if (!text) return { ok: false, error: 'Empty text' };

  const stored = await getStoredAiConfig();
  const cfg = {
    aiExplainProvider: stored.aiExplainProvider || 'auto',
    aiExplainLanguage: stored.aiExplainLanguage || 'id',
    aiExplainIncludeContext: stored.aiExplainIncludeContext !== false,
    aiExplainGroqKey: stored.aiExplainGroqKey || '',
    aiExplainGeminiKey: stored.aiExplainGeminiKey || '',
    aiExplainOpenRouterKey: stored.aiExplainOpenRouterKey || '',
    aiExplainModel: stored.aiExplainModel || '',
    localAiEndpoint: stored.localAiEndpoint || 'http://127.0.0.1:11434',
    localAiModel: stored.localAiModel || 'qwen2.5:1.5b',
  };

  const targetLang = cleanTargetLang(payload.targetLang || 'id');
  const language = resolveAiExplainLanguage(cfg.aiExplainLanguage, targetLang);
  const providerId = resolveAiExplainProvider(cfg);
  const context = cfg.aiExplainIncludeContext ? String(payload.context || '').trim().slice(0, 180) : '';
  const ctxHash = hashContextSnippet(context);
  const cacheEnabled = stored.translationCacheEnabled !== false && payload.cacheEnabled !== false;
  const maxEntries = Number(stored.translationCacheMaxEntries || payload.cacheMaxEntries) || 2000;
  const forceRefresh = Boolean(payload.forceRefresh);
  const cacheLangKey = `${providerId}:${language}${ctxHash ? `:${ctxHash}` : ''}`;

  if (cacheEnabled && !forceRefresh) {
    try {
      const hit = await wasmCacheGet('ai_explain', text, cacheLangKey, false);
      if (hit && hit.hit && hit.entry && hit.entry.explanation) {
        return {
          ok: true,
          explanation: hit.entry.explanation,
          provider: hit.entry.provider || providerId,
          providerId,
          model: hit.entry.model || '',
          language,
          cached: true,
        };
      }
    } catch (_) {}
  }

  const dedupeKey = `ai|${cacheLangKey}|${text.toLowerCase()}`;
  if (inFlightAiExplain.has(dedupeKey)) {
    return inFlightAiExplain.get(dedupeKey);
  }

  const promise = (async () => {
    try {
      const res = await runAiExplain({ text, context, targetLang, cfg });
      if (res && res.ok && cacheEnabled && res.explanation) {
        wasmCachePut(
          'ai_explain',
          text,
          cacheLangKey,
          {
            translation: null,
            explanation: res.explanation,
            srcLang: language,
            dictionary: null,
            provider: res.provider,
            model: res.model,
          },
          maxEntries
        ).catch(() => {});
      }
      return res;
    } finally {
      inFlightAiExplain.delete(dedupeKey);
    }
  })();

  inFlightAiExplain.set(dedupeKey, promise);
  return promise;
}

async function handleTestAiExplain(payload = {}) {
  const stored = await getStoredAiConfig();
  const cfg = {
    aiExplainProvider: payload.aiExplainProvider || stored.aiExplainProvider || 'auto',
    aiExplainLanguage: payload.aiExplainLanguage || stored.aiExplainLanguage || 'id',
    aiExplainIncludeContext: false,
    aiExplainGroqKey: payload.aiExplainGroqKey !== undefined ? payload.aiExplainGroqKey : (stored.aiExplainGroqKey || ''),
    aiExplainGeminiKey: payload.aiExplainGeminiKey !== undefined ? payload.aiExplainGeminiKey : (stored.aiExplainGeminiKey || ''),
    aiExplainOpenRouterKey: payload.aiExplainOpenRouterKey !== undefined ? payload.aiExplainOpenRouterKey : (stored.aiExplainOpenRouterKey || ''),
    aiExplainModel: payload.aiExplainModel !== undefined ? payload.aiExplainModel : (stored.aiExplainModel || ''),
    localAiEndpoint: payload.localAiEndpoint || stored.localAiEndpoint || 'http://127.0.0.1:11434',
    localAiModel: payload.localAiModel || stored.localAiModel || 'qwen2.5:1.5b',
  };
  const started = Date.now();
  const res = await runAiExplain({
    text: 'cipher',
    context: 'TLS 1.3 negotiates modern AEAD ciphers.',
    targetLang: 'id',
    cfg,
  });
  const ms = Date.now() - started;
  if (res && res.ok) {
    return {
      ok: true,
      message: `${res.provider} (${res.model}) responded in ${ms} ms!`,
      sample: res.explanation.slice(0, 120),
    };
  }
  return {
    ok: false,
    message: res && res.error ? res.error : 'AI Explain test failed',
  };
}

async function translateViaMyMemory(text, sourceLang, targetLang, timeoutMs = 3800, signal = null, email = '') {
  const sl = sourceLang === 'auto' ? 'en' : normalizeLang(sourceLang);
  const tl = cleanTargetLang(targetLang);
  if (sl === normalizeLang(tl)) throw new Error('Same source and target');
  const deParam = email && String(email).includes('@') ? `&de=${encodeURIComponent(String(email).trim())}` : '';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
    text
  )}&langpair=${encodeURIComponent(`${sl}|${tl}`)}${deParam}`;
  const json = await fetchJsonWithTimeout(url, {}, timeoutMs, signal);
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

async function translateViaGoogleChain(text, sourceLang, targetLang, signal = null) {
  let result = null;
  // Primary: clients5 (fast & reliable)
  try {
    result = await translateViaClients5(text, sourceLang, targetLang, 3000, signal);
  } catch (_) {}

  if (signal && signal.aborted) throw new Error('Aborted');

  // Fallback: gtx (circuit-broken on 429)
  if (!result) {
    result = await translateViaGtx(text, sourceLang, targetLang, 2400, signal);
  }

  // Auto id <-> en reverse translation:
  // Only switch to id->en if Google explicitly detected Indonesian, OR the reversed result is genuinely different from input.
  const tlBase = normalizeLang(targetLang);
  const srcBase = normalizeLang(result && result.srcLang);
  const sameAsInput =
    result &&
    result.translation &&
    result.translation.replaceAll(' ', '').toLowerCase() === text.replaceAll(' ', '').toLowerCase();

  if (tlBase === 'id' && (srcBase === 'id' || sameAsInput)) {
    if (signal && signal.aborted) return result;
    try {
      const reversed = await translateViaClients5(text, 'id', 'en', 2400, signal);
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

async function runSingleTranslationProvider(provider, text, sourceLang, targetLang, signal = null) {
  if (!provider || !provider.id) throw new Error('Invalid translation provider');
  switch (provider.id) {
    case 'google':
      return translateViaGoogleChain(text, sourceLang, targetLang, signal);
    case 'mymemory':
      return translateViaMyMemory(text, sourceLang, targetLang, 3600, signal, provider.email || '');
    case 'deepl_free':
      return translateViaDeepLFree(
        text,
        sourceLang,
        targetLang,
        provider.apiKey || '',
        fetchJsonWithTimeout,
        3600,
        signal
      );
    case 'libretranslate':
      return translateViaLibreTranslate(
        text,
        sourceLang,
        targetLang,
        provider.endpoint || 'http://127.0.0.1:5000/translate',
        provider.apiKey || '',
        fetchJsonWithTimeout,
        4000,
        signal
      );
    default:
      throw new Error(`Unsupported translation provider: ${provider.id}`);
  }
}

async function translateOnlineChain(text, sourceLang, targetLang, signal = null, enabledProviders = null) {
  const providers = Array.isArray(enabledProviders) && enabledProviders.length > 0
    ? enabledProviders
    : await getStoredTranslationProviders();

  let lastErr = null;
  for (const p of providers) {
    if (signal && signal.aborted) throw new Error('Aborted');
    try {
      const res = await runSingleTranslationProvider(p, text, sourceLang, targetLang, signal);
      if (res && res.translation) return res;
    } catch (err) {
      lastErr = err;
    }
  }

  // Silent last-resort fallback to MyMemory if it wasn't already tried
  if (!providers.some((p) => p.id === 'mymemory') && !(signal && signal.aborted)) {
    return translateViaMyMemory(text, sourceLang, targetLang, 3200, signal);
  }

  throw lastErr || new Error('All translation providers failed');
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

async function parseViaWasmOrFallback(req, fallbackFn) {
  try {
    const parsed = await wasmParseDictResponse(req);
    return parsed;
  } catch (_) {
    if (typeof fallbackFn === 'function') return fallbackFn();
    return null;
  }
}

async function fetchFreeDictionary(word, timeoutMs = 2000, signal = null) {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(
    word.toLowerCase()
  )}`;
  const rawJson = await fetchTextWithTimeout(url, {}, timeoutMs, signal);
  const parsed = await parseViaWasmOrFallback(
    { provider: 'free_dict', word, rawJson },
    () => parseCustomProviderResponse(JSON.parse(rawJson), { name: 'Free Dictionary' }, word)
  );
  if (!parsed) throw new Error('No Free Dictionary entry');
  return parsed;
}

async function fetchIdWiktionaryMediaWiki(word, timeoutMs = 2200, signal = null) {
  const cleanWord = word.trim().toLowerCase();
  const url = `https://id.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=600&format=json&formatversion=2&titles=${encodeURIComponent(
    cleanWord
  )}`;
  const rawJson = await fetchTextWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    timeoutMs,
    signal
  );
  const parsed = await wasmParseDictResponse({
    provider: 'id_wiktionary',
    word,
    rawJson,
    lang: 'id',
    preferIdSection: true,
  });
  if (!parsed) throw new Error('Empty KBBI/id.wiktionary defs');
  return parsed;
}

async function fetchWiktionary(word, lang = 'en', timeoutMs = 2000, preferIdSection = false, signal = null) {
  const cleanLang = normalizeLang(lang) || 'en';
  if (cleanLang === 'id') {
    return fetchIdWiktionaryMediaWiki(word, timeoutMs, signal);
  }
  const url = `https://${cleanLang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(
    word.toLowerCase()
  )}`;
  const rawJson = await fetchTextWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    timeoutMs,
    signal
  );
  const parsed = await wasmParseDictResponse({
    provider: 'wiktionary',
    word,
    rawJson,
    lang: cleanLang,
    preferIdSection,
  });
  if (!parsed) throw new Error('No Wiktionary entries');
  return parsed;
}

async function fetchWikipediaSummary(text, lang = 'en', maxChars = 350, timeoutMs = 2200, signal = null) {
  const cleanLang = normalizeLang(lang) || 'en';
  const title = encodeURIComponent(text.trim().replaceAll(' ', '_'));
  const url = `https://${cleanLang}.wikipedia.org/w/api.php?action=query&exsectionformat=plain&prop=extracts&origin=*&exchars=${maxChars}&exlimit=1&explaintext=1&formatversion=2&format=json&titles=${title}`;
  const rawJson = await fetchTextWithTimeout(url, {}, timeoutMs, signal);
  const parsed = await wasmParseDictResponse({
    provider: 'wikipedia',
    word: text,
    rawJson,
    lang: cleanLang,
  });
  if (!parsed) throw new Error('No Wikipedia extract');
  return parsed;
}

async function fetchOxfordLanguages(word, timeoutMs = 2200, signal = null) {
  if (Date.now() < gtxCooldownUntil) {
    throw new Error('gtx in 429 cooldown');
  }
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=en&dt=md&dt=ss&dt=rm&dj=1&q=${encodeURIComponent(
    word
  )}`;
  try {
    const rawJson = await fetchTextWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs, signal);
    const parsed = await parseViaWasmOrFallback(
      { provider: 'oxford', word, rawJson, lang: 'en' },
      () => parseOxfordLanguagesResponse(JSON.parse(rawJson), word)
    );
    if (!parsed) throw new Error('No Oxford Languages entry');
    return parsed;
  } catch (err) {
    if (err && err.status === 429) {
      gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
    }
    throw err;
  }
}

async function fetchCustomDictionaryProvider(provider, word, timeoutMs = 2400, signal = null) {
  const { url, headers } = buildCustomProviderRequest(provider, word);
  const rawJson = await fetchTextWithTimeout(url, { headers }, timeoutMs, signal);
  const parsed = await parseViaWasmOrFallback(
    {
      provider: 'custom',
      word,
      rawJson,
      sourceName: provider.name || 'Custom Dictionary',
      jsonPath: provider.jsonPath || '',
    },
    () => parseCustomProviderResponse(JSON.parse(rawJson), provider, word)
  );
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

function providerCacheLangKey(provider, langBase) {
  if (provider.id === 'wikipedia') return `${provider.id}:${langBase || 'en'}`;
  return provider.id;
}

async function runSingleDictionaryProvider(provider, ctx, signal = null, { allowNetwork = true } = {}) {
  const { text, cleanTerm, normTerm, wordCount, langBase, maxChars, isLikelyIndonesian, cacheEnabled, maxEntries, providerStates, queryKeys } = ctx;

  if (provider.id === 'tech_sqlite') {
    try {
      const techDict = await lookupTechTerm(text, queryKeys || null);
      if (techDict) {
        return { dictionary: techDict, cached: false, fromTechDb: true };
      }
    } catch (_) {}
    return null;
  }

  // Skip providers ineligible by word count
  if (provider.id === 'oxford' && wordCount > 3) return null;
  if ((provider.id === 'kbbi' || provider.id === 'free_dict' || provider.id === 'wiktionary') && wordCount > 2) {
    return null;
  }

  const pCacheKey = providerCacheLangKey(provider, langBase);
  const preState = providerStates && providerStates[provider.id];

  // Use single-call WASM preflight state when available (zero extra FFI round-trips!)
  if (preState) {
    if (preState.cached) {
      return { dictionary: preState.cached, cached: true, fromTechDb: false };
    }
    if (!allowNetwork) return null;
    if (preState.missed) return null;
  } else if (cacheEnabled) {
    try {
      const cached = await wasmCacheGet('dict_prov', cleanTerm, pCacheKey, false);
      if (cached && cached.hit && cached.entry && cached.entry.dictionary) {
        return { dictionary: cached.entry.dictionary, cached: true, fromTechDb: false };
      }
    } catch (_) {}
    if (!allowNetwork) return null;
  }

  if (!allowNetwork) return null;
  if (signal && signal.aborted) return null;

  let result = null;
  try {
    switch (provider.id) {
      case 'oxford':
        result = await fetchOxfordLanguages(cleanTerm, 2200, signal);
        break;
      case 'kbbi':
        result = await fetchIdWiktionaryMediaWiki(cleanTerm, 2200, signal);
        break;
      case 'free_dict':
        result = await fetchFreeDictionary(cleanTerm, 2000, signal);
        break;
      case 'wiktionary':
        result = await fetchWiktionary(cleanTerm, 'en', 2000, isLikelyIndonesian, signal);
        break;
      case 'wikipedia': {
        const primaryWiki = isLikelyIndonesian ? 'id' : (langBase || 'en');
        try {
          result = await fetchWikipediaSummary(cleanTerm, primaryWiki, maxChars, 2200, signal);
        } catch (_) {
          if (signal && signal.aborted) throw new Error('Aborted');
          const altWiki = primaryWiki === 'en' ? 'id' : 'en';
          result = await fetchWikipediaSummary(cleanTerm, altWiki, maxChars, 2000, signal);
        }
        break;
      }
      default:
        if (provider.url) {
          result = await fetchCustomDictionaryProvider(provider, cleanTerm, 2400, signal);
        }
        break;
    }
  } catch (_) {
    if (signal && signal.aborted) return null;
    result = null;
  }

  if (result) {
    if (cacheEnabled) {
      wasmCachePut(
        'dict_prov',
        cleanTerm,
        pCacheKey,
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

  if (!(signal && signal.aborted)) {
    recordProviderMiss(pCacheKey, normTerm);
  }
  return null;
}

async function runDictPreflight(text, targetLang, rawProviders, cacheEnabled) {
  const langBase = normalizeLang(targetLang || 'en');
  try {
    return await wasmDictPreflight({
      text,
      targetLang,
      cacheEnabled,
      providers: (rawProviders || []).map((p) => ({
        id: p.id,
        cacheKey: providerCacheLangKey(p, langBase),
      })),
    });
  } catch (_) {
    return null;
  }
}

async function lookupDictionaryByPriority(text, opts = {}) {
  const locale = cleanTargetLang(opts.locale || 'en');
  const langBase = normalizeLang(locale || 'en');
  const maxChars = Number(opts.maxChars) || 350;
  const cacheEnabled = opts.cacheEnabled !== false;
  const maxEntries = Number(opts.maxEntries) || 2000;
  const techDictionaryEnabled = opts.techDictionaryEnabled !== false;
  const localOnly = Boolean(opts.localOnly);
  const isEligibleForTech = isEligibleTechQuery(text);
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  const rawProviders = await getStoredDictionaryProviders(opts.providers);
  const preflight = opts.preflight || await runDictPreflight(text, locale, rawProviders, cacheEnabled);

  const isLikelyIndonesian =
    opts.isLikelyIndonesian !== undefined
      ? Boolean(opts.isLikelyIndonesian)
      : Boolean(preflight && preflight.isLikelyIndonesian);
  const wordCount = (preflight && preflight.wordCount) || String(text || '').trim().split(/\s+/).filter(Boolean).length;
  const cleanTerm = (preflight && preflight.cleanTerm) || (wordCount === 1 ? (stripEdgePunctuation(text) || text.trim()) : text.trim());
  const normTerm = (preflight && preflight.normTerm) || cleanTerm.toLowerCase();
  const providerStates = (preflight && preflight.providerStates) || {};
  const queryKeys = (preflight && preflight.queryKeys) || null;

  const ordered = resolveProviderOrder(rawProviders, {
    isLikelyIndonesian,
    techDictionaryEnabled,
    isEligibleForTech,
  });

  if (ordered.length === 0) return null;

  const ctx = { text, cleanTerm, normTerm, wordCount, langBase, maxChars, isLikelyIndonesian, cacheEnabled, maxEntries, providerStates, queryKeys };

  // Fast path: check #1 tech_sqlite synchronously before any network calls (0–2ms!)
  // Hold indirect alias_stem mismatches as fallback so exact online headwords can win.
  let remaining = ordered;
  let deferredTechHit = null;
  if (ordered[0].id === 'tech_sqlite') {
    const localHit = await runSingleDictionaryProvider(ordered[0], ctx, null, { allowNetwork: false });
    if (localHit && localHit.dictionary) {
      const d = localHit.dictionary;
      const isLooseAliasStem =
        d.matchType === 'alias_stem' &&
        !d.isUser &&
        !isCloseHeadwordMatch(text, d.word);
      if (!isLooseAliasStem) {
        return localHit;
      }
      deferredTechHit = localHit;
    }
    remaining = ordered.slice(1);
  }

  if (remaining.length === 0) return deferredTechHit;

  // Local-only mode (used by speculative prefetch): check SQLite & per-provider WASM LRU cache only
  if (localOnly || !isOnline) {
    for (const p of remaining) {
      const hit = await runSingleDictionaryProvider(p, ctx, null, { allowNetwork: false });
      if (hit) return hit;
    }
    return deferredTechHit;
  }

  // Filter out providers ineligible by word count or known recent WASM miss cache
  const eligibleOnline = remaining.filter((p) => {
    if (p.id === 'tech_sqlite') return true;
    if (p.id === 'oxford' && wordCount > 3) return false;
    if ((providerIdIsShortDict(p.id)) && wordCount > 2) return false;
    const st = providerStates[p.id];
    return !(st && st.missed);
  });

  if (eligibleOnline.length === 0) return deferredTechHit;

  // Check if the highest-priority remaining provider already has a cached hit before firing parallel requests
  const topState = providerStates[eligibleOnline[0].id];
  if (topState && topState.cached) {
    return { dictionary: topState.cached, cached: true, fromTechDb: false };
  }

  // Parallel Priority Race in batches of up to 4 (fast early-abort + 900ms hedge fallback!)
  const firstBatch = eligibleOnline.slice(0, 4);
  const restBatch = eligibleOnline.slice(4);

  const firstRace = await raceProvidersByPriority(
    firstBatch.map((p) => ({
      id: p.id,
      run: (sig) => runSingleDictionaryProvider(p, ctx, sig, { allowNetwork: true }),
    })),
    { hedgeDelayMs: 900, parentSignal: opts.signal || null }
  );
  if (firstRace && firstRace.result) return firstRace.result;

  if (restBatch.length > 0 && !(opts.signal && opts.signal.aborted)) {
    const restRace = await raceProvidersByPriority(
      restBatch.map((p) => ({
        id: p.id,
        run: (sig) => runSingleDictionaryProvider(p, ctx, sig, { allowNetwork: true }),
      })),
      { hedgeDelayMs: 900, parentSignal: opts.signal || null }
    );
    if (restRace && restRace.result) return restRace.result;
  }

  return deferredTechHit;
}

function providerIdIsShortDict(id) {
  return id === 'kbbi' || id === 'free_dict' || id === 'wiktionary';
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
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      const targetBase = normalizeLang(locale);

      // Run translation in parallel with dictionary lookup so online dictionary popups keep inline translation
      const trPromise = (async () => {
        if (cacheEnabled) {
          try {
            const hit = await wasmCacheGet('translate', text, locale, false);
            if (hit && hit.hit && hit.entry && hit.entry.translation) {
              return {
                translation: hit.entry.translation,
                srcLang: hit.entry.srcLang || '',
                provider: hit.entry.provider || 'Google Translate',
                cached: true,
              };
            }
          } catch (_) {}
        }
        if (!isOnline) return null;
        return translateOnlineChain(text, 'auto', locale).catch(() => null);
      })();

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
        const dict = found.dictionary;
        const canUseIdGloss =
          found.fromTechDb &&
          targetBase === 'id' &&
          dict.idGloss &&
          (isCloseHeadwordMatch(text, dict.word) ||
            dict.matchType === 'exact' ||
            dict.matchType === 'alias' ||
            dict.matchType === 'compact' ||
            dict.matchType === 'stem');

        let inlineTranslation = '';
        let inlineSrc = isLikelyIndonesian ? 'id' : 'en';
        let needsTranslation = false;

        if (canUseIdGloss) {
          inlineTranslation = dict.idGloss;
          inlineSrc = 'en';
        } else {
          const trRes = await Promise.race([
            trPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
          ]);
          if (trRes && trRes.translation && !isSameNormalizedText(trRes.translation, text)) {
            inlineTranslation = trRes.translation;
            inlineSrc = trRes.srcLang || inlineSrc;
            if (cacheEnabled && !trRes.cached) {
              wasmCachePut(
                'translate',
                text,
                locale,
                {
                  translation: trRes.translation,
                  srcLang: inlineSrc,
                  dictionary: null,
                  provider: trRes.provider || 'Google Translate',
                },
                maxEntries
              ).catch(() => {});
            }
          } else if (isOnline && !trRes) {
            needsTranslation = true;
            // Let trPromise finish quietly so the result warms WASM cache
            trPromise.then((late) => {
              if (cacheEnabled && late && late.translation && !late.cached && !isSameNormalizedText(late.translation, text)) {
                wasmCachePut(
                  'translate',
                  text,
                  locale,
                  {
                    translation: late.translation,
                    srcLang: late.srcLang || inlineSrc,
                    dictionary: null,
                    provider: late.provider || 'Google Translate',
                  },
                  maxEntries
                ).catch(() => {});
              }
            }).catch(() => {});
          }
        }

        const note = await lookupTermNote(text, null, dict.word).catch(() => null);
        return {
          ok: true,
          dictionary: dict,
          translation: inlineTranslation,
          srcLang: inlineSrc,
          needsTranslation,
          note,
          cached: Boolean(found.cached),
          fromTechDb: Boolean(found.fromTechDb),
        };
      }

      // Last fallback: Translate if every dictionary provider missed
      if (isOnline) {
        try {
          const tr = await trPromise;
          if (tr && tr.translation && !isSameNormalizedText(tr.translation, text)) {
            if (cacheEnabled && !tr.cached) {
              wasmCachePut(
                'translate',
                text,
                locale,
                {
                  translation: tr.translation,
                  srcLang: tr.srcLang || '',
                  dictionary: null,
                  provider: tr.provider || 'Google Translate',
                },
                maxEntries
              ).catch(() => {});
            }
            const note = await lookupTermNote(text).catch(() => null);
            return {
              ok: true,
              dictionary: null,
              translation: tr.translation,
              srcLang: tr.srcLang || '',
              provider: `${tr.provider} (fallback)`,
              note,
              cached: Boolean(tr.cached),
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
  const res = await handleTranslateFastCore(payload);
  if (res && res.ok && !res.localMiss) {
    const text = String((payload && payload.text) || '').trim();
    const altWord = res.dictionary && res.dictionary.word ? res.dictionary.word : null;
    try {
      res.note = await lookupTermNote(text, null, altWord);
    } catch (_) {
      res.note = null;
    }
  }
  return res;
}

async function handleTranslateFastCore(payload) {
  const text = String(payload.text || '').trim();
  const sourceLang = payload.sourceLang || 'auto';
  const targetLang = cleanTargetLang(payload.targetLang || 'en');
  const targetBase = normalizeLang(targetLang);
  const wordsCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const maxDictWords = Math.max(1, Number(payload.dictionaryWordsAmount) || 1);
  const techDictionaryEnabled = payload.techDictionaryEnabled !== false;
  const localOnly = Boolean(payload.localOnly);
  const isDictionaryFirst =
    payload.dictionaryLookupForSingleWord !== false && wordsCount <= maxDictWords;
  const cacheEnabled = payload.translationCacheEnabled !== false;
  const maxEntries = Number(payload.translationCacheMaxEntries) || 2000;
  // Local AI is strictly opt-in (disabled by default — user has no local LLM)
  const localAiEnabled = payload.localAiEnabled === true && (payload.localAiProvider || 'off') !== 'off';
  const fallbackMs = Math.max(400, Number(payload.localAiFallbackTimeoutMs) || 1200);

  if (!text) return { ok: false, error: 'Empty text' };

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  // Fast translate-only mode (used to backfill inline translation onto a dictionary card without re-running dict lookup)
  if (payload.translateOnly === true) {
    if (cacheEnabled) {
      try {
        const hit = await wasmCacheGet('translate', text, targetLang, false);
        if (hit && hit.hit && hit.entry && hit.entry.translation) {
          return {
            ok: true,
            translation: hit.entry.translation,
            srcLang: hit.entry.srcLang || '',
            provider: hit.entry.provider || 'Google Translate',
            cached: true,
          };
        }
      } catch (_) {}
    }
    if (!isOnline) return { ok: false, error: 'Offline' };
    const trOnlyKey = `tr_only|${targetLang.toLowerCase()}|${sourceLang.toLowerCase()}|${text.toLowerCase()}`;
    if (inFlightTranslations.has(trOnlyKey)) {
      return inFlightTranslations.get(trOnlyKey);
    }
    const trWork = (async () => {
      try {
        const tr = await translateOnlineChain(text, sourceLang, targetLang).catch(() => null);
        if (!tr || !tr.translation) return { ok: false, error: 'No translation found' };
        if (cacheEnabled && !isSameNormalizedText(tr.translation, text)) {
          wasmCachePut(
            'translate',
            text,
            targetLang,
            {
              translation: tr.translation,
              srcLang: tr.srcLang || '',
              dictionary: null,
              provider: tr.provider || 'Google Translate',
            },
            maxEntries
          ).catch(() => {});
        }
        return {
          ok: true,
          translation: tr.translation,
          srcLang: tr.srcLang || '',
          provider: tr.provider || 'Google Translate',
          cached: false,
        };
      } finally {
        inFlightTranslations.delete(trOnlyKey);
      }
    })();
    inFlightTranslations.set(trOnlyKey, trWork);
    return trWork;
  }

  // Single-call Rust/WASM preflight: classification + queryKeys + translation cache + per-provider cache/miss states
  const rawProviders = await getStoredDictionaryProviders(payload.dictionaryProviders);
  const preflight = await runDictPreflight(text, targetLang, rawProviders, cacheEnabled);
  const preflightIndonesian = sourceLang === 'id'
    ? true
    : (preflight ? Boolean(preflight.isLikelyIndonesian) : await detectLikelyIndonesian(text, payload));

  // Local-only speculative prefetch: SQLite + WASM LRU cache only (zero wasted network quota!)
  if (localOnly) {
    if (isDictionaryFirst) {
      const localDictHit = await lookupDictionaryByPriority(text, {
        locale: targetLang,
        maxChars: Number(payload.maxChars) || 350,
        isSingleWord: wordsCount === 1,
        isLikelyIndonesian: preflightIndonesian,
        techDictionaryEnabled,
        providers: rawProviders,
        cacheEnabled,
        maxEntries,
        localOnly: true,
        preflight,
      }).catch(() => null);
      if (localDictHit && localDictHit.dictionary) {
        const dict = localDictHit.dictionary;
        const canUseIdGloss =
          localDictHit.fromTechDb &&
          targetBase === 'id' &&
          dict.idGloss &&
          (isCloseHeadwordMatch(text, dict.word) ||
            dict.matchType === 'exact' ||
            dict.matchType === 'alias' ||
            dict.matchType === 'compact' ||
            dict.matchType === 'stem');
        let cachedTr = '';
        let cachedSrc = preflightIndonesian ? 'id' : 'en';
        if (canUseIdGloss) {
          cachedTr = dict.idGloss;
        } else if (preflight && preflight.cachedTranslation && preflight.cachedTranslation.translation) {
          if (!isSameNormalizedText(preflight.cachedTranslation.translation, text)) {
            cachedTr = preflight.cachedTranslation.translation;
            cachedSrc = preflight.cachedTranslation.srcLang || cachedSrc;
          }
        }
        return {
          ok: true,
          displayMode: 'dictionary_first',
          translation: cachedTr,
          srcLang: cachedSrc,
          dictionary: dict,
          provider: dict.source || 'Dictionary',
          cached: Boolean(localDictHit.cached),
          fuzzy: false,
          fromTechDb: Boolean(localDictHit.fromTechDb),
          needsTranslation: !cachedTr,
        };
      }
    }
    if (preflight && preflight.cachedTranslation && preflight.cachedTranslation.translation) {
      const ct = preflight.cachedTranslation;
      return {
        ok: true,
        displayMode: isDictionaryFirst ? 'translate_fallback' : 'translate_first',
        translation: ct.translation,
        srcLang: ct.srcLang || '',
        dictionary: ct.dictionary || null,
        provider: ct.provider || 'Google Translate',
        cached: true,
        fuzzy: false,
        fromTechDb: false,
      };
    }
    return { ok: false, localMiss: true };
  }

  // Path A: Dictionary-first for selections matching "Max words for dictionary popup" (overlapping dict + translate in parallel!)
  if (isDictionaryFirst) {
    const isLikelyIndonesian = preflightIndonesian;

    // Check fast local SQLite first (0ms) using precomputed queryKeys
    if (techDictionaryEnabled && isEligibleTechQuery(text)) {
      const ordered = resolveProviderOrder(rawProviders, {
        isLikelyIndonesian,
        techDictionaryEnabled,
        isEligibleForTech: true,
      });
      if (ordered[0] && ordered[0].id === 'tech_sqlite') {
        const localHit = await lookupTechTerm(text, preflight ? preflight.queryKeys : null).catch(() => null);
        if (localHit) {
          const isLooseAliasStem =
            localHit.matchType === 'alias_stem' &&
            !localHit.isUser &&
            !isCloseHeadwordMatch(text, localHit.word);
          if (!isLooseAliasStem) {
            const canUseIdGloss =
              targetBase === 'id' &&
              localHit.idGloss &&
              (isCloseHeadwordMatch(text, localHit.word) ||
                localHit.matchType === 'exact' ||
                localHit.matchType === 'alias' ||
                localHit.matchType === 'compact' ||
                localHit.matchType === 'stem');
            return {
              ok: true,
              displayMode: 'dictionary_first',
              translation: canUseIdGloss ? localHit.idGloss : '',
              srcLang: 'en',
              dictionary: localHit,
              provider: localHit.source || 'Tech DB',
              cached: false,
              fuzzy: false,
              fromTechDb: true,
              needsTranslation: !canUseIdGloss,
            };
          }
        }
      }
    }

    // Overlap parallel dictionary race AND secondary translation simultaneously!
    const trAbort = new AbortController();
    const cachedTrEntry = preflight && preflight.cachedTranslation;
    const trPromise = cachedTrEntry && cachedTrEntry.translation
      ? Promise.resolve({
          translation: cachedTrEntry.translation,
          srcLang: cachedTrEntry.srcLang || '',
          provider: cachedTrEntry.provider || 'Google Translate',
          cached: true,
        })
      : (isOnline
          ? translateOnlineChain(text, sourceLang, targetLang, trAbort.signal).catch(() => null)
          : Promise.resolve(null));

    const dictHit = await lookupDictionaryByPriority(text, {
      locale: targetLang,
      maxChars: Number(payload.maxChars) || 350,
      isSingleWord: wordsCount === 1,
      isLikelyIndonesian,
      techDictionaryEnabled,
      providers: rawProviders,
      cacheEnabled,
      maxEntries,
      preflight,
    }).catch(() => null);

    if (dictHit && dictHit.dictionary) {
      const dict = dictHit.dictionary;
      const canUseIdGloss =
        dictHit.fromTechDb &&
        targetBase === 'id' &&
        dict.idGloss &&
        (isCloseHeadwordMatch(text, dict.word) ||
          dict.matchType === 'exact' ||
          dict.matchType === 'alias' ||
          dict.matchType === 'compact' ||
          dict.matchType === 'stem');

      if (canUseIdGloss) {
        trAbort.abort();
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

      // Secondary translation was already running in parallel — give it up to 1200ms without aborting cache write
      let secondaryTranslation = '';
      let secondarySrc = isLikelyIndonesian ? 'id' : 'en';
      let needsTranslation = false;
      if (isOnline) {
        const trRes = await Promise.race([
          trPromise,
          new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
        ]);
        if (trRes && trRes.translation) {
          secondarySrc = trRes.srcLang || secondarySrc;
          if (!isSameNormalizedText(trRes.translation, text)) {
            secondaryTranslation = trRes.translation;
            if (cacheEnabled && !trRes.cached) {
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
        } else if (!trRes) {
          needsTranslation = true;
          trPromise.then((late) => {
            if (cacheEnabled && late && late.translation && !late.cached && !isSameNormalizedText(late.translation, text)) {
              wasmCachePut(
                'translate',
                text,
                targetLang,
                {
                  translation: late.translation,
                  srcLang: late.srcLang || secondarySrc,
                  dictionary: null,
                  provider: late.provider || 'Google Translate',
                },
                maxEntries
              ).catch(() => {});
            }
          }).catch(() => {});
        }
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
        needsTranslation,
      };
    }

    // All dictionary providers missed — reuse the already in-flight trPromise!
    const fallbackTr = await trPromise;
    if (fallbackTr && fallbackTr.translation) {
      if (cacheEnabled && !fallbackTr.cached) {
        wasmCachePut(
          'translate',
          text,
          targetLang,
          {
            translation: fallbackTr.translation,
            srcLang: fallbackTr.srcLang || '',
            dictionary: null,
            provider: fallbackTr.provider || 'Google Translate',
          },
          maxEntries
        ).catch(() => {});
      }
      return {
        ok: true,
        displayMode: 'translate_fallback',
        translation: fallbackTr.translation,
        srcLang: fallbackTr.srcLang || '',
        dictionary: null,
        provider: fallbackTr.provider || 'Google Translate',
        cached: Boolean(fallbackTr.cached),
        fuzzy: false,
        fromTechDb: false,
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

// ====================================
// Streaming Parallel Fan-Out Port (MV3)
// ====================================

chrome.runtime.onConnect.addListener((port) => {
  if (!port || port.name !== 'selecton-lookup-stream') return;

  let masterController = null;
  let disconnected = false;

  function safePost(msg) {
    if (disconnected) return;
    try {
      port.postMessage(msg);
    } catch (_) {
      disconnected = true;
      if (masterController) {
        try { masterController.abort(); } catch (_) {}
      }
    }
  }

  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (masterController) {
      try { masterController.abort(); } catch (_) {}
      masterController = null;
    }
  });

  port.onMessage.addListener(async (msg) => {
    if (!msg || msg.type !== 'start_fanout') return;
    if (masterController) {
      try { masterController.abort(); } catch (_) {}
    }
    masterController = new AbortController();
    const signal = masterController.signal;
    const payload = msg.payload || {};

    const text = String(payload.text || '').trim();
    if (!text) {
      safePost({ type: 'done' });
      return;
    }

    const mode = payload.mode === 'dictionary' ? 'dictionary' : 'translate';
    const sourceLang = payload.sourceLang || 'auto';
    const targetLang = cleanTargetLang(payload.targetLang || payload.locale || 'en');
    const langBase = normalizeLang(targetLang);
    const maxChars = Number(payload.maxChars) || 350;
    const cacheEnabled = payload.translationCacheEnabled !== false && payload.cacheEnabled !== false;
    const maxEntries = Number(payload.translationCacheMaxEntries || payload.cacheMaxEntries) || 2000;
    const techDictionaryEnabled = payload.techDictionaryEnabled !== false;
    const localAiEnabled = payload.localAiEnabled === true && (payload.localAiProvider || 'off') !== 'off';
    const enabledTrProviders = await getStoredTranslationProviders();
    const useMultiTrProviders = enabledTrProviders.length > 1;
    const wordsCount = text.split(/\s+/).filter(Boolean).length;
    const maxDictWords = Math.max(1, Number(payload.dictionaryWordsAmount) || 1);
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const isShortForDict =
      mode === 'dictionary' || (payload.dictionaryLookupForSingleWord !== false && wordsCount <= maxDictWords);

    const rawProviders = await getStoredDictionaryProviders(payload.dictionaryProviders);
    const preflight = await runDictPreflight(text, targetLang, rawProviders, cacheEnabled);
    if (signal.aborted) return;

    const isLikelyIndonesian =
      sourceLang === 'id'
        ? true
        : (preflight ? Boolean(preflight.isLikelyIndonesian) : await detectLikelyIndonesian(text, payload));
    if (signal.aborted) return;

    const cleanTerm = (preflight && preflight.cleanTerm) || (wordsCount === 1 ? (stripEdgePunctuation(text) || text.trim()) : text.trim());
    const normTerm = (preflight && preflight.normTerm) || cleanTerm.toLowerCase();
    const providerStates = (preflight && preflight.providerStates) || {};
    const queryKeys = (preflight && preflight.queryKeys) || null;
    const cachedTranslation = preflight && preflight.cachedTranslation;

    const tasks = [];

    if (isShortForDict) {
      const ordered = resolveProviderOrder(rawProviders, {
        isLikelyIndonesian,
        techDictionaryEnabled,
        isEligibleForTech: isEligibleTechQuery(text),
      });
      const ctx = {
        text,
        cleanTerm,
        normTerm,
        wordCount: wordsCount,
        langBase,
        maxChars,
        isLikelyIndonesian,
        cacheEnabled,
        maxEntries,
        providerStates,
        queryKeys,
      };

      ordered.forEach((provider, idx) => {
        if (provider.id === 'oxford' && wordsCount > 3) return;
        if ((provider.id === 'kbbi' || provider.id === 'free_dict' || provider.id === 'wiktionary') && wordsCount > 2) {
          return;
        }
        tasks.push({
          id: provider.id,
          label: getProviderShortLabel(provider),
          priority: idx,
          kind: 'dictionary',
          run: async () => {
            const res = await runSingleDictionaryProvider(provider, ctx, signal, { allowNetwork: isOnline });
            if (!res || !res.dictionary) return null;
            return {
              cached: Boolean(res.cached),
              fromTechDb: Boolean(res.fromTechDb),
              data: res.dictionary,
            };
          },
        });
      });

      // Also fetch Translate in parallel so users can compare or see inline translation
      if (useMultiTrProviders) {
        enabledTrProviders.forEach((trProv, idx) => {
          const taskId = `translate_${trProv.id}`;
          const cacheLangKey = `${trProv.id}:${targetLang}`;
          tasks.push({
            id: taskId,
            label: getTranslationProviderLabel(trProv),
            priority: 900 + idx,
            kind: 'translation',
            run: async () => {
              if (cacheEnabled) {
                try {
                  const hit = await wasmCacheGet('tr_prov', text, cacheLangKey, false);
                  if (hit && hit.hit && hit.entry && hit.entry.translation) {
                    return {
                      cached: true,
                      fromTechDb: false,
                      data: {
                        translation: hit.entry.translation,
                        srcLang: hit.entry.srcLang || '',
                        provider: hit.entry.provider || trProv.name,
                      },
                    };
                  }
                } catch (_) {}
              }
              if (!isOnline) return null;
              const tr = await runSingleTranslationProvider(trProv, text, sourceLang, targetLang, signal).catch(() => null);
              if (!tr || !tr.translation) return null;
              if (cacheEnabled && !isSameNormalizedText(tr.translation, text)) {
                wasmCachePut(
                  'tr_prov',
                  text,
                  cacheLangKey,
                  {
                    translation: tr.translation,
                    srcLang: tr.srcLang || '',
                    dictionary: null,
                    provider: tr.provider || trProv.name,
                  },
                  maxEntries
                ).catch(() => {});
              }
              return { cached: false, fromTechDb: false, data: tr };
            },
          });
        });
      } else {
        tasks.push({
          id: 'translate',
          label: 'Translate',
          priority: 900,
          kind: 'translation',
          run: async () => {
            if (cachedTranslation && cachedTranslation.translation) {
              return {
                cached: true,
                fromTechDb: false,
                data: {
                  translation: cachedTranslation.translation,
                  srcLang: cachedTranslation.srcLang || '',
                  provider: cachedTranslation.provider || 'Google Translate',
                },
              };
            }
            if (!isOnline) {
              if (localAiEnabled) {
                const ai = await translateViaLocalAi(text, sourceLang, targetLang, payload).catch(() => null);
                if (ai && ai.translation) return { cached: false, fromTechDb: false, data: ai };
              }
              return null;
            }
            const tr = await translateOnlineChain(text, sourceLang, targetLang, signal, enabledTrProviders).catch(() => null);
            if (!tr || !tr.translation) return null;
            if (cacheEnabled && !isSameNormalizedText(tr.translation, text)) {
              wasmCachePut(
                'translate',
                text,
                targetLang,
                {
                  translation: tr.translation,
                  srcLang: tr.srcLang || '',
                  dictionary: null,
                  provider: tr.provider || 'Google Translate',
                },
                maxEntries
              ).catch(() => {});
            }
            return { cached: false, fromTechDb: false, data: tr };
          },
        });
      }
    } else {
      // Long-phrase Translate fan-out: parallel across enabled providers (if 2+), SQLite (<=4 words), and optional Local AI
      if (useMultiTrProviders) {
        enabledTrProviders.forEach((trProv, idx) => {
          const taskId = `translate_${trProv.id}`;
          const cacheLangKey = `${trProv.id}:${targetLang}`;
          tasks.push({
            id: taskId,
            label: getTranslationProviderLabel(trProv),
            priority: idx,
            kind: 'translation',
            run: async () => {
              if (cacheEnabled) {
                try {
                  const hit = await wasmCacheGet('tr_prov', text, cacheLangKey, false);
                  if (hit && hit.hit && hit.entry && hit.entry.translation) {
                    return {
                      cached: true,
                      fromTechDb: false,
                      data: {
                        translation: hit.entry.translation,
                        srcLang: hit.entry.srcLang || '',
                        provider: hit.entry.provider || trProv.name,
                      },
                    };
                  }
                } catch (_) {}
              }
              if (!isOnline) return null;
              const tr = await runSingleTranslationProvider(trProv, text, sourceLang, targetLang, signal).catch(() => null);
              if (!tr || !tr.translation) return null;
              if (cacheEnabled) {
                wasmCachePut(
                  'tr_prov',
                  text,
                  cacheLangKey,
                  {
                    translation: tr.translation,
                    srcLang: tr.srcLang || '',
                    dictionary: null,
                    provider: tr.provider || trProv.name,
                  },
                  maxEntries
                ).catch(() => {});
              }
              return { cached: false, fromTechDb: false, data: tr };
            },
          });
        });
      } else {
        tasks.push({
          id: 'translate',
          label: 'Translate',
          priority: 0,
          kind: 'translation',
          run: async () => {
            if (cachedTranslation && cachedTranslation.translation) {
              return {
                cached: true,
                fromTechDb: false,
                data: {
                  translation: cachedTranslation.translation,
                  srcLang: cachedTranslation.srcLang || '',
                  provider: cachedTranslation.provider || 'Google Translate',
                },
              };
            }
            if (!isOnline) return null;
            const tr = await translateOnlineChain(text, sourceLang, targetLang, signal, enabledTrProviders).catch(() => null);
            if (!tr || !tr.translation) return null;
            if (cacheEnabled) {
              wasmCachePut(
                'translate',
                text,
                targetLang,
                {
                  translation: tr.translation,
                  srcLang: tr.srcLang || '',
                  dictionary: null,
                  provider: tr.provider || 'Google Translate',
                },
                maxEntries
              ).catch(() => {});
            }
            return { cached: false, fromTechDb: false, data: tr };
          },
        });
      }

      if (techDictionaryEnabled && isEligibleTechQuery(text)) {
        tasks.push({
          id: 'tech_sqlite',
          label: 'Tech DB',
          priority: 100,
          kind: 'dictionary',
          run: async () => {
            const techDict = await lookupTechTerm(text, queryKeys).catch(() => null);
            if (!techDict) return null;
            return { cached: false, fromTechDb: true, data: techDict };
          },
        });
      }

      if (localAiEnabled) {
        tasks.push({
          id: 'local_ai',
          label: 'Local AI',
          priority: 101,
          kind: 'translation',
          run: async () => {
            const ai = await translateViaLocalAi(text, sourceLang, targetLang, payload).catch(() => null);
            if (!ai || !ai.translation) return null;
            return { cached: false, fromTechDb: false, data: ai };
          },
        });
      }
    }

    // Stream any saved personal note from SQLite immediately (non-blocking)
    lookupTermNote(text, queryKeys).then((note) => {
      if (note && !signal.aborted && !disconnected) {
        safePost({ type: 'note', note });
      }
    }).catch(() => {});

    safePost({
      type: 'meta',
      order: tasks.map((t) => ({ id: t.id, label: t.label, priority: t.priority, kind: t.kind })),
    });

    await Promise.allSettled(
      tasks.map(async (task) => {
        try {
          const out = await task.run();
          if (signal.aborted || disconnected) return;
          if (out) {
            safePost({
              type: 'result',
              id: task.id,
              label: task.label,
              priority: task.priority,
              kind: task.kind,
              cached: Boolean(out.cached),
              fromTechDb: Boolean(out.fromTechDb),
              data: out.data,
            });
          } else {
            safePost({ type: 'miss', id: task.id });
          }
        } catch (_) {
          if (!signal.aborted && !disconnected) {
            safePost({ type: 'miss', id: task.id });
          }
        }
      })
    );

    if (!signal.aborted && !disconnected) {
      safePost({ type: 'done' });
    }
  });
});
