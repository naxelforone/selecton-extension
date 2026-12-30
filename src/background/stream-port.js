// Streaming parallel multi-source fan-out port (`selecton-lookup-stream`)
import {
  normalizeLang,
  cleanTargetLang,
  stripEdgePunctuation,
  isEligibleTechQuery,
  isSameNormalizedText,
  isNavigatorOnline,
} from './http-utils.js';
import { translateViaLocalAi } from './local-ai.js';
import {
  getStoredTranslationProviders,
  runSingleTranslationProvider,
  translateOnlineChain,
} from './translation-engine.js';
import {
  getStoredDictionaryProviders,
  runDictPreflight,
  detectLikelyIndonesian,
  runSingleDictionaryProvider,
} from './dictionary-engine.js';
import { lookupTechTerm, lookupTermNote } from './tech-db.js';
import { resolveProviderOrder, getProviderShortLabel } from './dict-providers.js';
import { getTranslationProviderLabel } from './translate-providers.js';
import { wasmCachePut } from './wasm-bridge.js';

function buildMultiProviderTranslationTask({
  trProv,
  idx,
  priorityOffset,
  text,
  sourceLang,
  targetLang,
  cacheEnabled,
  maxEntries,
  isOnline,
  signal,
  trProviderStates,
  skipSameText,
}) {
  const taskId = `translate_${trProv.id}`;
  const cacheLangKey = `${trProv.id}:${targetLang}`;
  return {
    id: taskId,
    label: getTranslationProviderLabel(trProv),
    priority: priorityOffset + idx,
    kind: 'translation',
    run: async () => {
      const preHit = trProviderStates && trProviderStates[trProv.id];
      if (preHit && preHit.translation) {
        return {
          cached: true,
          fromTechDb: false,
          data: {
            translation: preHit.translation,
            srcLang: preHit.srcLang || '',
            provider: preHit.provider || trProv.name,
          },
        };
      }
      if (!isOnline) return null;
      const tr = await runSingleTranslationProvider(trProv, text, sourceLang, targetLang, signal).catch(() => null);
      if (!tr || !tr.translation) return null;
      if (cacheEnabled && (!skipSameText || !isSameNormalizedText(tr.translation, text))) {
        wasmCachePut(
          'tr_prov',
          text,
          cacheLangKey,
          { translation: tr.translation, srcLang: tr.srcLang || '', dictionary: null, provider: tr.provider || trProv.name },
          maxEntries
        ).catch(() => {});
      }
      return { cached: false, fromTechDb: false, data: tr };
    },
  };
}

export function registerLookupStreamPort() {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== 'selecton-lookup-stream') return;

    let masterController = null;
    let disconnected = false;

    const safePost = (msg) => {
      if (disconnected) return;
      try {
        port.postMessage(msg);
      } catch (_) {
        disconnected = true;
        if (masterController) {
          try { masterController.abort(); } catch (_) {}
        }
      }
    };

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
      const isOnline = isNavigatorOnline();
      const isShortForDict =
        mode === 'dictionary' || (payload.dictionaryLookupForSingleWord !== false && wordsCount <= maxDictWords);

      const rawProviders = await getStoredDictionaryProviders(payload.dictionaryProviders);
      // Single-call Rust/WASM preflight fetches BOTH dict provider & multi-provider translation caches
      const preflight = await runDictPreflight(
        text,
        targetLang,
        rawProviders,
        cacheEnabled,
        useMultiTrProviders ? enabledTrProviders : []
      );
      if (signal.aborted) return;

      const isLikelyIndonesian =
        sourceLang === 'id'
          ? true
          : (preflight ? Boolean(preflight.isLikelyIndonesian) : await detectLikelyIndonesian(text, payload));
      if (signal.aborted) return;

      const cleanTerm = (preflight && preflight.cleanTerm) || (wordsCount === 1 ? (stripEdgePunctuation(text) || text.trim()) : text.trim());
      const normTerm = (preflight && preflight.normTerm) || cleanTerm.toLowerCase();
      const providerStates = (preflight && preflight.providerStates) || {};
      const trProviderStates = (preflight && preflight.translationProviderStates) || {};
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
          if ((provider.id === 'kbbi' || provider.id === 'free_dict' || provider.id === 'wiktionary') && wordsCount > 2) return;
          tasks.push({
            id: provider.id,
            label: getProviderShortLabel(provider),
            priority: idx,
            kind: 'dictionary',
            run: async () => {
              const res = await runSingleDictionaryProvider(provider, ctx, signal, { allowNetwork: isOnline });
              if (!res || !res.dictionary) return null;
              return { cached: Boolean(res.cached), fromTechDb: Boolean(res.fromTechDb), data: res.dictionary };
            },
          });
        });

        if (useMultiTrProviders) {
          enabledTrProviders.forEach((trProv, idx) => {
            tasks.push(
              buildMultiProviderTranslationTask({
                trProv,
                idx,
                priorityOffset: 900,
                text,
                sourceLang,
                targetLang,
                cacheEnabled,
                maxEntries,
                isOnline,
                signal,
                trProviderStates,
                skipSameText: true,
              })
            );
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
                  { translation: tr.translation, srcLang: tr.srcLang || '', dictionary: null, provider: tr.provider || 'Google Translate' },
                  maxEntries
                ).catch(() => {});
              }
              return { cached: false, fromTechDb: false, data: tr };
            },
          });
        }
      } else {
        if (useMultiTrProviders) {
          enabledTrProviders.forEach((trProv, idx) => {
            tasks.push(
              buildMultiProviderTranslationTask({
                trProv,
                idx,
                priorityOffset: 0,
                text,
                sourceLang,
                targetLang,
                cacheEnabled,
                maxEntries,
                isOnline,
                signal,
                trProviderStates,
                skipSameText: false,
              })
            );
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
                  { translation: tr.translation, srcLang: tr.srcLang || '', dictionary: null, provider: tr.provider || 'Google Translate' },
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
              return techDict ? { cached: false, fromTechDb: true, data: techDict } : null;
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
              return ai && ai.translation ? { cached: false, fromTechDb: false, data: ai } : null;
            },
          });
        }
      }

      lookupTermNote(text, queryKeys).then((note) => {
        if (note && !signal.aborted && !disconnected) safePost({ type: 'note', note });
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
            if (!signal.aborted && !disconnected) safePost({ type: 'miss', id: task.id });
          }
        })
      );

      if (!signal.aborted && !disconnected) safePost({ type: 'done' });
    });
  });
}
