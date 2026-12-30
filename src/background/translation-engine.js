// Online translation providers engine with Rust/WASM JSON response parsing
import {
  fetchTextWithTimeout,
  fetchJsonWithTimeout,
  normalizeLang,
  cleanTargetLang,
  isSameNormalizedText,
  isGtxInCooldown,
  triggerGtxCooldown,
} from './http-utils.js';
import {
  DEFAULT_TRANSLATION_PROVIDERS,
  resolveTranslationProviders,
  translateViaDeepLFree,
  translateViaLibreTranslate,
} from './translate-providers.js';
import { wasmParseTranslationResponse } from './wasm-bridge.js';

async function parseTranslationWasmOrFallback(provider, rawJson, sourceLang, fallbackFn) {
  try {
    const parsed = await wasmParseTranslationResponse({ provider, rawJson, sourceLang: sourceLang || '' });
    if (parsed && parsed.translation) {
      return {
        translation: parsed.translation,
        srcLang: parsed.srcLang || '',
        provider: parsed.provider || provider,
      };
    }
  } catch (_) {}
  return fallbackFn ? fallbackFn() : null;
}

async function translateViaClients5(text, sourceLang, targetLang, timeoutMs = 3500, signal = null) {
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(text)}`;
  const rawJson = await fetchTextWithTimeout(url, {}, timeoutMs, signal);
  const parsed = await parseTranslationWasmOrFallback('clients5', rawJson, sourceLang, () => {
    const json = JSON.parse(rawJson);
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
    return translation ? { translation: String(translation).trim(), srcLang, provider: 'Google Translate' } : null;
  });
  if (!parsed || !parsed.translation) throw new Error('Empty clients5 translation');
  return parsed;
}

async function translateViaGtx(text, sourceLang, targetLang, timeoutMs = 3000, signal = null) {
  if (isGtxInCooldown()) throw new Error('gtx in 429 cooldown');
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&dt=t&dt=bd&dj=1&q=${encodeURIComponent(text)}`;
  try {
    const rawJson = await fetchTextWithTimeout(url, {}, timeoutMs, signal);
    const parsed = await parseTranslationWasmOrFallback('gtx', rawJson, sourceLang, () => {
      const json = JSON.parse(rawJson);
      let translation = '';
      if (json && Array.isArray(json.sentences)) {
        translation = json.sentences.map((s) => s.trans || '').join('');
      }
      if (!translation && json && json.dict && json.dict[0] && json.dict[0].terms) {
        translation = json.dict[0].terms[0];
      }
      return translation
        ? { translation: String(translation).trim(), srcLang: json.src || '', provider: 'Google Translate' }
        : null;
    });
    if (!parsed || !parsed.translation) throw new Error('Empty gtx translation');
    return parsed;
  } catch (err) {
    if (err && err.status === 429) triggerGtxCooldown();
    throw err;
  }
}

async function translateViaMyMemory(text, sourceLang, targetLang, timeoutMs = 3800, signal = null, email = '') {
  const sl = sourceLang === 'auto' ? 'en' : normalizeLang(sourceLang);
  const tl = cleanTargetLang(targetLang);
  if (sl === normalizeLang(tl)) throw new Error('Same source and target');
  const deParam = email && String(email).includes('@') ? `&de=${encodeURIComponent(String(email).trim())}` : '';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
    text
  )}&langpair=${encodeURIComponent(`${sl}|${tl}`)}${deParam}`;
  const rawJson = await fetchTextWithTimeout(url, {}, timeoutMs, signal);
  const parsed = await parseTranslationWasmOrFallback('mymemory', rawJson, sl, () => {
    const json = JSON.parse(rawJson);
    const translated = json && json.responseData && json.responseData.translatedText;
    if (!translated || json.responseStatus === 429) return null;
    return { translation: String(translated).trim(), srcLang: sl, provider: 'MyMemory' };
  });
  if (!parsed || !parsed.translation) throw new Error('MyMemory empty or rate limited');
  return parsed;
}

async function translateViaGoogleChain(text, sourceLang, targetLang, signal = null) {
  let result = null;
  try {
    result = await translateViaClients5(text, sourceLang, targetLang, 3000, signal);
  } catch (_) {}

  if (signal && signal.aborted) throw new Error('Aborted');

  if (!result) {
    result = await translateViaGtx(text, sourceLang, targetLang, 2400, signal);
  }

  // Auto id <-> en reverse translation (without mislabeling English acronyms like SaaS)
  const tlBase = normalizeLang(targetLang);
  const srcBase = normalizeLang(result && result.srcLang);
  const sameAsInput = result && result.translation && isSameNormalizedText(result.translation, text);

  if (tlBase === 'id' && (srcBase === 'id' || sameAsInput)) {
    if (signal && signal.aborted) return result;
    try {
      const reversed = await translateViaClients5(text, 'id', 'en', 2400, signal);
      const reversedSame = reversed && reversed.translation && isSameNormalizedText(reversed.translation, text);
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

export async function getStoredTranslationProviders() {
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

export async function runSingleTranslationProvider(provider, text, sourceLang, targetLang, signal = null) {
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

export async function translateOnlineChain(text, sourceLang, targetLang, signal = null, enabledProviders = null) {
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
