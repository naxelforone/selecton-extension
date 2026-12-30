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

function attachInlineNoteUI({ panel, headerActions, container, term, currentNote, onNoteUpdated }) {
    const noteTerm = String(term || '').trim();
    if (!noteTerm || !headerActions || !container) return;

    let noteObj = currentNote && currentNote.note ? currentNote : null;
    let isEditing = false;

    const noteBtn = document.createElement('button');
    noteBtn.type = 'button';
    noteBtn.className = 'selecton-panel-action-btn' + (noteObj ? ' has-note' : '');
    noteBtn.textContent = noteObj ? '✎ Note' : '+ Note';
    noteBtn.title = noteObj ? 'Edit note for this term' : 'Add personal note (saved in SQLite)';

    let noteBoxEl = null;
    let editorEl = null;

    function syncButtonLabel() {
        noteBtn.className = 'selecton-panel-action-btn' + (noteObj ? ' has-note' : '');
        noteBtn.textContent = noteObj ? '✎ Note' : '+ Note';
        noteBtn.title = noteObj ? 'Edit note for this term' : 'Add personal note (saved in SQLite)';
    }

    function removeNoteElements() {
        if (noteBoxEl && noteBoxEl.parentNode) noteBoxEl.remove();
        noteBoxEl = null;
        if (editorEl && editorEl.parentNode) editorEl.remove();
        editorEl = null;
    }

    function renderDisplayBox() {
        removeNoteElements();
        isEditing = false;
        syncButtonLabel();
        if (noteObj && noteObj.note) {
            noteBoxEl = document.createElement('div');
            noteBoxEl.className = 'selecton-note-box';
            noteBoxEl.textContent = `📝 ${noteObj.note}`;
            noteBoxEl.title = 'Click to edit note';
            noteBoxEl.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            noteBoxEl.onmouseup = (e) => {
                e.stopPropagation();
                e.preventDefault();
                openEditor();
            };
            container.appendChild(noteBoxEl);
        }
        if (panel && panel._reposition) {
            requestAnimationFrame(() => panel._reposition());
        }
    }

    function openEditor() {
        if (isEditing) return;
        isEditing = true;
        if (panel && panel._revealAndPin) {
            panel._revealAndPin();
        }
        if (noteBoxEl && noteBoxEl.parentNode) noteBoxEl.remove();
        noteBoxEl = null;
        if (editorEl && editorEl.parentNode) editorEl.remove();

        editorEl = document.createElement('div');
        editorEl.className = 'selecton-note-editor';

        const stopAll = (e) => { e.stopPropagation(); };
        ['mousedown', 'mouseup', 'click', 'keypress', 'keyup'].forEach((evt) => {
            editorEl.addEventListener(evt, stopAll);
        });

        const ta = document.createElement('textarea');
        ta.className = 'selecton-note-input';
        ta.rows = 2;
        ta.placeholder = 'Personal note (saved in SQLite)...';
        ta.value = noteObj ? noteObj.note : '';

        function doSave() {
            const val = ta.value.trim();
            chrome.runtime.sendMessage(
                { type: 'tech_note_upsert', payload: { id: noteObj ? noteObj.id : undefined, term: noteTerm, note: val } },
                (res) => {
                    if (chrome.runtime.lastError || !res || !res.ok) return;
                    noteObj = res.note && res.note.note ? res.note : null;
                    if (typeof onNoteUpdated === 'function') onNoteUpdated(noteObj);
                    renderDisplayBox();
                }
            );
        }

        function doDelete() {
            if (!noteObj) {
                renderDisplayBox();
                return;
            }
            chrome.runtime.sendMessage(
                { type: 'tech_note_delete', payload: { id: noteObj.id, term: noteTerm } },
                (res) => {
                    if (chrome.runtime.lastError || !res || !res.ok) return;
                    noteObj = null;
                    if (typeof onNoteUpdated === 'function') onNoteUpdated(null);
                    renderDisplayBox();
                }
            );
        }

        ta.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                doSave();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                renderDisplayBox();
            }
        });

        const actionsRow = document.createElement('div');
        actionsRow.className = 'selecton-note-actions';

        if (noteObj) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'selecton-panel-action-btn selecton-note-delete-btn';
            delBtn.textContent = 'Delete';
            delBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            delBtn.onclick = (e) => { e.stopPropagation(); e.preventDefault(); doDelete(); };
            actionsRow.appendChild(delBtn);
        }

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'selecton-panel-action-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        cancelBtn.onclick = (e) => { e.stopPropagation(); e.preventDefault(); renderDisplayBox(); };
        actionsRow.appendChild(cancelBtn);

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'selecton-panel-action-btn selecton-note-save-btn';
        saveBtn.textContent = 'Save';
        saveBtn.title = 'Save note (Ctrl+Enter)';
        saveBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        saveBtn.onclick = (e) => { e.stopPropagation(); e.preventDefault(); doSave(); };
        actionsRow.appendChild(saveBtn);

        editorEl.appendChild(ta);
        editorEl.appendChild(actionsRow);
        container.appendChild(editorEl);

        requestAnimationFrame(() => {
            ta.focus();
            if (panel && panel._reposition) panel._reposition();
        });
    }

    noteBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
    noteBtn.onmouseup = (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (isEditing) renderDisplayBox();
        else openEditor();
    };

    headerActions.appendChild(noteBtn);
    if (noteObj && noteObj.note) {
        renderDisplayBox();
    }
}

