// On-demand Free Cloud AI Explain engine (ES module for background service worker)
// Cloud-first: NEVER falls back to Local AI unless user explicitly selects 'local'.

export const AI_DEFAULT_MODELS = {
  pollinations: 'openai',
  groq: 'openai/gpt-oss-20b',
  gemini: 'gemini-3.5-flash-lite',
  openrouter: 'openrouter/free',
};

const GROQ_FALLBACK_MODELS = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
const GEMINI_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'];
const NON_CHAT_GROQ_RE = /(whisper|guard|tts|audio|orpheus|embed|vision-preview|safeguard|prompt-guard)/i;

export const AI_PROVIDER_LABELS = {
  pollinations: 'Pollinations AI',
  groq: 'Groq',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  local: 'Local AI',
};

export function resolveAiExplainLanguage(setting, targetLang) {
  const s = String(setting || 'id').trim().toLowerCase();
  if (s === 'en') return 'en';
  if (s === 'target') {
    const t = String(targetLang || 'id').trim().toLowerCase().split(/[-_]/)[0];
    return t || 'id';
  }
  return 'id';
}

export function resolveAiExplainProviderChain(cfg = {}) {
  const pref = String(cfg.aiExplainProvider || 'auto').trim().toLowerCase();
  const groqKey = String(cfg.aiExplainGroqKey || '').trim();
  const geminiKey = String(cfg.aiExplainGeminiKey || '').trim();
  const openrouterKey = String(cfg.aiExplainOpenRouterKey || '').trim();

  if (pref === 'groq') return [groqKey ? 'groq' : 'pollinations'];
  if (pref === 'gemini') return [geminiKey ? 'gemini' : 'pollinations'];
  if (pref === 'openrouter') return [openrouterKey ? 'openrouter' : 'pollinations'];
  if (pref === 'pollinations') return ['pollinations'];
  if (pref === 'local') return ['local'];

  // 'auto': strictly cloud-based free tier priority — NEVER picks local AI
  const chain = [];
  if (groqKey) chain.push('groq');
  if (geminiKey) chain.push('gemini');
  if (openrouterKey) chain.push('openrouter');
  chain.push('pollinations');
  return chain;
}

export function resolveAiExplainProvider(cfg = {}) {
  return resolveAiExplainProviderChain(cfg)[0];
}

export function buildAiExplainPrompt({ text, context = '', language = 'id' }) {
  const cleanText = String(text || '').trim().slice(0, 200);
  const cleanCtx = String(context || '').trim().replace(/\s+/g, ' ').slice(0, 180);
  const lang = String(language || 'id').trim().toLowerCase();

  if (lang === 'en') {
    const ctxLine = cleanCtx ? `\nContext sentence: "${cleanCtx}"` : '';
    return [
      `Explain the selected word or phrase "${cleanText}" concisely in English (plain text, max 100 words, no markdown headings).${ctxLine}`,
      'Include:',
      '1. Meaning: clear definition matching the context.',
      '2. Nuance: brief distinction if technical or easily confused with related terms.',
      '3. Example: 1 short sentence.',
    ].join('\n');
  }

  if (lang !== 'id') {
    const ctxLine = cleanCtx ? `\nContext: "${cleanCtx}"` : '';
    return `Explain "${cleanText}" clearly and concisely in language code "${lang}" (plain text, max 100 words, no markdown headings). Include meaning in context, brief nuance if technical, and 1 short example sentence.${ctxLine}`;
  }

  const ctxLine = cleanCtx ? `\nKonteks kalimat: "${cleanCtx}"` : '';
  return [
    `Jelaskan kata atau frasa "${cleanText}" secara ringkas dan jelas dalam Bahasa Indonesia (teks biasa, maks 100 kata, tanpa heading markdown).${ctxLine}`,
    'Format singkat:',
    'Arti: definisi jelas sesuai konteks.',
    'Nuansa: catatan singkat jika istilah teknis atau mudah tertukar dengan kata lain.',
    'Contoh: 1 kalimat singkat.',
  ].join('\n');
}

export function cleanAiResponse(raw) {
  let out = String(raw || '').trim();
  // Strip any hidden/raw reasoning blocks from reasoning-capable models
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Strip outer markdown code fences if model wrapped answer
  out = out.replace(/^```(?:[a-zA-Z0-9_-]+)?\s*/i, '').replace(/\s*```$/i, '').trim();
  // Strip excessive markdown bold/heading markers for compact tooltip readability
  out = out.replace(/^#{1,4}\s+/gm, '').replace(/\*\*(.*?)\*\*/g, '$1');
  // Collapse 3+ consecutive newlines
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  if (out.length > 900) {
    out = `${out.slice(0, 897).trim()}…`;
  }
  return out;
}

export function hashContextSnippet(ctx) {
  const s = String(ctx || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).slice(0, 6);
}

async function fetchWithAbort(url, options, timeoutMs, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let onExternalAbort = null;
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      onExternalAbort = () => controller.abort();
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (signal && onExternalAbort) signal.removeEventListener('abort', onExternalAbort);
  }
}

