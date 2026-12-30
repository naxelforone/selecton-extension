// Unified Translate + Dictionary hover button & fast inline backfill (global scope)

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
        localAiEnabled: configs.localAiEnabled === true,
        localAiProvider: configs.localAiProvider || 'off',
        localAiEndpoint: configs.localAiEndpoint || 'http://127.0.0.1:11434',
        localAiModel: configs.localAiModel || 'qwen2.5:1.5b',
        localAiFallbackTimeoutMs: configs.localAiFallbackTimeoutMs || 1200,
        ...extra,
    };
}

function addTranslateButton(onFinish, selectionLength, wordsCount, options = {}) {
    const mySessionId = tooltipSessionId;
    const textSnapshot = selectedText;

    const translateButton = setRegularTranslateButton(
        undefined,
        selectionLength,
        wordsCount,
        textSnapshot,
        mySessionId,
        options
    );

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
