function addDictionaryButton(selectionLength) {
    try {
        const locale = configs.languageToTranslate;
        const wikiUrl = 'https://' +
            (locale ? locale + '.' : '') +
            `wikipedia.org/w/index.php?search=${encodeURIComponent(selectedText)}`;
        const dictButton = typeof addHoverPopupTooltipButton === 'function'
            ? addHoverPopupTooltipButton(dictionaryLabel, dictionaryButtonIcon, null)
            : addLinkTooltipButton(dictionaryLabel, dictionaryButtonIcon, wikiUrl);

        if (selectionLength < 500) {
            dictButton.removeAttribute('title');
            if (dictButton._triggerEl) dictButton._triggerEl.removeAttribute('title');
            if (dictButton._linkEl) dictButton._linkEl.removeAttribute('title');
            setLiveDictionaryButton(selectedText, dictButton);
        }
    } catch (e) {
        if (configs.debugMode) console.log(e);
    }
}

function setLiveDictionaryButton(word, dictButton) {
    const mySessionId = tooltipSessionId;
    let fetched = false;
    let streamCtrl = null;

    const definitionPanel = createHoverPanelForButton(
        dictButton,
        `<div class="selecton-hover-panel-container">${chrome.i18n.getMessage('searchingDefinitions') ?? 'Searching'}...</div>`,
        onShow,
        false,
        true,
        false,
        true,
        false,
        configs.delayToRevealTranslateTooltip ?? 220
    );
    definitionPanel.classList.add('selecton-hover-panel-content');
    dictButton.appendChild(definitionPanel);

    if (typeof attachStreamingMultiSourceSupport === 'function') {
        streamCtrl = attachStreamingMultiSourceSupport(definitionPanel, dictButton, {
            word,
            mode: 'dictionary',
            mySessionId,
            getPayload: () => ({
                text: word,
                locale: configs.languageToTranslate || 'en',
                targetLang: configs.languageToTranslate || 'en',
                maxChars: configs.dictionaryButtonResponseCharsAmount ?? 350,
                cacheEnabled: configs.translationCacheEnabled !== false,
                cacheMaxEntries: configs.translationCacheMaxEntries || 2000,
                techDictionaryEnabled: configs.techDictionaryEnabled !== false,
                dictionaryProviders: configs.dictionaryProviders,
                isSingleWord: typeof isLikelySingleWordForDict === 'function'
                    ? isLikelySingleWordForDict(word)
                    : !/\s/.test(word.trim()),
                dictionaryWordsAmount: Number(configs.dictionaryButtonWordsAmount) || 1,
                localAiEnabled: configs.localAiEnabled !== false,
                localAiProvider: configs.localAiProvider || 'auto',
                localAiEndpoint: configs.localAiEndpoint || 'http://127.0.0.1:11434',
                localAiModel: configs.localAiModel || 'qwen2.5:1.5b',
            }),
        });
    }

    function onShow() {
        if (!fetched && !definitionPanel._isPinned) {
            fetched = true;
            fetchDefinitionFast(word, definitionPanel, dictButton, mySessionId, streamCtrl);
        }
    }
}