function attachStreamingMultiSourceSupport(panel, triggerWrapper, config) {
    const { word, mode, getPayload, mySessionId } = config;
    const noTranslationLabel = chrome.i18n.getMessage('noTranslationFound') ?? 'No translation found';
    const noDefinitionLabel = chrome.i18n.getMessage('noDefinitionFound') ?? 'No definition found';

    const resultsMap = new Map();
    let orderMeta = [];
    let activeId = null;
    let userPickedTab = false;
    let isStreaming = false;
    let activePort = null;
    let currentNote = null;
    let aiState = { status: 'idle', explanation: '', provider: '', model: '', cached: false, error: '', rateLimited: false };
    let capturedContext = '';

    function disconnectStream() {
        isStreaming = false;
        if (activePort) {
            const p = activePort;
            activePort = null;
            try { p.disconnect(); } catch (_) {}
        }
    }

    panel._disconnectStream = disconnectStream;

    function triggerAiExplain(forceRefresh = false) {
        if (!panel || !panel.isConnected || mySessionId !== tooltipSessionId) return;
        if (panel._revealAndPin) panel._revealAndPin();
        if (!forceRefresh && aiState.status === 'done' && resultsMap.has('ai_explain')) {
            activeId = 'ai_explain';
            userPickedTab = true;
            renderActiveStreamView();
            return;
        }
        if (aiState.status === 'loading') {
            activeId = 'ai_explain';
            userPickedTab = true;
            renderActiveStreamView();
            return;
        }

        if (!capturedContext) {
            capturedContext = extractSelectionContextSnippet(word, 160);
        }
        aiState = { status: 'loading', explanation: '', provider: '', model: '', cached: false, error: '', rateLimited: false };
        resultsMap.set('ai_explain', {
            id: 'ai_explain',
            label: '✦ AI',
            kind: 'ai_explain',
            priority: -10,
            cached: false,
            fromTechDb: false,
            data: aiState,
        });
        activeId = 'ai_explain';
        userPickedTab = true;
        renderActiveStreamView();

        try {
            const p = getPayload ? getPayload() : {};
            chrome.runtime.sendMessage(
                {
                    type: 'ai_explain',
                    payload: {
                        text: word,
                        context: capturedContext,
                        targetLang: p.targetLang || configs.languageToTranslate || 'id',
                        forceRefresh,
                    },
                },
                (res) => {
                    if (mySessionId !== tooltipSessionId || !panel.isConnected) return;
                    if (chrome.runtime.lastError || !res || !res.ok) {
                        const errMsg = (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
                            (res && res.error) || 'AI explanation failed.';
                        aiState = {
                            status: 'error',
                            explanation: '',
                            provider: (res && res.providerId) || 'AI',
                            model: '',
                            cached: false,
                            error: errMsg,
                            rateLimited: Boolean(res && res.rateLimited),
                        };
                    } else {
                        aiState = {
                            status: 'done',
                            explanation: res.explanation || '',
                            provider: res.provider || 'AI',
                            model: res.model || '',
                            cached: Boolean(res.cached),
                            error: '',
                            rateLimited: false,
                        };
                    }
                    resultsMap.set('ai_explain', {
                        id: 'ai_explain',
                        label: '✦ AI',
                        kind: 'ai_explain',
                        priority: -10,
                        cached: aiState.cached,
                        fromTechDb: false,
                        data: aiState,
                    });
                    renderActiveStreamView();
                }
            );
        } catch (err) {
            aiState = {
                status: 'error',
                explanation: '',
                provider: 'AI',
                model: '',
                cached: false,
                error: err && err.message ? err.message : 'AI request error',
                rateLimited: false,
            };
            resultsMap.set('ai_explain', {
                id: 'ai_explain',
                label: '✦ AI',
                kind: 'ai_explain',
                priority: -10,
                cached: false,
                fromTechDb: false,
                data: aiState,
            });
            renderActiveStreamView();
        }
    }

    function getOrderedResults() {
        const items = Array.from(resultsMap.values());
        items.sort((a, b) => (a.priority ?? 500) - (b.priority ?? 500));
        return items;
    }

    function pickBestActive() {
        const items = getOrderedResults();
        if (items.length === 0) return null;
        if (activeId && resultsMap.has(activeId) && userPickedTab) {
            return resultsMap.get(activeId);
        }
        activeId = items[0].id;
        return items[0];
    }

    function findSecondaryTranslation() {
        for (const item of resultsMap.values()) {
            if (item.kind === 'translation' && item.data && item.data.translation) {
                const tr = item.data.translation;
                if (tr.replaceAll(' ', '').toLowerCase() !== word.replaceAll(' ', '').toLowerCase()) {
                    return tr;
                }
            }
        }
        return '';
    }

    function renderActiveStreamView() {
        if (!panel || !panel.isConnected || mySessionId !== tooltipSessionId) return;

        const ordered = getOrderedResults();
        const active = pickBestActive();

        panel.innerText = '';
        panel.classList.add('selecton-hover-panel-content');
        panel.style.padding = '0';

        // Header bar
        const header = document.createElement('div');
        header.className = 'selecton-hover-panel-header';

        const titleWrap = document.createElement('span');
        if (active) {
            if (active.kind === 'ai_explain') {
                titleWrap.textContent = active.data && active.data.provider
                    ? `✦ AI · ${active.data.provider}`
                    : '✦ AI Explain';
            } else if (active.kind === 'dictionary') {
                titleWrap.textContent = (active.data && active.data.source) || active.label;
            } else {
                const srcL = active.data && active.data.srcLang ? ` · ${active.data.srcLang}` : '';
                titleWrap.textContent = ((active.data && active.data.provider) || active.label) + srcL;
            }
        } else {
            titleWrap.textContent = isStreaming
                ? (mode === 'dictionary' ? 'Searching all sources…' : 'Querying sources…')
                : (mode === 'dictionary' ? 'Dictionary' : 'Translate');
        }
        header.appendChild(titleWrap);

        const actions = document.createElement('span');
        actions.className = 'selecton-panel-actions';

        if (active && active.cached) {
            const badge = document.createElement('span');
            badge.className = 'selecton-panel-badge';
            badge.textContent = '⚡';
            badge.title = 'From cache';
            actions.appendChild(badge);
        }

        if (configs.aiExplainEnabled !== false) {
            const aiBtn = document.createElement('button');
            aiBtn.type = 'button';
            aiBtn.className = 'selecton-panel-action-btn selecton-ai-btn' +
                (active && active.kind === 'ai_explain' ? ' is-active' : '');
            aiBtn.textContent = aiState.status === 'loading' ? '✦ …' : '✦ AI';
            aiBtn.title = 'Explain in context with AI';
            aiBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            aiBtn.onmouseup = (e) => {
                e.stopPropagation();
                e.preventDefault();
                triggerAiExplain(false);
            };
            actions.appendChild(aiBtn);
        }

        const copyPayload = active
            ? (active.kind === 'ai_explain'
                ? (active.data?.explanation || '')
                : active.kind === 'dictionary'
                    ? (active.data?.idGloss || active.data?.meanings?.[0]?.definitions?.[0] || '')
                    : (active.data?.translation || ''))
            : '';

        if (copyPayload) {
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'selecton-panel-action-btn';
            copyBtn.textContent = 'Copy';
            copyBtn.title = 'Copy result';
            copyBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            copyBtn.onmouseup = (e) => {
                e.stopPropagation();
                e.preventDefault();
                try {
                    copyManuallyToClipboard(copyPayload);
                    copyBtn.textContent = '✓ Copied';
                    setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy'; }, 900);
                } catch (_) {}
            };
            actions.appendChild(copyBtn);
        }

        const sourceUrl = active && active.kind === 'dictionary' && active.data && active.data.sourceUrl;
        if (sourceUrl) {
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'selecton-panel-action-btn';
            openBtn.textContent = '↗';
            openBtn.title = `Open ${active.data.source || 'source'}`;
            openBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
            openBtn.onmouseup = (e) => {
                e.stopPropagation();
                e.preventDefault();
                try {
                    chrome.runtime.sendMessage({ type: 'selecton-open-new-tab', url: sourceUrl, focused: true });
                } catch (_) {}
            };
            actions.appendChild(openBtn);
        }

        header.appendChild(actions);
        panel.appendChild(header);

        // Multi-source pill bar (shown whenever streaming or multiple sources arrived)
        if (ordered.length > 1 || (isStreaming && ordered.length >= 1)) {
            const tabsBar = document.createElement('div');
            tabsBar.className = 'selecton-source-tabs';

            for (const item of ordered) {
                const pill = document.createElement('button');
                pill.type = 'button';
                pill.className = 'selecton-source-pill' + (active && item.id === active.id ? ' is-active' : '');
                pill.textContent = item.label;
                pill.title = item.kind === 'dictionary'
                    ? ((item.data && item.data.source) || item.label)
                    : ((item.data && item.data.provider) || item.label);
                pill.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
                pill.onmouseup = (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    activeId = item.id;
                    userPickedTab = true;
                    renderActiveStreamView();
                };
                tabsBar.appendChild(pill);
            }

            if (isStreaming) {
                const loader = document.createElement('span');
                loader.className = 'selecton-source-loading';
                loader.textContent = '⋯';
                loader.title = 'Waiting for remaining providers';
                tabsBar.appendChild(loader);
            }

            panel.appendChild(tabsBar);
        }

        // Body content
        const container = document.createElement('div');
        container.className = 'selecton-hover-panel-container';

        if (!active) {
            container.textContent = isStreaming
                ? (mode === 'dictionary' ? `${chrome.i18n.getMessage('searchingDefinitions') ?? 'Searching'}…` : `${chrome.i18n.getMessage('translating') ?? 'Translating'}…`)
                : (mode === 'dictionary' ? noDefinitionLabel : noTranslationLabel);
        } else if (active.kind === 'ai_explain') {
            const ai = active.data || aiState;
            if (ai.status === 'loading') {
                const loading = document.createElement('div');
                loading.className = 'selecton-ai-loading';
                loading.textContent = 'Asking AI…';
                container.appendChild(loading);
            } else if (ai.status === 'error') {
                const errEl = document.createElement('div');
                errEl.className = 'selecton-ai-error';
                errEl.textContent = ai.error || 'AI explanation failed.';
                container.appendChild(errEl);

                const retryBtn = document.createElement('button');
                retryBtn.type = 'button';
                retryBtn.className = 'selecton-panel-action-btn selecton-ai-retry-btn';
                retryBtn.textContent = '↻ Retry';
                retryBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
                retryBtn.onmouseup = (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    triggerAiExplain(true);
                };
                container.appendChild(retryBtn);
            } else {
                const body = document.createElement('div');
                body.className = 'selecton-ai-body';
                body.textContent = ai.explanation || '';
                container.appendChild(body);
            }
        } else if (active.kind === 'dictionary') {
            const dict = active.data;
            const headrow = document.createElement('div');
            headrow.className = 'selecton-dict-headrow';

            const wordEl = document.createElement('span');
            wordEl.className = 'selecton-dict-word';
            wordEl.textContent = dict.word || word;
            headrow.appendChild(wordEl);

            const isClose = !dict.word || isCloseHeadwordMatch(word, dict.word);
            const isExactAlias = dict.matchType === 'alias' || dict.matchType === 'alias_compact';
            const inlineGloss = (dict.idGloss && active.fromTechDb && (isClose || isExactAlias))
                ? dict.idGloss
                : findSecondaryTranslation();
            if (inlineGloss) {
                const inlineTrans = document.createElement('span');
                inlineTrans.className = 'selecton-dict-inline-trans';
                inlineTrans.textContent = `→ ${inlineGloss}`;
                headrow.appendChild(inlineTrans);
            }

            container.appendChild(headrow);
            if (dict.word && !isClose) {
                const mismatchEl = document.createElement('div');
                mismatchEl.className = 'selecton-dict-mismatch';
                mismatchEl.textContent = `≈ matched for "${word}"`;
                container.appendChild(mismatchEl);
            }
            renderDictionarySection(container, dict, { compact: true });
        } else {
            const trText = active.data && active.data.translation ? active.data.translation : '';
            const trEl = document.createElement('div');
            trEl.className = 'selecton-live-translation';
            trEl.textContent = trText || noTranslationLabel;
            container.appendChild(trEl);
        }

        attachInlineNoteUI({
            panel,
            headerActions: actions,
            container,
            term: word,
            currentNote,
            onNoteUpdated: (nextNote) => { currentNote = nextNote; },
        });

        panel.appendChild(container);
        if (panel._reposition) {
            requestAnimationFrame(() => panel._reposition());
        }
    }

    function seedInitialResult(res) {
        if (!res || !res.ok) return;
        if (res.note && res.note.note) {
            currentNote = res.note;
        }
        if (res.dictionary) {
            const srcLabel = getShortLabelForSource(res.dictionary.source || res.provider);
            const id = getCanonicalSourceId(res.dictionary.source || res.provider);
            resultsMap.set(id, {
                id,
                label: srcLabel,
                kind: 'dictionary',
                priority: res.fromTechDb ? 0 : 10,
                cached: Boolean(res.cached),
                fromTechDb: Boolean(res.fromTechDb),
                data: res.dictionary,
            });
        }
        if (res.translation && res.translation.replaceAll(' ', '').toLowerCase() !== word.replaceAll(' ', '').toLowerCase()) {
            resultsMap.set('translate', {
                id: 'translate',
                label: 'Translate',
                kind: 'translation',
                priority: res.dictionary ? 900 : 10,
                cached: Boolean(res.cached),
                fromTechDb: false,
                data: {
                    translation: res.translation,
                    srcLang: res.srcLang || '',
                    provider: res.provider || 'Google Translate',
                },
            });
        }
    }

    function startFanout() {
        if (mySessionId !== tooltipSessionId || !panel.isConnected) return;
        disconnectStream();
        isStreaming = true;
        userPickedTab = false;
        renderActiveStreamView();

        let port;
        try {
            port = chrome.runtime.connect({ name: 'selecton-lookup-stream' });
        } catch (_) {
            isStreaming = false;
            renderActiveStreamView();
            return;
        }
        activePort = port;

        port.onMessage.addListener((msg) => {
            if (mySessionId !== tooltipSessionId || port !== activePort || !msg) return;
            if (msg.type === 'meta' && Array.isArray(msg.order)) {
                orderMeta = msg.order;
                // Deduplicate hover-seeded 'translate' pill when multi-provider streaming returns 'translate_google'
                const hasMultiGoogle = orderMeta.some((m) => m.id === 'translate_google');
                if (hasMultiGoogle && resultsMap.has('translate') && !resultsMap.has('translate_google')) {
                    const prev = resultsMap.get('translate');
                    if (prev && prev.data && String(prev.data.provider || '').toLowerCase().includes('google')) {
                        resultsMap.delete('translate');
                        resultsMap.set('translate_google', { ...prev, id: 'translate_google', label: 'Google' });
                        if (activeId === 'translate') activeId = 'translate_google';
                    }
                }
                // Align any pre-seeded result priorities with canonical backend order
                for (const m of orderMeta) {
                    if (resultsMap.has(m.id)) {
                        resultsMap.get(m.id).priority = m.priority;
                    }
                }
            } else if (msg.type === 'result' && msg.id && msg.data) {
                if (msg.id === 'translate_google' && resultsMap.has('translate')) {
                    resultsMap.delete('translate');
                }
                resultsMap.set(msg.id, {
                    id: msg.id,
                    label: msg.label || msg.id,
                    kind: msg.kind || 'dictionary',
                    priority: typeof msg.priority === 'number' ? msg.priority : 500,
                    cached: Boolean(msg.cached),
                    fromTechDb: Boolean(msg.fromTechDb),
                    data: msg.data,
                });
                renderActiveStreamView();
            } else if (msg.type === 'note' && msg.note && msg.note.note) {
                currentNote = msg.note;
                renderActiveStreamView();
            } else if (msg.type === 'done') {
                isStreaming = false;
                renderActiveStreamView();
                disconnectStream();
            }
        });

        port.onDisconnect.addListener(() => {
            if (port === activePort) {
                activePort = null;
                isStreaming = false;
                if (panel.isConnected && mySessionId === tooltipSessionId) {
                    renderActiveStreamView();
                }
            }
        });

        try {
            port.postMessage({
                type: 'start_fanout',
                payload: {
                    ...getPayload(),
                    mode,
                },
            });
        } catch (_) {
            disconnectStream();
            renderActiveStreamView();
        }
    }

    if (triggerWrapper) {
        triggerWrapper._onTriggerClick = () => {
            if (panel._isVisible && panel._isPinned) {
                panel._hide(true);
            } else {
                panel._revealAndPin();
                startFanout();
            }
        };
    }

    panel._seedInitialResult = seedInitialResult;
    panel._startFanout = startFanout;
    panel._triggerAiExplain = triggerAiExplain;

    return { seedInitialResult, startFanout, triggerAiExplain, disconnectStream };
}

function buildTranslatePayload(word, sourceLang, targetLang, extra = {}) {
    return {
        text: word,
        sourceLang,
        targetLang,
        isSingleWord: isLikelySingleWordForDict(word),
        dictionaryLookupForSingleWord: configs.dictionaryLookupForSingleWord !== false,
        dictionaryWordsAmount: Number(configs.dictionaryButtonWordsAmount) || 1,
        dictionaryProviders: configs.dictionaryProviders,
        maxChars: configs.dictionaryButtonResponseCharsAmount ?? 350,
        techDictionaryEnabled: configs.techDictionaryEnabled !== false,
        translationCacheEnabled: configs.translationCacheEnabled !== false,
        translationCacheMaxEntries: configs.translationCacheMaxEntries || 2000,
        localAiEnabled: configs.localAiEnabled !== false,
        localAiProvider: configs.localAiProvider || 'auto',
        localAiEndpoint: configs.localAiEndpoint || 'http://127.0.0.1:11434',
        localAiModel: configs.localAiModel || 'qwen2.5:1.5b',
        localAiFallbackTimeoutMs: configs.localAiFallbackTimeoutMs || 1200,
        ...extra,
    };
}

function addTranslateButton(onFinish, selectionLength, wordsCount, options = {}) {
    const mySessionId = tooltipSessionId;
    const textSnapshot = selectedText;

    // Show Translate button IMMEDIATELY without blocking on chrome.i18n.detectLanguage!
    const translateButton = setRegularTranslateButton(
        undefined,
        selectionLength,
        wordsCount,
        textSnapshot,
        mySessionId,
        options
    );

    // Run language detection asynchronously in background (for info panel / hide rule only — no redirect href needed)
    try {
        if (chrome.i18n && chrome.i18n.detectLanguage) {
            chrome.i18n.detectLanguage(textSnapshot, (result) => {
                if (mySessionId !== tooltipSessionId || !translateButton || !translateButton.isConnected) return;
                const langs = result && result.languages;
                if (langs && langs.length > 0) {
                    const detectedLang = langs[0].language;
                    if (configs.showInfoPanel && result.isReliable && !configs.verticalLayoutTooltip && infoPanel && infoPanel.isConnected) {
                        if (!infoPanel.innerText.includes(`· ${detectedLang}`)) {
                            infoPanel.innerText += ` · ${detectedLang}`;
                        }
                    }

                    const userBaseLang = String(configs.languageToTranslate || 'en').split(/[-_]/)[0].toLowerCase();
                    const detBaseLang = String(detectedLang || '').split(/[-_]/)[0].toLowerCase();
                    const maxDictWords = configs.techDictionaryEnabled !== false
                        ? Math.max(Number(configs.dictionaryButtonWordsAmount) || 1, 4)
                        : (Number(configs.dictionaryButtonWordsAmount) || 1);
                    const keepForUnifiedDict =
                        configs.combineTranslateAndDictionary !== false && wordsCount <= maxDictWords;
                    if (!options.autoOpenTranslate && !keepForUnifiedDict && configs.hideTranslateButtonForUserLanguage && result.isReliable && detBaseLang === userBaseLang && !isLikelySingleWordForDict(textSnapshot)) {
                        if (activeTranslatePanelController && activeTranslatePanelController._isPinned) return;
                        translateButton.style.display = 'none';
                        if (typeof clampTooltipToViewport === 'function') clampTooltipToViewport();
                    }
                }
            });
        }
    } catch (e) {
        if (configs.debugMode) console.log(e);
    }

    if (onFinish) onFinish();
    return translateButton;
}

function setRegularTranslateButton(languageOfSelectedText, selectionLength, wordsCount, textSnapshot, mySessionId, options = {}) {
    const textToUse = textSnapshot || selectedText;
    const translateButton = typeof addHoverPopupTooltipButton === 'function'
        ? addHoverPopupTooltipButton(translateLabel, translateButtonIcon, null)
        : addLinkTooltipButton(translateLabel, translateButtonIcon, returnTranslateUrl(textToUse, configs.languageToTranslate, languageOfSelectedText));
    translateButton.setAttribute('id', 'selecton-translate-button');

    const wantLive = configs.liveTranslation && selectionLength < 500;
    const wantAutoOpen = Boolean((options && options.autoOpenTranslate) || configs.displayTranslateImmediately);

    if (wantLive || wantAutoOpen) {
        if (configs.translateSingleWordsImmediately && wordsCount === 1 && !/[:\/"'']/.test(textToUse) && !wantAutoOpen) {
            fetchTranslationFast(textToUse, 'auto', configs.languageToTranslate, null, translateButton, true, mySessionId);
        } else {
            translateButton.removeAttribute('title');
            if (translateButton._triggerEl) translateButton._triggerEl.removeAttribute('title');
            if (translateButton._linkEl) translateButton._linkEl.removeAttribute('title');
            const panel = setLiveTranslateOnHoverButton(
                textToUse,
                'auto',
                configs.languageToTranslate,
                translateButton,
                mySessionId,
                wantAutoOpen
            );
            activeTranslatePanelController = panel;
        }
    }

    return translateButton;
}

function setLiveTranslateOnHoverButton(word, sourceLang, targetLang, translateButton, mySessionId, autoOpen = false) {
    let requestPromise = null;
    let rendered = false;
    let prefetchedNeedsTrans = null;
    const hoverDelay = configs.delayToRevealTranslateTooltip ?? 180;
    let streamCtrl = null;

    function ensureFetched() {
        if (!requestPromise && !(streamCtrl && liveTranslationPanel._isPinned)) {
            rendered = true;
            requestPromise = fetchTranslationFast(
                word,
                sourceLang,
                targetLang,
                liveTranslationPanel,
                translateButton,
                false,
                mySessionId,
                streamCtrl
            );
        } else if (prefetchedNeedsTrans && !(streamCtrl && liveTranslationPanel._isPinned)) {
            const pending = prefetchedNeedsTrans;
            prefetchedNeedsTrans = null;
            fillMissingInlineTranslation(pending, word, sourceLang, targetLang, liveTranslationPanel, mySessionId, streamCtrl);
        }
        return requestPromise;
    }

    const liveTranslationPanel = createHoverPanelForButton(
        translateButton,
        `<div class="selecton-hover-panel-container">${chrome.i18n.getMessage('translating') ?? 'Translating'}...</div>`,
        () => {
            if ((!rendered || prefetchedNeedsTrans) && !liveTranslationPanel._isPinned) {
                ensureFetched();
            }
        },
        false,
        true,
        false,
        true,
        false,
        hoverDelay
    );
    liveTranslationPanel.classList.add('selecton-hover-panel-content');
    liveTranslationPanel._isSingleWordCard = isLikelySingleWordForDict(word);
    translateButton.appendChild(liveTranslationPanel);

    streamCtrl = attachStreamingMultiSourceSupport(liveTranslationPanel, translateButton, {
        word,
        mode: 'translate',
        mySessionId,
        getPayload: () => buildTranslatePayload(word, sourceLang, targetLang),
    });

    // Local-only speculative prefetch (SQLite + WASM LRU cache — zero wasted network calls!)
    if (configs.prefetchTranslation && word.length <= 150 && !autoOpen) {
        setTimeout(() => {
            if (mySessionId === tooltipSessionId && !requestPromise && !liveTranslationPanel._isPinned) {
                chrome.runtime.sendMessage(
                    { type: 'translate_fast', payload: buildTranslatePayload(word, sourceLang, targetLang, { localOnly: true }) },
                    (res) => {
                        if (mySessionId !== tooltipSessionId || !liveTranslationPanel.isConnected) return;
                        if (!chrome.runtime.lastError && res && res.ok) {
                            rendered = true;
                            requestPromise = Promise.resolve(res);
                            if (res.needsTranslation && !res.translation) {
                                prefetchedNeedsTrans = res;
                            }
                            streamCtrl.seedInitialResult(res);
                            renderTranslationCard(res, word, liveTranslationPanel, translateButton, false);
                        }
                    }
                );
            }
        }, 30);
    }

    // Immediate open & pin when invoked via Tab / Ctrl+Space or "Display translate immediately"
    if (autoOpen) {
        rendered = true;
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (mySessionId !== tooltipSessionId || !liveTranslationPanel.isConnected) return;
                liveTranslationPanel._revealAndPin();
                streamCtrl.startFanout();
            });
        });
    }

    return liveTranslationPanel;
}

