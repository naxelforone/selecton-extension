// Streaming multi-source pill controller + on-demand ✦ AI Explain UI (global scope)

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
                const hasMultiGoogle = orderMeta.some((m) => m.id === 'translate_google');
                if (hasMultiGoogle && resultsMap.has('translate') && !resultsMap.has('translate_google')) {
                    const prev = resultsMap.get('translate');
                    if (prev && prev.data && String(prev.data.provider || '').toLowerCase().includes('google')) {
                        resultsMap.delete('translate');
                        resultsMap.set('translate_google', { ...prev, id: 'translate_google', label: 'Google' });
                        if (activeId === 'translate') activeId = 'translate_google';
                    }
                }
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