function fetchDefinitionFast(text, definitionPanel, dictButton, mySessionId, streamCtrl = null) {
    const nothingFoundLabel = chrome.i18n.getMessage('noDefinitionFound') ?? 'No definition found';
    const isSingleWord = typeof isLikelySingleWordForDict === 'function'
        ? isLikelySingleWordForDict(text)
        : !/\s/.test(text.trim());

    chrome.runtime.sendMessage(
        {
            type: 'dictionary_lookup',
            payload: {
                text,
                locale: configs.languageToTranslate || 'en',
                maxChars: configs.dictionaryButtonResponseCharsAmount ?? 350,
                cacheEnabled: configs.translationCacheEnabled !== false,
                cacheMaxEntries: configs.translationCacheMaxEntries || 2000,
                techDictionaryEnabled: configs.techDictionaryEnabled !== false,
                dictionaryProviders: configs.dictionaryProviders,
                isSingleWord,
            },
        },
        (res) => {
            if (mySessionId !== tooltipSessionId || !definitionPanel || !definitionPanel.isConnected) return;

            if (streamCtrl && res && res.ok) {
                streamCtrl.seedInitialResult(res);
            }
            // If user already manually clicked & started streaming, don't overwrite the multi-source pill view
            if (definitionPanel._isPinned && streamCtrl) return;

            if (chrome.runtime.lastError || !res || !res.ok || (!res.dictionary && !res.translation)) {
                definitionPanel.innerText = nothingFoundLabel;
                if (definitionPanel._reposition) definitionPanel._reposition();
                return;
            }

            const dict = res.dictionary;
            definitionPanel.innerText = '';
            definitionPanel.classList.add('selecton-hover-panel-content');
            definitionPanel.style.padding = '0';

            const header = document.createElement('div');
            header.className = 'selecton-hover-panel-header';

            const title = document.createElement('span');
            title.textContent = (dict && dict.source) || res.provider || 'Dictionary';
            header.appendChild(title);

            const actions = document.createElement('span');
            actions.className = 'selecton-panel-actions';

            if (res.cached) {
                const badge = document.createElement('span');
                badge.className = 'selecton-panel-badge';
                badge.textContent = '⚡';
                badge.title = 'From cache';
                actions.appendChild(badge);
            }

            if (dict && dict.sourceUrl) {
                const openBtn = document.createElement('button');
                openBtn.type = 'button';
                openBtn.className = 'selecton-panel-action-btn';
                openBtn.textContent = '↗';
                openBtn.title = `Open ${dict.source || 'source'}`;
                openBtn.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); };
                openBtn.onmouseup = (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    try {
                        chrome.runtime.sendMessage({ type: 'selecton-open-new-tab', url: dict.sourceUrl, focused: true });
                    } catch (_) {}
                };
                actions.appendChild(openBtn);
            }

            header.appendChild(actions);

            const container = document.createElement('div');
            container.className = 'selecton-hover-panel-container';

            if (!dict && res.translation) {
                const trEl = document.createElement('div');
                trEl.className = 'selecton-live-translation';
                trEl.textContent = res.translation;
                container.appendChild(trEl);
            } else if (typeof renderDictionarySection === 'function') {
                const headrow = document.createElement('div');
                headrow.className = 'selecton-dict-headrow';

                const wordEl = document.createElement('span');
                wordEl.className = 'selecton-dict-word';
                wordEl.textContent = dict.word || text;
                headrow.appendChild(wordEl);

                const rawGloss = (dict.idGloss && res.fromTechDb)
                    ? dict.idGloss
                    : (res.translation || dict.idGloss || '');
                const isSameGloss = rawGloss && rawGloss.replaceAll(' ', '').toLowerCase() === text.replaceAll(' ', '').toLowerCase();
                const inlineGloss = rawGloss && !isSameGloss ? rawGloss : '';
                if (inlineGloss) {
                    const glossEl = document.createElement('span');
                    glossEl.className = 'selecton-dict-inline-trans';
                    glossEl.textContent = `→ ${inlineGloss}`;
                    headrow.appendChild(glossEl);
                }

                container.appendChild(headrow);
                renderDictionarySection(container, dict, { compact: true });
                if (res.needsTranslation && !inlineGloss && typeof fillMissingInlineTranslation === 'function') {
                    fillMissingInlineTranslation(res, text, 'auto', configs.languageToTranslate || 'en', definitionPanel, mySessionId, streamCtrl);
                }
            } else {
                const fallbackDef = dict?.meanings?.[0]?.definitions?.[0] || nothingFoundLabel;
                container.textContent = fallbackDef;
            }

            if (typeof attachInlineNoteUI === 'function') {
                attachInlineNoteUI({
                    panel: definitionPanel,
                    headerActions: actions,
                    container,
                    term: text,
                    currentNote: res.note || null,
                    onNoteUpdated: (nextNote) => {
                        res.note = nextNote;
                        if (definitionPanel._seedInitialResult) {
                            definitionPanel._seedInitialResult({ ok: true, note: nextNote });
                        }
                    },
                });
            }

            definitionPanel.appendChild(header);
            definitionPanel.appendChild(container);

            if (definitionPanel._reposition) {
                requestAnimationFrame(() => definitionPanel._reposition());
            }
        }
    );
}
