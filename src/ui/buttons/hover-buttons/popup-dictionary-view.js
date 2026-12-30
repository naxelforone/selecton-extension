// Dictionary display & headword helpers for SelectON hover popups (global scope)

function isLikelySingleWordForDict(text) {
    const t = (text || '').trim();
    if (!t || t.length < 2 || t.length > 40) return false;
    if (/\s/.test(t) || t.includes('://') || t.includes('/') || t.includes('@')) return false;
    const core = t.replace(/^[.,!?;:"'()«»“”—–-]+|[.,!?;:"'()«»“”—–-]+$/g, '');
    return core.length >= 2 && !/\d/.test(core);
}

function isCloseHeadwordMatch(query, dictWord) {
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

function extractSelectionContextSnippet(targetText, maxChars = 160) {
    if (configs.aiExplainIncludeContext === false) return '';
    try {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return '';
        let node = sel.anchorNode;
        if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
        if (!node) return '';
        const block = node.closest('p, li, td, th, blockquote, article, section, pre, h1, h2, h3, h4, h5, h6, div') || node;
        const full = String(block.textContent || '').replace(/\s+/g, ' ').trim();
        if (!full) return '';
        if (full.length <= maxChars) return full;
        const q = String(targetText || '').trim();
        const idx = q ? full.toLowerCase().indexOf(q.toLowerCase()) : -1;
        if (idx === -1) return full.slice(0, maxChars).trim();
        const half = Math.max(20, Math.floor((maxChars - q.length) / 2));
        let start = Math.max(0, idx - half);
        let end = Math.min(full.length, idx + q.length + half);
        if (start > 0) {
            const sp = full.indexOf(' ', start);
            if (sp !== -1 && sp < idx) start = sp + 1;
        }
        if (end < full.length) {
            const sp = full.lastIndexOf(' ', end);
            if (sp > idx + q.length) end = sp;
        }
        return `${start > 0 ? '…' : ''}${full.slice(start, end).trim()}${end < full.length ? '…' : ''}`;
    } catch (_) {
        return '';
    }
}

function getShortLabelForSource(sourceName) {
    const s = String(sourceName || '').toLowerCase();
    if (s.includes('sqlite') || s.includes('tech db')) return 'Tech DB';
    if (s.includes('oxford')) return 'Oxford';
    if (s.includes('kbbi') || s.includes('wiktionary id')) return 'KBBI';
    if (s.includes('free dict')) return 'Free Dict';
    if (s.includes('wiktionary')) return 'Wiktionary';
    if (s.includes('wikipedia')) return 'Wikipedia';
    if (s.includes('deepl')) return 'DeepL';
    if (s.includes('libretranslate')) return 'Libre';
    if (s.includes('mymemory')) return 'MyMemory';
    if (s.includes('local ai')) return 'Local AI';
    if (s.includes('google') || s.includes('translate')) return 'Translate';
    const trimmed = String(sourceName || 'Source').trim();
    return trimmed.length > 14 ? `${trimmed.slice(0, 13)}…` : trimmed;
}

function getCanonicalSourceId(sourceName) {
    const s = String(sourceName || '').toLowerCase();
    if (s.includes('sqlite') || s.includes('tech db')) return 'tech_sqlite';
    if (s.includes('oxford')) return 'oxford';
    if (s.includes('kbbi') || s.includes('wiktionary id')) return 'kbbi';
    if (s.includes('free dict')) return 'free_dict';
    if (s.includes('wiktionary')) return 'wiktionary';
    if (s.includes('wikipedia')) return 'wikipedia';
    if (s.includes('deepl')) return 'translate_deepl_free';
    if (s.includes('libretranslate')) return 'translate_libretranslate';
    if (s.includes('mymemory')) return 'translate_mymemory';
    if (s.includes('local ai')) return 'local_ai';
    return getShortLabelForSource(sourceName).toLowerCase().replace(/\s+/g, '_');
}

function renderDictionarySection(container, dictionary, options = {}) {
    if (!dictionary || !Array.isArray(dictionary.meanings) || dictionary.meanings.length === 0) return;

    const section = document.createElement('div');
    section.className = 'selecton-dict-section';
    if (options.compact) {
        section.classList.add('selecton-dict-standalone');
    }

    const firstMeaning = dictionary.meanings[0];
    const hasMeta =
        (firstMeaning && firstMeaning.partOfSpeech) ||
        dictionary.category ||
        dictionary.phonetic ||
        dictionary.audioUrl;

    if (hasMeta) {
        const meta = document.createElement('div');
        meta.className = 'selecton-dict-meta';

        if (firstMeaning && firstMeaning.partOfSpeech) {
            const pos = document.createElement('span');
            pos.className = 'selecton-dict-pos';
            pos.textContent = firstMeaning.partOfSpeech;
            meta.appendChild(pos);
        }

        if (dictionary.category) {
            const cat = document.createElement('span');
            cat.className = 'selecton-dict-category';
            cat.textContent = dictionary.category;
            meta.appendChild(cat);
        }

        if (dictionary.phonetic) {
            const ph = document.createElement('span');
            ph.className = 'selecton-dict-phonetic';
            ph.textContent = dictionary.phonetic;
            meta.appendChild(ph);
        }

        if (dictionary.audioUrl) {
            const audioBtn = document.createElement('button');
            audioBtn.type = 'button';
            audioBtn.className = 'selecton-panel-action-btn selecton-dict-audio-btn';
            audioBtn.textContent = '🔊';
            audioBtn.title = 'Play pronunciation';
            audioBtn.onmousedown = (e) => {
                e.stopPropagation();
                e.preventDefault();
            };
            audioBtn.onmouseup = (e) => {
                e.stopPropagation();
                e.preventDefault();
                try {
                    const audio = new Audio(dictionary.audioUrl);
                    audio.play().catch(() => {});
                } catch (_) {}
            };
            meta.appendChild(audioBtn);
        }

        section.appendChild(meta);
    }

    dictionary.meanings.slice(0, 2).forEach((meaning, idx) => {
        if (idx > 0 && meaning.partOfSpeech) {
            const pos = document.createElement('span');
            pos.className = 'selecton-dict-pos selecton-dict-pos-secondary';
            pos.textContent = meaning.partOfSpeech;
            section.appendChild(pos);
        }
        for (const def of (meaning.definitions || []).slice(0, 2)) {
            const dEl = document.createElement('div');
            dEl.className = 'selecton-dict-def';
            dEl.textContent = `• ${def}`;
            section.appendChild(dEl);
        }
    });

    if (dictionary.example) {
        const exEl = document.createElement('div');
        exEl.className = 'selecton-dict-example';
        exEl.textContent = dictionary.example;
        section.appendChild(exEl);
    }

    if (Array.isArray(dictionary.synonyms) && dictionary.synonyms.length > 0) {
        const synEl = document.createElement('div');
        synEl.className = 'selecton-dict-synonyms';
        synEl.textContent = `≈ ${dictionary.synonyms.slice(0, 5).join(', ')}`;
        section.appendChild(synEl);
    }

    container.appendChild(section);
}
