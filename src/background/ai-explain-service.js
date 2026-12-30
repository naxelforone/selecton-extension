// AI Explain service: reads keys solely inside background worker + Rust/WASM LRU cache & cleanup
import { cleanTargetLang } from './http-utils.js';
import {
  hashContextSnippet,
  resolveAiExplainLanguage,
  resolveAiExplainProvider,
  runAiExplain,
} from './ai-explain.js';
import { wasmCacheGet, wasmCachePut, wasmCleanAiResponse } from './wasm-bridge.js';

const inFlightAiExplain = new Map();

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

export async function handleAiExplain(payload = {}) {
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
  if (inFlightAiExplain.has(dedupeKey)) return inFlightAiExplain.get(dedupeKey);

  const promise = (async () => {
    try {
      const res = await runAiExplain({ text, context, targetLang, cfg });
      if (res && res.ok && res.explanation) {
        try {
          res.explanation = await wasmCleanAiResponse(res.explanation);
        } catch (_) {}
        if (cacheEnabled) {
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
      }
      return res;
    } finally {
      inFlightAiExplain.delete(dedupeKey);
    }
  })();

  inFlightAiExplain.set(dedupeKey, promise);
  return promise;
}

export async function handleTestAiExplain(payload = {}) {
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
