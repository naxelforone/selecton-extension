// Unified Dictionary + Translation lookup orchestrator (preserves inline translation on dict popups)
import {
  normalizeLang,
  cleanTargetLang,
  isSameNormalizedText,
  isEligibleTechQuery,
  isNavigatorOnline,
} from './http-utils.js';
import { translateViaLocalAi } from './local-ai.js';
import { translateOnlineChain } from './translation-engine.js';
import {
  getStoredDictionaryProviders,
  runDictPreflight,
  detectLikelyIndonesian,
  lookupDictionaryByPriority,
} from './dictionary-engine.js';
import { lookupTechTerm, lookupTermNote } from './tech-db.js';
import { resolveProviderOrder } from './dict-providers.js';
import { isCloseHeadwordMatch } from './translate-providers.js';
import { wasmCacheGet, wasmCachePut } from './wasm-bridge.js';

const inFlightTranslations = new Map();
const inFlightDictionary = new Map();

function canUseTechIdGloss(text, dict) {
  return Boolean(
    dict &&
      dict.idGloss &&
      (isCloseHeadwordMatch(text, dict.word) ||
        dict.matchType === 'exact' ||
        dict.matchType === 'alias' ||
        dict.matchType === 'compact' ||
        dict.matchType === 'stem')
  );
}

function cacheTranslationAsync(text, targetLang, trRes, srcLang, maxEntries) {
  if (!trRes || !trRes.translation || trRes.cached || isSameNormalizedText(trRes.translation, text)) return;
  wasmCachePut(
    'translate',
    text,
    targetLang,
    {
      translation: trRes.translation,
      srcLang: trRes.srcLang || srcLang || '',
      dictionary: null,
      provider: trRes.provider || 'Google Translate',
    },
    maxEntries
  ).catch(() => {});
}

