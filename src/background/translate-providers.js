// Multi-provider translation configuration & helpers (ES module for background service worker)

export const DEFAULT_TRANSLATION_PROVIDERS = [
  { id: 'google', name: 'Google Translate', enabled: true },
  { id: 'mymemory', name: 'MyMemory (Free)', enabled: false, email: '' },
  { id: 'deepl_free', name: 'DeepL API Free', enabled: false, apiKey: '' },
  { id: 'libretranslate', name: 'LibreTranslate', enabled: false, endpoint: 'http://127.0.0.1:5000/translate', apiKey: '' },
];

export function normalizeLangBase(lang) {
  if (!lang) return 'en';
  return String(lang).trim().toLowerCase().split(/[-_]/)[0] || 'en';
}

export function cleanLangTag(lang) {
  if (!lang) return 'en';
  const raw = String(lang).trim();
  if (/^zh[-_](cn|tw|hk|hans|hant)/i.test(raw)) {
    return raw.replace('_', '-');
  }
  return raw.split(/[-_]/)[0] || 'en';
}

export function isCloseHeadwordMatch(query, dictWord) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const q = norm(query);
  const w = norm(dictWord);
  if (!q || !w) return false;
  if (q === w) return true;
  if (q === `${w}s` || w === `${q}s`) return true;
  if (q === `${w}es` || w === `${q}es`) return true;
  if (q.endsWith('ies') && w === `${q.slice(0, -3)}y`) return true;
  if (w.endsWith('ies') && q === `${w.slice(0, -3)}y`) return true;
  if (q === `${w}ed` || w === `${q}ed` || q === `${w}d` || w === `${q}d`) return true;
  if (q === `${w}ing` || w === `${q}ing`) return true;
  if (q.endsWith('ing') && w === `${q.slice(0, -3)}e`) return true;
  if (w.endsWith('ing') && q === `${w.slice(0, -3)}e`) return true;
  return false;
}

export function mergeTranslationProviders(rawList) {
  const byId = new Map();
  const order = [];

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || !item.id) continue;
      const def = DEFAULT_TRANSLATION_PROVIDERS.find((d) => d.id === item.id);
      if (!def || byId.has(item.id)) continue;
      byId.set(item.id, { ...def, ...item });
      order.push(item.id);
    }
  }

  for (const def of DEFAULT_TRANSLATION_PROVIDERS) {
    if (!byId.has(def.id)) {
      byId.set(def.id, { ...def });
      order.push(def.id);
    }
  }

  return order.map((id) => byId.get(id));
}

export function resolveTranslationProviders(rawList) {
  const merged = mergeTranslationProviders(rawList);
  const enabled = merged.filter((p) => {
    if (!p.enabled) return false;
    if (p.id === 'deepl_free' && !String(p.apiKey || '').trim()) return false;
    if (p.id === 'libretranslate' && !String(p.endpoint || '').trim()) return false;
    return true;
  });

  if (enabled.length === 0) {
    const google = merged.find((p) => p.id === 'google') || DEFAULT_TRANSLATION_PROVIDERS[0];
    return [{ ...google, enabled: true }];
  }
  return enabled;
}

export function getTranslationProviderLabel(provider) {
  const id = typeof provider === 'string' ? provider : provider && provider.id;
  switch (id) {
    case 'google':
      return 'Google';
    case 'mymemory':
      return 'MyMemory';
    case 'deepl_free':
      return 'DeepL';
    case 'libretranslate':
      return 'Libre';
    case 'local_ai':
      return 'Local AI';
    default:
      return (provider && provider.name) || 'Translate';
  }
}

