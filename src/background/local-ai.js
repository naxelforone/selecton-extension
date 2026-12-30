// Optional Local AI translation backends (disabled by default — strictly opt-in)
import { fetchWithTimeout, fetchJsonWithTimeout, normalizeLang } from './http-utils.js';

let localLlmCooldownUntil = 0;
const LOCAL_LLM_COOLDOWN_MS = 60 * 1000;

async function translateViaBrowserAi(text, sourceLang, targetLang) {
  const TranslatorApi = self.Translator || (self.translation && self.translation.createTranslator);
  if (!TranslatorApi) throw new Error('Browser Translator API unavailable');

  const tl = normalizeLang(targetLang);
  const sl = sourceLang && sourceLang !== 'auto' ? normalizeLang(sourceLang) : 'en';
  if (sl === tl) throw new Error('Same language');

  if (self.Translator && self.Translator.create) {
    const translator = await self.Translator.create({ sourceLanguage: sl, targetLanguage: tl });
    const out = await translator.translate(text);
    if (translator.destroy) translator.destroy();
    if (!out) throw new Error('Empty browser translation');
    return { translation: String(out).trim(), srcLang: sl, provider: 'Local AI (Browser)' };
  }

  const translator = await self.translation.createTranslator({ sourceLanguage: sl, targetLanguage: tl });
  const out = await translator.translate(text);
  if (!out) throw new Error('Empty browser translation');
  return { translation: String(out).trim(), srcLang: sl, provider: 'Local AI (Browser)' };
}

async function translateViaLocalLlm(text, targetLang, endpoint, model, timeoutMs = 4500) {
  if (Date.now() < localLlmCooldownUntil) {
    throw new Error('Local LLM in unreachable cooldown');
  }
  const base = String(endpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const isIdTarget = normalizeLang(targetLang) === 'id';
  const systemMsg = isIdTarget
    ? 'Anda adalah penerjemah ringkas yang akurat ke Bahasa Indonesia alami. Balas HANYA dengan hasil terjemahan.'
    : 'You are a concise, natural translator. Output only the translation.';
  const prompt = isIdTarget
    ? `Terjemahkan kata atau frasa berikut ke dalam Bahasa Indonesia yang alami dan ringkas (bukan terjemahan kaku). Jika teks sudah berbahasa Indonesia, terjemahkan ke Bahasa Inggris yang ringkas. Balas HANYA dengan hasil terjemahannya tanpa tanda kutip atau penjelasan:\n${text}`
    : `Translate this word or short phrase into ${targetLang}. If it is already in ${targetLang}, translate it into natural concise English. Reply ONLY with the concise translation, no explanations, no quotes:\n${text}`;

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
          options: { temperature: 0, num_predict: 96 },
        }),
      },
      timeoutMs
    );
    const out = json && json.response ? String(json.response).trim() : '';
    if (!out) throw new Error('Empty Ollama response');
    return { translation: out, srcLang: '', provider: 'Local AI (Ollama)' };
  } catch (err) {
    localLlmCooldownUntil = Date.now() + LOCAL_LLM_COOLDOWN_MS;
    throw err;
  }
}

export async function translateViaLocalAi(text, sourceLang, targetLang, cfg = {}) {
  const provider = cfg.localAiProvider || 'off';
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

export async function testLocalAiConnection(cfg = {}) {
  localLlmCooldownUntil = 0;
  const provider = cfg.localAiProvider || 'off';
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
      const hasModel = models.some((n) => n === model || n.startsWith(`${model}:`));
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