function makeRateLimitError(providerName, rawBody) {
  let msg = '';
  try {
    const parsed = JSON.parse(rawBody);
    msg = parsed?.error?.message || parsed?.message || '';
  } catch (_) {}
  const err = new Error(
    providerName === 'Pollinations AI'
      ? (msg && msg.length < 180
          ? `${msg} Add a free Groq/Gemini API key in Options for instant responses.`
          : 'Free keyless limit reached (1 req/45s). Wait a moment or add a free Groq/Gemini API key in Options.')
      : `${providerName} rate limit reached. Try again shortly.`
  );
  err.rateLimited = true;
  return err;
}

async function callPollinations(prompt, model, timeoutMs, signal) {
  const chosenModel = String(model || AI_DEFAULT_MODELS.pollinations).trim() || 'openai';
  const url = `https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=${encodeURIComponent(chosenModel)}`;
  const res = await fetchWithAbort(url, { method: 'GET' }, timeoutMs, signal);
  const body = await res.text();
  if (res.status === 402 || res.status === 429) {
    throw makeRateLimitError('Pollinations AI', body);
  }
  if (!res.ok) {
    throw new Error(`Pollinations AI HTTP ${res.status}`);
  }
  const cleaned = cleanAiResponse(body);
  if (!cleaned) throw new Error('Empty Pollinations AI response');
  return { explanation: cleaned, provider: 'Pollinations AI', model: chosenModel };
}

async function discoverGroqChatModel(apiKey, timeoutMs = 5000, signal = null) {
  try {
    const res = await fetchWithAbort(
      'https://api.groq.com/openai/v1/models',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      },
      timeoutMs,
      signal
    );
    if (!res.ok) return null;
    const json = await res.json();
    const list = Array.isArray(json && json.data) ? json.data : [];
    const candidates = list
      .map((m) => String((m && m.id) || '').trim())
      .filter((id) => id && !NON_CHAT_GROQ_RE.test(id));
    if (candidates.length === 0) return null;
    // Prefer compact fast open models when available
    const preferred =
      candidates.find((id) => /gpt-oss-20b/i.test(id)) ||
      candidates.find((id) => /qwen.*(27b|32b|14b|8b)/i.test(id)) ||
      candidates.find((id) => /llama.*8b|gemma/i.test(id)) ||
      candidates[0];
    return preferred || null;
  } catch (_) {
    return null;
  }
}