export function mapDeepLTarget(lang) {
  const raw = String(lang || 'en').trim();
  const lower = raw.toLowerCase();
  if (lower === 'id') return 'ID';
  if (lower === 'en' || lower === 'en-us') return 'EN-US';
  if (lower === 'en-gb') return 'EN-GB';
  if (lower === 'pt' || lower === 'pt-br') return 'PT-BR';
  if (lower === 'pt-pt') return 'PT-PT';
  if (lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh') return 'ZH-HANS';
  if (lower === 'zh-tw' || lower === 'zh-hant') return 'ZH-HANT';
  const base = normalizeLangBase(raw).toUpperCase();
  return base || 'EN-US';
}

export function mapDeepLSource(lang) {
  const raw = String(lang || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return undefined;
  const lower = raw.toLowerCase();
  if (lower.startsWith('zh')) return 'ZH';
  if (lower.startsWith('en')) return 'EN';
  if (lower.startsWith('pt')) return 'PT';
  return normalizeLangBase(raw).toUpperCase();
}

export function buildDeepLRequest(text, sourceLang, targetLang, apiKey) {
  const key = String(apiKey || '').trim();
  const body = {
    text: [String(text || '')],
    target_lang: mapDeepLTarget(targetLang),
  };
  const src = mapDeepLSource(sourceLang);
  if (src) body.source_lang = src;
  return {
    url: 'https://api-free.deepl.com/v2/translate',
    options: {
      method: 'POST',
      headers: {
        Authorization: `DeepL-Auth-Key ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  };
}

export function buildLibreTranslateRequest(text, sourceLang, targetLang, endpoint, apiKey) {
  const url = String(endpoint || 'http://127.0.0.1:5000/translate').trim();
  const body = {
    q: String(text || ''),
    source: sourceLang && sourceLang !== 'auto' ? normalizeLangBase(sourceLang) : 'auto',
    target: normalizeLangBase(targetLang),
    format: 'text',
  };
  const key = String(apiKey || '').trim();
  if (key) body.api_key = key;
  return {
    url,
    options: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  };
}

export async function translateViaDeepLFree(text, sourceLang, targetLang, apiKey, fetchJson, timeoutMs = 3500, signal = null) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('DeepL Free API key is not configured');

  const req = buildDeepLRequest(text, sourceLang, targetLang, key);
  const json = await fetchJson(req.url, req.options, timeoutMs, signal);
  const item = json && Array.isArray(json.translations) ? json.translations[0] : null;
  if (!item || !item.text) throw new Error('Empty DeepL translation');

  const srcLang = String(item.detected_source_language || sourceLang || '').toLowerCase();
  const tlBase = normalizeLangBase(targetLang);
  const sameAsInput =
    item.text.replace(/\s+/g, '').toLowerCase() === String(text || '').replace(/\s+/g, '').toLowerCase();

  // Mirror Google's id <-> en reverse behavior
  if (tlBase === 'id' && (srcLang === 'id' || (sameAsInput && sourceLang === 'auto'))) {
    try {
      const revReq = buildDeepLRequest(text, 'id', 'en-US', key);
      const revJson = await fetchJson(revReq.url, revReq.options, Math.min(timeoutMs, 2600), signal);
      const revItem = revJson && Array.isArray(revJson.translations) ? revJson.translations[0] : null;
      const revSame =
        revItem &&
        revItem.text &&
        revItem.text.replace(/\s+/g, '').toLowerCase() === String(text || '').replace(/\s+/g, '').toLowerCase();
      if (revItem && revItem.text && (srcLang === 'id' || !revSame)) {
        return {
          translation: String(revItem.text).trim(),
          srcLang: 'id',
          provider: 'DeepL Free (id→en)',
        };
      }
    } catch (_) {}
  }

  return {
    translation: String(item.text).trim(),
    srcLang,
    provider: 'DeepL Free',
  };
}

export async function translateViaLibreTranslate(text, sourceLang, targetLang, endpoint, apiKey, fetchJson, timeoutMs = 4000, signal = null) {
  const req = buildLibreTranslateRequest(text, sourceLang, targetLang, endpoint, apiKey);
  const json = await fetchJson(req.url, req.options, timeoutMs, signal);
  const out = json && json.translatedText ? String(json.translatedText).trim() : '';
  if (!out) throw new Error('Empty LibreTranslate response');
  const srcLang =
    (json.detectedLanguage && json.detectedLanguage.language) ||
    (sourceLang !== 'auto' ? normalizeLangBase(sourceLang) : '');
  return {
    translation: out,
    srcLang,
    provider: 'LibreTranslate',
  };
}