function renderTranslationCard(res, word, liveTranslationPanel, translateButton, showResultInButton) {
    const noTranslationLabel = chrome.i18n.getMessage('noTranslationFound') ?? 'No translation found';
    if (!res || !res.ok || (!res.translation && !res.dictionary)) {
        if (liveTranslationPanel) {
            liveTranslationPanel.innerText = noTranslationLabel;
            if (liveTranslationPanel._reposition) liveTranslationPanel._reposition();
        }
        return;
    }

    const translated = res.translation || '';
    const originLanguage = res.srcLang || '';
    const provider = res.provider || 'Google Translate';
    const isSameText = translated && translated.replaceAll(' ', '').toLowerCase() === word.replaceAll(' ', '').toLowerCase();
    const usefulTranslation = translated && !isSameText ? translated : '';
    const isDictFirst = Boolean(res.dictionary && (res.displayMode === 'dictionary_first' || !usefulTranslation));
    const primaryDef = res.dictionary?.meanings?.[0]?.definitions?.[0] || '';
    const copyPayload = usefulTranslation || primaryDef || translated;

    if (showResultInButton) {
        if (usefulTranslation) {
            const targetRoot = translateButton._triggerEl || translateButton._linkEl || translateButton;
            const span = targetRoot.querySelector('span') || targetRoot;
            span.innerText = usefulTranslation;
            span.classList.add('selecton-live-translation');
            targetRoot.title = `Source: ${provider}${res.cached ? ' (cached)' : ''}`;
            if (typeof clampTooltipToViewport === 'function') clampTooltipToViewport();
        }
        return;
    }

    if (!liveTranslationPanel) return;

    liveTranslationPanel.innerText = '';
    liveTranslationPanel.classList.add('selecton-hover-panel-content');
    liveTranslationPanel.style.padding = '0';

    const header = document.createElement('div');
    header.className = 'selecton-hover-panel-header';

    const headerSource = isDictFirst ? (res.dictionary.source || provider) : provider;
    const headerLang = !isDictFirst && originLanguage ? ` · ${originLanguage}` : '';
    const titleWrap = document.createElement('span');
    titleWrap.textContent = headerSource + headerLang;
    header.appendChild(titleWrap);

    const actions = document.createElement('span');
    actions.className = 'selecton-panel-actions';

    if (res.cached) {
        const badge = document.createElement('span');
        badge.className = 'selecton-panel-badge';
        badge.textContent = res.fuzzy ? '⚡ stem' : '⚡';
        badge.title = res.fuzzy ? 'Matched from cached base word' : 'From cache';
        actions.appendChild(badge);
    }

    if (configs.aiExplainEnabled !== false && liveTranslationPanel._triggerAiExplain) {
        const aiBtn = document.createElement('button');
        aiBtn.type = 'button';
        aiBtn.className = 'selecton-panel-action-btn selecton-ai-btn';
        aiBtn.textContent = '✦ AI';
        aiBtn.title = 'Explain in context with AI';
        aiBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        aiBtn.onmouseup = (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (liveTranslationPanel._seedInitialResult) {
                liveTranslationPanel._seedInitialResult(res);
            }
            liveTranslationPanel._triggerAiExplain(false);
        };
        actions.appendChild(aiBtn);
    }

    if (copyPayload) {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'selecton-panel-action-btn';
        copyBtn.textContent = 'Copy';
        copyBtn.title = usefulTranslation ? 'Copy translation' : 'Copy definition';
        copyBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        copyBtn.onmouseup = (e) => {
            e.stopPropagation();
            e.preventDefault();
            try {
                copyManuallyToClipboard(copyPayload);
                copyBtn.textContent = '✓ Copied';
                setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy'; }, 900);
            } catch (_) {}
        };
        actions.appendChild(copyBtn);
    }

    if (isDictFirst && res.dictionary && res.dictionary.sourceUrl) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'selecton-panel-action-btn';
        openBtn.textContent = '↗';
        openBtn.title = `Open ${res.dictionary.source || 'source'}`;
        openBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
        openBtn.onmouseup = (e) => {
            e.stopPropagation();
            e.preventDefault();
            try {
                chrome.runtime.sendMessage({ type: 'selecton-open-new-tab', url: res.dictionary.sourceUrl, focused: true });
            } catch (_) {}
        };
        actions.appendChild(openBtn);
    }

    header.appendChild(actions);

    const container = document.createElement('div');
    container.className = 'selecton-hover-panel-container';

    if (isDictFirst) {
        const headrow = document.createElement('div');
        headrow.className = 'selecton-dict-headrow';

        const wordEl = document.createElement('span');
        wordEl.className = 'selecton-dict-word';
        wordEl.textContent = res.dictionary.word || word;
        headrow.appendChild(wordEl);

        if (usefulTranslation) {
            const inlineTrans = document.createElement('span');
            inlineTrans.className = 'selecton-dict-inline-trans';
            inlineTrans.textContent = `→ ${usefulTranslation}`;
            headrow.appendChild(inlineTrans);
        }

        container.appendChild(headrow);
        if (res.dictionary.word && !isCloseHeadwordMatch(word, res.dictionary.word)) {
            const mismatchEl = document.createElement('div');
            mismatchEl.className = 'selecton-dict-mismatch';
            mismatchEl.textContent = `≈ matched for "${word}"`;
            container.appendChild(mismatchEl);
        }
        renderDictionarySection(container, res.dictionary, { compact: true });
    } else {
        if (translated) {
            const trEl = document.createElement('div');
            trEl.className = 'selecton-live-translation';
            trEl.textContent = isSameText && !res.dictionary ? noTranslationLabel : translated;
            container.appendChild(trEl);
        }
        if (res.dictionary) {
            renderDictionarySection(container, res.dictionary);
        }
    }

    if (typeof attachInlineNoteUI === 'function') {
        attachInlineNoteUI({
            panel: liveTranslationPanel,
            headerActions: actions,
            container,
            term: word,
            currentNote: res.note || null,
            onNoteUpdated: (nextNote) => {
                res.note = nextNote;
                if (liveTranslationPanel._seedInitialResult) {
                    liveTranslationPanel._seedInitialResult({ ok: true, note: nextNote });
                }
            },
        });
    }

    liveTranslationPanel.appendChild(header);
    liveTranslationPanel.appendChild(container);

    if (liveTranslationPanel._reposition) {
        requestAnimationFrame(() => liveTranslationPanel._reposition());
    }
}