export async function handleDictionaryLookup(payload = {}) {
  const text = String(payload.text || '').trim();
  const locale = cleanTargetLang(payload.locale || 'en');
  const maxChars = Number(payload.maxChars) || 350;
  const cacheEnabled = payload.cacheEnabled !== false;
  const maxEntries = Number(payload.cacheMaxEntries) || 2000;
  const isSingleWord = payload.isSingleWord !== false;
  const techDictionaryEnabled = payload.techDictionaryEnabled !== false;
  if (!text) return { ok: false, error: 'Empty text' };

  const key = `dict|${locale.toLowerCase()}|${text.toLowerCase()}`;
  if (inFlightDictionary.has(key)) return inFlightDictionary.get(key);

  const promise = (async () => {
    try {
      const isLikelyIndonesian = await detectLikelyIndonesian(text, payload);
      const isOnline = isNavigatorOnline();
      const targetBase = normalizeLang(locale);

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
        const useIdGloss = found.fromTechDb && targetBase === 'id' && canUseTechIdGloss(text, dict);
        let inlineTranslation = '';
        let inlineSrc = isLikelyIndonesian ? 'id' : 'en';
        let needsTranslation = false;

        if (useIdGloss) {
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
            if (cacheEnabled) cacheTranslationAsync(text, locale, trRes, inlineSrc, maxEntries);
          } else if (isOnline && !trRes) {
            needsTranslation = true;
            trPromise.then((late) => {
              if (cacheEnabled) cacheTranslationAsync(text, locale, late, inlineSrc, maxEntries);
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

      if (isOnline) {
        try {
          const tr = await trPromise;
          if (tr && tr.translation && !isSameNormalizedText(tr.translation, text)) {
            if (cacheEnabled) cacheTranslationAsync(text, locale, tr, '', maxEntries);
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

export async function handleTranslateFast(payload = {}) {
  const res = await handleTranslateFastCore(payload);
  if (res && res.ok && !res.localMiss) {
    const text = String(payload.text || '').trim();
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
  const isDictionaryFirst = payload.dictionaryLookupForSingleWord !== false && wordsCount <= maxDictWords;
  const cacheEnabled = payload.translationCacheEnabled !== false;
  const maxEntries = Number(payload.translationCacheMaxEntries) || 2000;
  const localAiEnabled = payload.localAiEnabled === true && (payload.localAiProvider || 'off') !== 'off';
  const fallbackMs = Math.max(400, Number(payload.localAiFallbackTimeoutMs) || 1200);
  if (!text) return { ok: false, error: 'Empty text' };

  const isOnline = isNavigatorOnline();

  // Fast translate-only backfill (populates inline translation without re-running dictionary lookup)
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
    if (inFlightTranslations.has(trOnlyKey)) return inFlightTranslations.get(trOnlyKey);
    const trWork = (async () => {
      try {
        const tr = await translateOnlineChain(text, sourceLang, targetLang).catch(() => null);
        if (!tr || !tr.translation) return { ok: false, error: 'No translation found' };
        if (cacheEnabled) cacheTranslationAsync(text, targetLang, tr, '', maxEntries);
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

  const rawProviders = await getStoredDictionaryProviders(payload.dictionaryProviders);
  const preflight = await runDictPreflight(text, targetLang, rawProviders, cacheEnabled);
  const preflightIndonesian = sourceLang === 'id'
    ? true
    : (preflight ? Boolean(preflight.isLikelyIndonesian) : await detectLikelyIndonesian(text, payload));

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
        const useIdGloss = localDictHit.fromTechDb && targetBase === 'id' && canUseTechIdGloss(text, dict);
        let cachedTr = '';
        let cachedSrc = preflightIndonesian ? 'id' : 'en';
        if (useIdGloss) {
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

  // Path A: Dictionary-first for short selections (overlapping dict + translate)
  if (isDictionaryFirst) {
    const isLikelyIndonesian = preflightIndonesian;
    if (techDictionaryEnabled && isEligibleTechQuery(text)) {
      const ordered = resolveProviderOrder(rawProviders, {
        isLikelyIndonesian,
        techDictionaryEnabled,
        isEligibleForTech: true,
      });
      if (ordered[0] && ordered[0].id === 'tech_sqlite') {
        const localHit = await lookupTechTerm(text, preflight ? preflight.queryKeys : null).catch(() => null);
        if (localHit) {
          const isLooseAliasStem = localHit.matchType === 'alias_stem' && !localHit.isUser && !isCloseHeadwordMatch(text, localHit.word);
          if (!isLooseAliasStem) {
            const useIdGloss = targetBase === 'id' && canUseTechIdGloss(text, localHit);
            return {
              ok: true,
              displayMode: 'dictionary_first',
              translation: useIdGloss ? localHit.idGloss : '',
              srcLang: 'en',
              dictionary: localHit,
              provider: localHit.source || 'Tech DB',
              cached: false,
              fuzzy: false,
              fromTechDb: true,
              needsTranslation: !useIdGloss,
            };
          }
        }
      }
    }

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
      if (dictHit.fromTechDb && targetBase === 'id' && canUseTechIdGloss(text, dict)) {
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
            if (cacheEnabled) cacheTranslationAsync(text, targetLang, trRes, secondarySrc, maxEntries);
          }
        } else if (!trRes) {
          needsTranslation = true;
          trPromise.then((late) => {
            if (cacheEnabled) cacheTranslationAsync(text, targetLang, late, secondarySrc, maxEntries);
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

    const fallbackTr = await trPromise;
    if (fallbackTr && fallbackTr.translation) {
      if (cacheEnabled) cacheTranslationAsync(text, targetLang, fallbackTr, '', maxEntries);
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

  // Path B: Longer phrases OR all dictionary providers missed
  let techDict = null;
  if (!isDictionaryFirst && techDictionaryEnabled && isEligibleTechQuery(text)) {
    try { techDict = await lookupTechTerm(text); } catch (_) {}
  }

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

  const dedupeKey = `tr|${targetLang.toLowerCase()}|${isDictionaryFirst ? 'df' : 'tf'}|${techDict ? 't' : 'n'}|${text.toLowerCase()}`;
  if (inFlightTranslations.has(dedupeKey)) return inFlightTranslations.get(dedupeKey);

  const work = (async () => {
    try {
      let trResult = null;
      if (!isOnline) {
        if (localAiEnabled) {
          try { trResult = await translateViaLocalAi(text, sourceLang, targetLang, payload); } catch (_) {}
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
        if (localAiEnabled) {
          let timeoutHandle;
          const raceFallback = new Promise((resolve) => {
            timeoutHandle = setTimeout(() => resolve({ __slow: true }), fallbackMs);
          });
          try {
            const first = await Promise.race([onlinePromise.catch((e) => ({ __err: e })), raceFallback]);
            clearTimeout(timeoutHandle);
            if (first && !first.__slow && !first.__err) {
              trResult = first;
            } else {
              const aiPromise = translateViaLocalAi(text, sourceLang, targetLang, payload).catch(() => null);
              if (first && first.__slow) {
                const winner = await Promise.race([aiPromise.then((r) => r || null), onlinePromise.catch(() => null)]);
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

        if (trResult && techDict && targetBase === 'id' && techDict.idGloss && isSameNormalizedText(trResult.translation, text)) {
          trResult = { translation: techDict.idGloss, srcLang: 'en', provider: techDict.source || 'Tech DB' };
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

      if (cacheEnabled) cacheTranslationAsync(text, targetLang, trResult, '', maxEntries);
      return {
        ok: true,
        displayMode: isDictionaryFirst ? 'translate_fallback' : 'translate_first',
        translation: trResult.translation,
        srcLang: trResult.srcLang || '',
        dictionary: techDict || null,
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
