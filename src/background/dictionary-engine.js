// Dictionary providers engine: WASM response parsing, miss cache & parallel priority race
import {
  fetchTextWithTimeout,
  normalizeLang,
  stripEdgePunctuation,
  isEligibleTechQuery,
  isNavigatorOnline,
  isGtxInCooldown,
  triggerGtxCooldown,
} from './http-utils.js';
import {
  DEFAULT_DICTIONARY_PROVIDERS,
  resolveProviderOrder,
  raceProvidersByPriority,
  parseOxfordLanguagesResponse,
  parseCustomProviderResponse,
  buildCustomProviderRequest,
} from './dict-providers.js';
import { lookupTechTerm } from './tech-db.js';
import { isCloseHeadwordMatch } from './translate-providers.js';
import {
  wasmAnalyzeAndConvert,
  wasmCacheGet,
  wasmCachePut,
  wasmParseDictResponse,
  wasmDictPreflight,
  wasmMissPut,
  wasmMissClear,
} from './wasm-bridge.js';

export function recordProviderMiss(providerId, normKey) {
  if (providerId === 'tech_sqlite') return;
  wasmMissPut(providerId, normKey).catch(() => {});
}

export function clearProviderMissCache() {
  wasmMissClear().catch(() => {});
}

function providerIdIsShortDict(id) {
  return id === 'kbbi' || id === 'free_dict' || id === 'wiktionary';
}

export function providerCacheLangKey(provider, langBase) {
  if (provider.id === 'wikipedia') return `${provider.id}:${langBase || 'en'}`;
  return provider.id;
}

async function parseViaWasmOrFallback(req, fallbackFn) {
  try {
    return await wasmParseDictResponse(req);
  } catch (_) {
    return typeof fallbackFn === 'function' ? fallbackFn() : null;
  }
}

async function fetchFreeDictionary(word, timeoutMs = 2000, signal = null) {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`;
  const rawJson = await fetchTextWithTimeout(url, {}, timeoutMs, signal);
  const parsed = await parseViaWasmOrFallback(
    { provider: 'free_dict', word, rawJson },
    () => parseCustomProviderResponse(JSON.parse(rawJson), { name: 'Free Dictionary' }, word)
  );
  if (!parsed) throw new Error('No Free Dictionary entry');
  return parsed;
}

async function fetchIdWiktionaryMediaWiki(word, timeoutMs = 2200, signal = null) {
  const url = `https://id.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=600&format=json&formatversion=2&titles=${encodeURIComponent(
    word.trim().toLowerCase()
  )}`;
  const rawJson = await fetchTextWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs, signal);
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
  if (cleanLang === 'id') return fetchIdWiktionaryMediaWiki(word, timeoutMs, signal);
  const url = `https://${cleanLang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word.toLowerCase())}`;
  const rawJson = await fetchTextWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs, signal);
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
  const parsed = await wasmParseDictResponse({ provider: 'wikipedia', word: text, rawJson, lang: cleanLang });
  if (!parsed) throw new Error('No Wikipedia extract');
  return parsed;
}