function fillMissingInlineTranslation(res, word, sourceLang, targetLang, liveTranslationPanel, mySessionId = tooltipSessionId, streamCtrl = null) {
    if (!res || !word || !liveTranslationPanel || !liveTranslationPanel.isConnected) return;
    const payload = buildTranslatePayload(word, sourceLang, targetLang, { translateOnly: true });
    try {
        chrome.runtime.sendMessage({ type: 'translate_fast', payload }, (tr) => {
            if (mySessionId !== tooltipSessionId || !liveTranslationPanel.isConnected) return;
            if (chrome.runtime.lastError || !tr || !tr.ok || !tr.translation) return;
            const trText = String(tr.translation).trim();
            if (!trText || trText.replaceAll(' ', '').toLowerCase() === word.replaceAll(' ', '').toLowerCase()) return;

            res.translation = trText;
            res.srcLang = tr.srcLang || res.srcLang || '';
            res.needsTranslation = false;

            if (streamCtrl) {
                streamCtrl.seedInitialResult({
                    ok: true,
                    translation: trText,
                    srcLang: tr.srcLang || '',
                    provider: tr.provider || 'Google Translate',
                    cached: Boolean(tr.cached),
                });
            }

            if (!liveTranslationPanel._isPinned) {
                const headrow = liveTranslationPanel.querySelector('.selecton-dict-headrow');
                if (headrow && !headrow.querySelector('.selecton-dict-inline-trans')) {
                    const inlineTrans = document.createElement('span');
                    inlineTrans.className = 'selecton-dict-inline-trans';
                    inlineTrans.textContent = `→ ${trText}`;
                    headrow.appendChild(inlineTrans);
                    if (liveTranslationPanel._reposition) {
                        requestAnimationFrame(() => liveTranslationPanel._reposition());
                    }
                }
            }
        });
    } catch (_) {}
}

