function addDictionaryButton(selectionLength) {
    try {
        const locale = configs.languageToTranslate;
        const wikiUrl = 'https://' +
            (locale ? locale + '.' : '') +
            `wikipedia.org/w/index.php?search=${encodeURIComponent(selectedText)}`;
        const dictButton = typeof addHoverLinkTooltipButton === 'function'
            ? addHoverLinkTooltipButton(dictionaryLabel, dictionaryButtonIcon, wikiUrl)
            : addLinkTooltipButton(dictionaryLabel, dictionaryButtonIcon, wikiUrl);

        if (selectionLength < 500) {
            dictButton.removeAttribute('title');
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

    function onShow() {
        if (!fetched) {
            fetched = true;
            fetchDefinitionFast(word, definitionPanel, dictButton, mySessionId);
        }
    }
}

function fetchDefinitionFast(text, definitionPanel, dictButton, mySessionId) {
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
                isSingleWord,
            },
        },
        (res) => {
            if (mySessionId !== tooltipSessionId || !definitionPanel || !definitionPanel.isConnected) return;

            if (chrome.runtime.lastError || !res || !res.ok || !res.dictionary) {
                definitionPanel.innerText = nothingFoundLabel;
                if (definitionPanel._reposition) definitionPanel._reposition();
                return;
            }

            const dict = res.dictionary;
            if (dict.sourceUrl) {
                if (dictButton.setHref) dictButton.setHref(dict.sourceUrl);
                else dictButton.href = dict.sourceUrl;
            }

            definitionPanel.innerText = '';
            definitionPanel.classList.add('selecton-hover-panel-content');
            definitionPanel.style.padding = '0';

            const header = document.createElement('div');
            header.className = 'selecton-hover-panel-header';

            const title = document.createElement('span');
            title.textContent = dict.source || 'Dictionary';
            header.appendChild(title);

            if (res.cached) {
                const badge = document.createElement('span');
                badge.className = 'selecton-panel-badge';
                badge.textContent = '⚡';
                badge.title = 'From cache';
                header.appendChild(badge);
            }

            const container = document.createElement('div');
            container.className = 'selecton-hover-panel-container';

            if (typeof renderDictionarySection === 'function') {
                renderDictionarySection(container, dict, { showIdGloss: true });
                // Remove top border & extra gap when dictionary is the sole content (overrides !important CSS)
                const sec = container.querySelector('.selecton-dict-section');
                if (sec) {
                    sec.classList.add('selecton-dict-standalone');
                }
            } else {
                const fallbackDef = dict.meanings?.[0]?.definitions?.[0] || nothingFoundLabel;
                container.textContent = fallbackDef;
            }

            // Always keep the quiet metadata header cleanly at the top of the card
            definitionPanel.appendChild(header);
            definitionPanel.appendChild(container);

            if (definitionPanel._reposition) {
                requestAnimationFrame(() => definitionPanel._reposition());
            }
        }
    );
}