async function fetchOxfordLanguages(word, timeoutMs = 2200, signal = null) {
  if (isGtxInCooldown()) throw new Error('gtx in 429 cooldown');
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=en&dt=md&dt=ss&dt=rm&dj=1&q=${encodeURIComponent(word)}`;
  try {
    const rawJson = await fetchTextWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs, signal);
    const parsed = await parseViaWasmOrFallback(
      { provider: 'oxford', word, rawJson, lang: 'en' },
      () => parseOxfordLanguagesResponse(JSON.parse(rawJson), word)
    );
    if (!parsed) throw new Error('No Oxford Languages entry');
    return parsed;
  } catch (err) {
    if (err && err.status === 429) triggerGtxCooldown();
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

export async function getStoredDictionaryProviders(passedProviders) {
  if (Array.isArray(passedProviders) && passedProviders.length > 0) return passedProviders;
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

export async function runDictPreflight(text, targetLang, rawProviders, cacheEnabled, translationProviders = []) {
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
      translationProviders: (translationProviders || []).map((tp) => ({
        id: tp.id,
        cacheKey: `${tp.id}:${targetLang}`,
      })),
    });
  } catch (_) {
    return null;
  }
}

export async function detectLikelyIndonesian(text, payload = {}) {
  if (payload.isLikelyIndonesian === true) return true;
  if (payload.isLikelyIndonesian === false) return false;
  try {
    const analysis = await wasmAnalyzeAndConvert({ text });
    return Boolean(analysis && analysis.classification && analysis.classification.isLikelyIndonesian);
  } catch (_) {
    return false;
  }
}

export async function runSingleDictionaryProvider(provider, ctx, signal = null, { allowNetwork = true } = {}) {
  const { text, cleanTerm, normTerm, wordCount, langBase, maxChars, isLikelyIndonesian, cacheEnabled, maxEntries, providerStates, queryKeys } = ctx;

  if (provider.id === 'tech_sqlite') {
    try {
      const techDict = await lookupTechTerm(text, queryKeys || null);
      if (techDict) return { dictionary: techDict, cached: false, fromTechDb: true };
    } catch (_) {}
    return null;
  }

  if (provider.id === 'oxford' && wordCount > 3) return null;
  if (providerIdIsShortDict(provider.id) && wordCount > 2) return null;

  const pCacheKey = providerCacheLangKey(provider, langBase);
  const preState = providerStates && providerStates[provider.id];

  if (preState) {
    if (preState.cached) return { dictionary: preState.cached, cached: true, fromTechDb: false };
    if (!allowNetwork || preState.missed) return null;
  } else if (cacheEnabled) {
    try {
      const cached = await wasmCacheGet('dict_prov', cleanTerm, pCacheKey, false);
      if (cached && cached.hit && cached.entry && cached.entry.dictionary) {
        return { dictionary: cached.entry.dictionary, cached: true, fromTechDb: false };
      }
    } catch (_) {}
    if (!allowNetwork) return null;
  }

  if (!allowNetwork || (signal && signal.aborted)) return null;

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
          result = await fetchWikipediaSummary(cleanTerm, primaryWiki === 'en' ? 'id' : 'en', maxChars, 2000, signal);
        }
        break;
      }
      default:
        if (provider.url) result = await fetchCustomDictionaryProvider(provider, cleanTerm, 2400, signal);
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

  if (!(signal && signal.aborted)) recordProviderMiss(pCacheKey, normTerm);
  return null;
}

export async function lookupDictionaryByPriority(text, opts = {}) {
  const locale = opts.locale || 'en';
  const langBase = normalizeLang(locale || 'en');
  const maxChars = Number(opts.maxChars) || 350;
  const cacheEnabled = opts.cacheEnabled !== false;
  const maxEntries = Number(opts.maxEntries) || 2000;
  const techDictionaryEnabled = opts.techDictionaryEnabled !== false;
  const localOnly = Boolean(opts.localOnly);
  const isEligibleForTech = isEligibleTechQuery(text);
  const isOnline = isNavigatorOnline();

  const rawProviders = await getStoredDictionaryProviders(opts.providers);
  const preflight = opts.preflight || await runDictPreflight(text, locale, rawProviders, cacheEnabled);
  const isLikelyIndonesian = opts.isLikelyIndonesian !== undefined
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

  // Fast path: #1 tech_sqlite synchronously (0-2ms), holding loose alias_stem mismatches as fallback
  let remaining = ordered;
  let deferredTechHit = null;
  if (ordered[0].id === 'tech_sqlite') {
    const localHit = await runSingleDictionaryProvider(ordered[0], ctx, null, { allowNetwork: false });
    if (localHit && localHit.dictionary) {
      const d = localHit.dictionary;
      const isLooseAliasStem = d.matchType === 'alias_stem' && !d.isUser && !isCloseHeadwordMatch(text, d.word);
      if (!isLooseAliasStem) return localHit;
      deferredTechHit = localHit;
    }
    remaining = ordered.slice(1);
  }

  if (remaining.length === 0) return deferredTechHit;

  if (localOnly || !isOnline) {
    for (const p of remaining) {
      const hit = await runSingleDictionaryProvider(p, ctx, null, { allowNetwork: false });
      if (hit) return hit;
    }
    return deferredTechHit;
  }

  const eligibleOnline = remaining.filter((p) => {
    if (p.id === 'tech_sqlite') return true;
    if (p.id === 'oxford' && wordCount > 3) return false;
    if (providerIdIsShortDict(p.id) && wordCount > 2) return false;
    const st = providerStates[p.id];
    return !(st && st.missed);
  });
  if (eligibleOnline.length === 0) return deferredTechHit;

  const topState = providerStates[eligibleOnline[0].id];
  if (topState && topState.cached) {
    return { dictionary: topState.cached, cached: true, fromTechDb: false };
  }

  const firstBatch = eligibleOnline.slice(0, 4);
  const restBatch = eligibleOnline.slice(4);
  const firstRace = await raceProvidersByPriority(
    firstBatch.map((p) => ({ id: p.id, run: (sig) => runSingleDictionaryProvider(p, ctx, sig, { allowNetwork: true }) })),
    { hedgeDelayMs: 900, parentSignal: opts.signal || null }
  );
  if (firstRace && firstRace.result) return firstRace.result;

  if (restBatch.length > 0 && !(opts.signal && opts.signal.aborted)) {
    const restRace = await raceProvidersByPriority(
      restBatch.map((p) => ({ id: p.id, run: (sig) => runSingleDictionaryProvider(p, ctx, sig, { allowNetwork: true }) })),
      { hedgeDelayMs: 900, parentSignal: opts.signal || null }
    );
    if (restRace && restRace.result) return restRace.result;
  }

  return deferredTechHit;
}
