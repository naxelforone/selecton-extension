// Shared HTTP, timeout, language normalization & cooldown helpers for background worker

let gtxCooldownUntil = 0;
const GTX_COOLDOWN_MS = 5 * 60 * 1000;

export function isGtxInCooldown() {
  return Date.now() < gtxCooldownUntil;
}

export function triggerGtxCooldown() {
  gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
}

export function isEligibleTechQuery(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 64) return false;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 4;
}

export function stripEdgePunctuation(word) {
  return String(word || '')
    .trim()
    .replace(/^[.,!?;:"'()«»“”—–-]+|[.,!?;:"'()«»“”—–-]+$/g, '');
}

export function normalizeLang(lang) {
  if (!lang) return 'en';
  return String(lang).trim().toLowerCase().split(/[-_]/)[0] || 'en';
}

export function cleanTargetLang(lang) {
  if (!lang) return 'en';
  const raw = String(lang).trim();
  if (/^zh[-_](cn|tw|hk|hans|hant)/i.test(raw)) {
    return raw.replace('_', '-');
  }
  return raw.split(/[-_]/)[0] || 'en';
}

export function isSameNormalizedText(a, b) {
  return (
    String(a || '').replace(/\s+/g, '').toLowerCase() ===
    String(b || '').replace(/\s+/g, '').toLowerCase()
  );
}

export function isNavigatorOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 4500, externalSignal = null) {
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
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function fetchTextWithTimeout(url, options = {}, timeoutMs = 4500, externalSignal = null) {
  const res = await fetchWithTimeout(url, options, timeoutMs, externalSignal);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

export async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4500, externalSignal = null) {
  const res = await fetchWithTimeout(url, options, timeoutMs, externalSignal);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}