function fetchTranslationFast(word, sourceLang, targetLang, liveTranslationPanel, translateButton, showResultInButton = false, mySessionId = tooltipSessionId, streamCtrl = null) {
    return new Promise((resolve) => {
        const payload = buildTranslatePayload(word, sourceLang, targetLang);

        try {
            chrome.runtime.sendMessage({ type: 'translate_fast', payload }, (response) => {
                if (mySessionId !== tooltipSessionId) {
                    resolve(null);
                    return;
                }
                if (streamCtrl && response && response.ok) {
                    streamCtrl.seedInitialResult(response);
                }
                // If user already manually clicked & started streaming, don't overwrite the multi-source pill view
                if (liveTranslationPanel && liveTranslationPanel._isPinned && streamCtrl) {
                    resolve(response);
                    return;
                }
                if (chrome.runtime.lastError) {
                    renderTranslationCard(null, word, liveTranslationPanel, translateButton, showResultInButton);
                    resolve(null);
                    return;
                }
                renderTranslationCard(response, word, liveTranslationPanel, translateButton, showResultInButton);
                if (response && response.ok && response.needsTranslation && !response.translation && liveTranslationPanel && !showResultInButton) {
                    fillMissingInlineTranslation(response, word, sourceLang, targetLang, liveTranslationPanel, mySessionId, streamCtrl);
                }
                resolve(response);
            });
        } catch (e) {
            renderTranslationCard(null, word, liveTranslationPanel, translateButton, showResultInButton);
            resolve(null);
        }
    });
}
