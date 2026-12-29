function isLikelySingleWordForDict(text) {
    const t = (text || '').trim();
    if (!t || t.length < 2 || t.length > 40) return false;
    if (/\s/.test(t) || t.includes('://') || t.includes('/') || t.includes('@')) return false;
    const core = t.replace(/^[.,!?;:"'()«»“”—–-]+|[.,!?;:"'()«»“”—–-]+$/g, '');
    return core.length >= 2 && !/\d/.test(core);
}

function renderDictionarySection(container, dictionary, options = {}) {
    if (!dictionary || !Array.isArray(dictionary.meanings) || dictionary.meanings.length === 0) return;

    const section = document.createElement('div');
    section.className = 'selecton-dict-section';

    if (dictionary.category || dictionary.phonetic || dictionary.audioUrl) {
        const meta = document.createElement('div');
        meta.className = 'selecton-dict-meta';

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
            audioBtn.className = 'selecton-panel-action-btn';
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

    if (options.showIdGloss && dictionary.idGloss) {
        const glossEl = document.createElement('div');
        glossEl.className = 'selecton-dict-gloss';
        glossEl.textContent = `ID: ${dictionary.idGloss}`;
        section.appendChild(glossEl);
    }

    for (const meaning of dictionary.meanings.slice(0, 2)) {
        if (meaning.partOfSpeech) {
            const pos = document.createElement('div');
            pos.className = 'selecton-dict-pos';
            pos.textContent = meaning.partOfSpeech;
            section.appendChild(pos);
        }
        for (const def of (meaning.definitions || []).slice(0, 2)) {
            const dEl = document.createElement('div');
            dEl.className = 'selecton-dict-def';
            dEl.textContent = `• ${def}`;
            section.appendChild(dEl);
        }
    }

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

function addTranslateButton(onFinish, selectionLength, wordsCount, options = {}) {
    const mySessionId = tooltipSessionId;
    const textSnapshot = selectedText;
    let detectedLang = undefined;

    // Show Translate button IMMEDIATELY without blocking on chrome.i18n.detectLanguage!
    const translateButton = setRegularTranslateButton(
        undefined,
        selectionLength,
        wordsCount,
        textSnapshot,
        mySessionId,
        options
    );

    // Run language detection asynchronously in background
    try {
        if (chrome.i18n && chrome.i18n.detectLanguage) {
            chrome.i18n.detectLanguage(textSnapshot, (result) => {
                if (mySessionId !== tooltipSessionId || !translateButton || !translateButton.isConnected) return;
                const langs = result && result.languages;
                if (langs && langs.length > 0) {
                    detectedLang = langs[0].language;
                    if (configs.showInfoPanel && result.isReliable && !configs.verticalLayoutTooltip && infoPanel && infoPanel.isConnected) {
                        if (!infoPanel.innerText.includes(`· ${detectedLang}`)) {
                            infoPanel.innerText += ` · ${detectedLang}`;
                        }
                    }

                    // Update click-out URL with detected language
                    const target = (detectedLang === configs.languageToTranslate && !configs.hideTranslateButtonForUserLanguage)
                        ? 'en'
                        : configs.languageToTranslate;
                    const nextUrl = returnTranslateUrl(textSnapshot, target, detectedLang);
                    if (translateButton.setHref) translateButton.setHref(nextUrl);
                    else translateButton.href = nextUrl;

                    // Respect hideTranslateButtonForUserLanguage only when NOT auto-opened by Ctrl+Space
                    const userBaseLang = String(configs.languageToTranslate || 'en').split(/[-_]/)[0].toLowerCase();
                    const detBaseLang = String(detectedLang || '').split(/[-_]/)[0].toLowerCase();
                    if (!options.autoOpenTranslate && configs.hideTranslateButtonForUserLanguage && result.isReliable && detBaseLang === userBaseLang && !isLikelySingleWordForDict(textSnapshot)) {
                        // Hide button cleanly only for clear same-language multi-word phrases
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
    const translateUrl = (languageOfSelectedText === configs.languageToTranslate && !configs.hideTranslateButtonForUserLanguage)
        ? returnTranslateUrl(textToUse, 'en', languageOfSelectedText)
        : returnTranslateUrl(textToUse, configs.languageToTranslate, languageOfSelectedText);

    const translateButton = typeof addHoverLinkTooltipButton === 'function'
        ? addHoverLinkTooltipButton(translateLabel, translateButtonIcon, translateUrl)
        : addLinkTooltipButton(translateLabel, translateButtonIcon, translateUrl);
    translateButton.setAttribute('id', 'selecton-translate-button');

    const wantLive = configs.liveTranslation && selectionLength < 500;
    const wantAutoOpen = Boolean((options && options.autoOpenTranslate) || configs.displayTranslateImmediately);

    if (wantLive || wantAutoOpen) {
        if (configs.translateSingleWordsImmediately && wordsCount === 1 && !/[:\/"'']/.test(textToUse) && !wantAutoOpen) {
            fetchTranslationFast(textToUse, 'auto', configs.languageToTranslate, null, translateButton, true, mySessionId);
        } else {
            // Remove native browser tooltip so black "Translate" box never covers the translation panel
            translateButton.removeAttribute('title');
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
    const hoverDelay = configs.delayToRevealTranslateTooltip ?? 180;

    function ensureFetched() {
        if (!requestPromise) {
            rendered = true;
            requestPromise = fetchTranslationFast(
                word,
                sourceLang,
                targetLang,
                liveTranslationPanel,
                translateButton,
                false,
                mySessionId
            );
        }
        return requestPromise;
    }

    const liveTranslationPanel = createHoverPanelForButton(
        translateButton,
        `<div class="selecton-hover-panel-container">${chrome.i18n.getMessage('translating') ?? 'Translating'}...</div>`,
        () => {
            if (!rendered) {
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

    // Speculative prefetch for words & short phrases so hover / Tab feels instant!
    if (configs.prefetchTranslation && word.length <= 150 && !autoOpen) {
        setTimeout(() => {
            if (mySessionId === tooltipSessionId && !requestPromise) {
                ensureFetched();
            }
        }, 40);
    }

    // Immediate open & pin when invoked via Tab or "Display translate immediately"
    // Start fetch immediately so cached entries resolve BEFORE the card even paints!
    if (autoOpen) {
        ensureFetched();
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (mySessionId !== tooltipSessionId || !liveTranslationPanel.isConnected) return;
                liveTranslationPanel._revealAndPin();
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

    if (showResultInButton) {
        if (translated && !isSameText) {
            const targetRoot = translateButton._linkEl || translateButton;
            const span = targetRoot.querySelector('span') || targetRoot;
            span.innerText = translated;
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

    // Header with provider, language, cached badge, and inline Copy button
    const header = document.createElement('div');
    header.className = 'selecton-hover-panel-header';

    const titleWrap = document.createElement('span');
    titleWrap.textContent = provider + (originLanguage ? ` · ${originLanguage}` : '');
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

    if (translated) {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'selecton-panel-action-btn';
        copyBtn.textContent = 'Copy';
        copyBtn.title = 'Copy translation';
        copyBtn.onmousedown = (e) => {
            e.stopPropagation();
            e.preventDefault();
        };
        copyBtn.onmouseup = (e) => {
            e.stopPropagation();
            e.preventDefault();
            try {
                copyManuallyToClipboard(translated);
                copyBtn.textContent = '✓ Copied';
                setTimeout(() => {
                    if (copyBtn.isConnected) copyBtn.textContent = 'Copy';
                }, 900);
            } catch (_) {}
        };
        actions.appendChild(copyBtn);
    }

    header.appendChild(actions);

    const container = document.createElement('div');
    container.className = 'selecton-hover-panel-container';

    if (translated) {
        const trEl = document.createElement('div');
        trEl.className = 'selecton-live-translation';
        trEl.textContent = isSameText && !res.dictionary ? noTranslationLabel : translated;
        container.appendChild(trEl);
    }

    if (res.dictionary) {
        renderDictionarySection(container, res.dictionary);
    }

    // Always keep the quiet metadata header cleanly at the top of the card
    liveTranslationPanel.appendChild(header);
    liveTranslationPanel.appendChild(container);

    if (liveTranslationPanel._reposition) {
        requestAnimationFrame(() => liveTranslationPanel._reposition());
    }
}

function fetchTranslationFast(word, sourceLang, targetLang, liveTranslationPanel, translateButton, showResultInButton = false, mySessionId = tooltipSessionId) {
    return new Promise((resolve) => {
        const payload = {
            text: word,
            sourceLang,
            targetLang,
            isSingleWord: isLikelySingleWordForDict(word),
            dictionaryLookupForSingleWord: configs.dictionaryLookupForSingleWord !== false,
            techDictionaryEnabled: configs.techDictionaryEnabled !== false,
            translationCacheEnabled: configs.translationCacheEnabled !== false,
            translationCacheMaxEntries: configs.translationCacheMaxEntries || 2000,
            localAiEnabled: configs.localAiEnabled !== false,
            localAiProvider: configs.localAiProvider || 'auto',
            localAiEndpoint: configs.localAiEndpoint || 'http://127.0.0.1:11434',
            localAiModel: configs.localAiModel || 'qwen2.5:1.5b',
            localAiFallbackTimeoutMs: configs.localAiFallbackTimeoutMs || 1200,
        };

        try {
            chrome.runtime.sendMessage({ type: 'translate_fast', payload }, (response) => {
                if (mySessionId !== tooltipSessionId) {
                    resolve(null);
                    return;
                }
                if (chrome.runtime.lastError) {
                    renderTranslationCard(null, word, liveTranslationPanel, translateButton, showResultInButton);
                    resolve(null);
                    return;
                }
                renderTranslationCard(response, word, liveTranslationPanel, translateButton, showResultInButton);
                resolve(response);
            });
        } catch (e) {
            renderTranslationCard(null, word, liveTranslationPanel, translateButton, showResultInButton);
            resolve(null);
        }
    });
}