async function callOpenAiCompatible({ url, apiKey, model, prompt, providerName, extraHeaders = {}, timeoutMs = 10000, signal = null }) {
  const isGroqReasoning = providerName === 'Groq' && (/^openai\/gpt-oss-/i.test(model) || /^qwen\//i.test(model));
  const payload = {
    model,
    messages: [
      {
        role: 'system',
        content: 'You are a concise, accurate bilingual technical & language explainer inside a browser tooltip. Reply in plain text only, no markdown headers.',
      },
      { role: 'user', content: prompt },
    ],
    temperature: 0.2,
  };
  if (isGroqReasoning) {
    payload.reasoning_effort = 'low';
    payload.max_completion_tokens = 768;
  } else {
    payload.max_tokens = 512;
  }

  const res = await fetchWithAbort(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(payload),
    },
    timeoutMs,
    signal
  );

  const rawText = await res.text();
  if (res.status === 429 || res.status === 402) {
    throw makeRateLimitError(providerName, rawText);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = JSON.parse(rawText);
      detail = errJson?.error?.message || '';
    } catch (_) {}
    const err = new Error(`${providerName} HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
    err.status = res.status;
    throw err;
  }

  const json = JSON.parse(rawText);
  const content = json?.choices?.[0]?.message?.content;
  const cleaned = cleanAiResponse(content);
  if (!cleaned) throw new Error(`Empty ${providerName} response`);
  return { explanation: cleaned, provider: providerName, model };
}

async function callGroqWithFallback(prompt, apiKey, customModel, timeoutMs = 10000, signal = null) {
  const models = customModel ? [customModel] : [...GROQ_FALLBACK_MODELS];
  const tried = new Set();
  let lastErr = null;
  let saw404 = false;

  for (const model of models) {
    if (!model || tried.has(model)) continue;
    tried.add(model);
    try {
      return await callOpenAiCompatible({
        url: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey,
        model,
        prompt,
        providerName: 'Groq',
        timeoutMs,
        signal,
      });
    } catch (err) {
      lastErr = err;
      if (err && err.status === 404) {
        saw404 = true;
        continue;
      }
      throw err;
    }
  }

  if (!customModel && saw404 && !(signal && signal.aborted)) {
    const discovered = await discoverGroqChatModel(apiKey, 5000, signal);
    if (discovered && !tried.has(discovered)) {
      return callOpenAiCompatible({
        url: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey,
        model: discovered,
        prompt,
        providerName: 'Groq',
        timeoutMs,
        signal,
      });
    }
  }

  throw lastErr || new Error('Groq request failed');
}

async function callGemini(prompt, apiKey, model, timeoutMs = 10000, signal = null) {
  const chosenModel = String(model || AI_DEFAULT_MODELS.gemini).trim() || AI_DEFAULT_MODELS.gemini;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const generationConfig = {
    temperature: 0.2,
    maxOutputTokens: 768,
  };
  if (/^gemini-2\.5-/i.test(chosenModel)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  const res = await fetchWithAbort(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig,
      }),
    },
    timeoutMs,
    signal
  );

  const rawText = await res.text();
  if (res.status === 429) {
    throw makeRateLimitError('Gemini', rawText);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = JSON.parse(rawText);
      detail = errJson?.error?.message || '';
    } catch (_) {}
    const err = new Error(`Gemini HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
    err.status = res.status;
    throw err;
  }

  const json = JSON.parse(rawText);
  const parts = json?.candidates?.[0]?.content?.parts || [];
  const joined = parts
    .filter((p) => p && !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
  const cleaned = cleanAiResponse(joined);
  if (!cleaned) throw new Error('Empty Gemini response');
  return { explanation: cleaned, provider: 'Gemini', model: chosenModel };
}

async function callGeminiWithFallback(prompt, apiKey, customModel, timeoutMs = 10000, signal = null) {
  const models = customModel ? [customModel] : [...GEMINI_FALLBACK_MODELS];
  let lastErr = null;
  for (const model of models) {
    try {
      return await callGemini(prompt, apiKey, model, timeoutMs, signal);
    } catch (err) {
      lastErr = err;
      if (err && (err.status === 404 || err.status === 403 || err.status === 400)) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Gemini request failed');
}

async function callLocalAiExplain(prompt, cfg, timeoutMs = 12000, signal = null) {
  const base = String(cfg.localAiEndpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const model = String(cfg.localAiModel || 'qwen2.5:1.5b').trim();
  const isOpenAiCompat = /\/v1$/i.test(base) || base.includes('/chat/completions');
  if (isOpenAiCompat) {
    const url = base.includes('/chat/completions') ? base : `${base}/chat/completions`;
    return callOpenAiCompatible({ url, apiKey: '', model, prompt, providerName: 'Local AI', timeoutMs, signal });
  }
  const res = await fetchWithAbort(
    `${base}/api/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
        options: { temperature: 0.2, num_predict: 240 },
      }),
    },
    timeoutMs,
    signal
  );
  if (!res.ok) throw new Error(`Local AI HTTP ${res.status}`);
  const json = await res.json();
  const cleaned = cleanAiResponse(json?.response || '');
  if (!cleaned) throw new Error('Empty Local AI response');
  return { explanation: cleaned, provider: 'Local AI', model };
}

export async function runAiExplain({ text, context = '', targetLang = 'id', cfg = {}, signal = null }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { ok: false, error: 'Empty text' };

  const language = resolveAiExplainLanguage(cfg.aiExplainLanguage, targetLang);
  const effectiveContext = cfg.aiExplainIncludeContext === false ? '' : context;
  const prompt = buildAiExplainPrompt({ text: cleanText, context: effectiveContext, language });
  const chain = resolveAiExplainProviderChain(cfg);
  const customModel = String(cfg.aiExplainModel || '').trim();

  let lastErr = null;
  let lastProviderId = chain[0];

  for (const providerId of chain) {
    if (signal && signal.aborted) break;
    lastProviderId = providerId;
    try {
      let result;
      if (providerId === 'groq') {
        result = await callGroqWithFallback(
          prompt,
          String(cfg.aiExplainGroqKey || '').trim(),
          customModel,
          10000,
          signal
        );
      } else if (providerId === 'gemini') {
        result = await callGeminiWithFallback(
          prompt,
          String(cfg.aiExplainGeminiKey || '').trim(),
          customModel,
          10000,
          signal
        );
      } else if (providerId === 'openrouter') {
        result = await callOpenAiCompatible({
          url: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: String(cfg.aiExplainOpenRouterKey || '').trim(),
          model: customModel || AI_DEFAULT_MODELS.openrouter,
          prompt,
          providerName: 'OpenRouter',
          extraHeaders: { 'X-Title': 'SelectON Extension' },
          timeoutMs: 12000,
          signal,
        });
      } else if (providerId === 'local') {
        result = await callLocalAiExplain(prompt, cfg, 12000, signal);
      } else {
        result = await callPollinations(
          prompt,
          customModel && cfg.aiExplainProvider === 'pollinations' ? customModel : AI_DEFAULT_MODELS.pollinations,
          14000,
          signal
        );
      }

      return {
        ok: true,
        explanation: result.explanation,
        provider: result.provider,
        providerId,
        model: result.model,
        language,
        cached: false,
      };
    } catch (err) {
      lastErr = err;
      // Continue down cloud fallback chain in auto mode (e.g. Groq -> Gemini -> OpenRouter -> Pollinations)
    }
  }

  return {
    ok: false,
    error: lastErr && lastErr.message ? lastErr.message : 'AI explanation failed',
    providerId: lastProviderId,
    rateLimited: Boolean(lastErr && lastErr.rateLimited),
  };
}
