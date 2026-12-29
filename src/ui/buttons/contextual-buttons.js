let _selectonRatesCache = null;
let _selectonRatesCacheTime = 0;

function getSelectonRatesMap() {
    const now = Date.now();
    if (_selectonRatesCache && (now - _selectonRatesCacheTime) < 10000 && currencyRatesWereLoaded) {
        return _selectonRatesCache;
    }
    const map = {};
    if (typeof currenciesList === 'object' && currenciesList !== null) {
        for (const [k, v] of Object.entries(currenciesList)) {
            if (v && typeof v.rate === 'number' && isFinite(v.rate) && v.rate > 0) {
                map[k] = v.rate;
            }
        }
    }
    _selectonRatesCache = map;
    _selectonRatesCacheTime = now;
    return map;
}

function renderWasmCurrencyButton(curr) {
    if (!curr || !curr.fromCurrency || !curr.targetCurrency) return;

    const currencyButton = addContextualTooltipButton(function (e) {
        const url = returnSearchUrl(`${curr.originalAmount} ${curr.fromCurrency} to ${curr.targetCurrency}`);
        onTooltipButtonClick(e, url, `${curr.formattedAmount} ${curr.targetCurrency}`);
    });

    if (configs.showUnconvertedValue) {
        const fromLabel = configs.preferCurrencySymbol && curr.fromSymbol ? curr.fromSymbol : curr.fromCurrency;
        currencyButton.textContent = ` ${curr.originalAmount} ${fromLabel} →`;
    }

    if (configs.preferCurrencySymbol && window.Intl && Intl.NumberFormat) {
        try {
            const formatter = new Intl.NumberFormat(
                navigator.language || navigator.userLanguage || 'en-US',
                {
                    style: 'currency',
                    currency: curr.targetCurrency,
                    currencyDisplay: 'symbol',
                }
            );
            const parts = formatter.formatToParts(curr.convertedAmount);
            const html = parts.map((part) => {
                const isNumber = ['integer', 'group', 'decimal', 'fraction'].includes(part.type);
                if (isNumber) return `<span class="color-highlight">${part.value}</span>`;
                if (part.type === 'currency' && part.value === curr.targetCurrency && curr.targetSymbol) {
                    return curr.targetSymbol;
                }
                return part.value;
            }).join('');
            currencyButton.innerHTML += html;
            return;
        } catch (_) {}
    }

    const converted = document.createElement('span');
    converted.textContent = ` ${curr.formattedAmount}`;
    converted.classList.add('color-highlight');
    currencyButton.appendChild(converted);

    const currencyLabel = document.createElement('span');
    currencyLabel.textContent = ` ${configs.preferCurrencySymbol && curr.targetSymbol ? curr.targetSymbol : curr.targetCurrency}`;
    currencyLabel.style.color = 'var(--selection-button-foreground)';
    currencyButton.appendChild(currencyLabel);
}

function renderWasmUnitButton(unit) {
    if (!unit || !unit.targetUnit) return;

    const convertButton = addContextualTooltipButton(function (e) {
        const url = returnSearchUrl(unit.searchQuery || `${unit.originalValue} ${unit.originalUnit} to ${unit.targetUnit}`);
        onTooltipButtonClick(e, url, `${unit.formattedValue} ${unit.targetUnit}`);
    });

    if (configs.showUnconvertedValue) {
        convertButton.textContent = `${unit.originalValue} ${unit.originalUnit} →`;
    }

    const converted = document.createElement('span');
    converted.textContent = ` ${unit.formattedValue}`;
    converted.classList.add('color-highlight');
    convertButton.appendChild(converted);

    const unitLabelEl = document.createElement('span');
    unitLabelEl.textContent = ` ${unit.targetUnit}`;
    unitLabelEl.style.color = 'var(--selection-button-foreground)';
    convertButton.appendChild(unitLabelEl);
}

function renderWasmMathButton(math) {
    if (!math || math.formatted === undefined) return;

    const mathButton = addContextualTooltipButton(function (e) {
        const url = returnSearchUrl(selectedText.replaceAll('+', '%2B'));
        onTooltipButtonClick(e, url, math.formatted);
    });

    if (configs.showUnconvertedValue) {
        mathButton.textContent = `${selectedText} →`;
    }

    const converted = document.createElement('span');
    if (!configs.showUnconvertedValue) converted.textContent = '=';
    converted.textContent += ` ${math.formatted}`;
    converted.classList.add('color-highlight');
    mathButton.appendChild(converted);
}

function renderWasmTimeButton(time) {
    if (!time || !time.converted) return;

    const timeButton = addContextualTooltipButton(function (e) {
        onTooltipButtonClick(e, returnSearchUrl(time.searchQuery || time.converted), time.converted);
    });
    timeButton.classList.add('color-highlight');

    if (addButtonIcons) {
        timeButton.appendChild(createImageIconForButton(clockIcon, time.converted, true));
    } else {
        timeButton.textContent = time.converted;
    }
}

function addContextualButtons(callbackOnFinish, options = {}) {
    if (selection == null) return;

    const mySessionId = tooltipSessionId;
    const textSnapshot = selectedText;
    const loweredSelectedText = textSnapshot.toLowerCase();
    const wordsCount = textSnapshot.split(/\s+/).filter(Boolean).length;
    const selectionContainsSpaces = textSnapshot.includes(' ');
    const selectionLength = textSnapshot.length;
    const selectionHasNumbers = /\d/.test(textSnapshot);
    let isFileName = false;

    const shouldQueryWasm = selectionHasNumbers
        && selectionLength <= 120
        && (!convertWhenOnlyFewWordsSelected || wordsCount <= Math.max(wordsLimitToProccessText, 10))
        && (configs.convertCurrencies || configs.convertMetrics || configs.convertTime || configs.performSimpleMathOperations);

    function finishWithWasmData(wasmData) {
        if (mySessionId !== tooltipSessionId || !tooltip) return;

        if (wasmData) {
            if (configs.convertCurrencies && wasmData.currency) {
                renderWasmCurrencyButton(wasmData.currency);
            }
            if (configs.convertMetrics && wasmData.unit) {
                renderWasmUnitButton(wasmData.unit);
            }
            if (configs.performSimpleMathOperations && wasmData.math && !wasmData.unit && !wasmData.currency) {
                renderWasmMathButton(wasmData.math);
            }
            if (configs.convertTime && wasmData.time) {
                renderWasmTimeButton(wasmData.time);
            }
        }

        if (!convertWhenOnlyFewWordsSelected || wordsCount <= wordsLimitToProccessText) {
            /// Phone number button
            if (configs.addPhoneButton && !selectionContainsSpaces && textSnapshot[0] == '+' && selectionLength == 13) {
                const phoneButton = addContextualTooltipButton(function () {
                    hideTooltip();
                    removeSelectionOnPage();
                    window.open(`tel:${textSnapshot}`, '_self');
                });

                if (configs.buttonsStyle == 'onlylabel') {
                    const phoneSymbolsToShow = 8;
                    phoneButton.textContent = chrome.i18n.getMessage('callLabel') + ' ';

                    const phoneLabel = document.createElement('div');
                    phoneLabel.style.display = 'inline';
                    phoneLabel.textContent = textSnapshot.length > phoneSymbolsToShow ? textSnapshot.substring(0, phoneSymbolsToShow) + '...' : textSnapshot;
                    phoneLabel.classList.add('color-highlight');

                    if (textSnapshot.length > phoneSymbolsToShow)
                        phoneButton.setAttribute('title', textSnapshot);
                    phoneButton.appendChild(phoneLabel);
                } else {
                    phoneButton.appendChild(createImageIconForButton(phoneIcon, textSnapshot, true));
                    phoneButton.classList.add('color-highlight');
                }
            }

            /// Add "open on map" button
            if (configs.showOnMapButtonEnabled && selectionHasNumbers) {
                if (textContainsAddress(loweredSelectedText)) {
                    const mapUrl = returnShowOnMapUrl(textSnapshot);
                    const showOnMapButton = addLinkTooltipButton(showOnMapLabel, mapButtonIcon, mapUrl);
                    showOnMapButton.classList.add('color-highlight');
                }
            }

            /// Add email button
            if (configs.showEmailButton && !selectionContainsSpaces && textSnapshot.includes('@')) {
                const splitedByAt = textSnapshot.split('@');
                if (splitedByAt.length == 2 && splitedByAt[1].includes('.')) {
                    try {
                        const emailText = loweredSelectedText;
                        const emailButton = addContextualTooltipButton(function (e) {
                            const url = returnNewEmailUrl(emailText);
                            onTooltipButtonClick(e, url);
                        });
                        emailButton.appendChild(
                            createImageIconForButton(
                                emailButtonIcon,
                                (emailText.length > linkSymbolsToShow ? emailText.substring(0, linkSymbolsToShow) + '...' : emailText),
                                true
                            )
                        );
                        emailButton.classList.add('color-highlight');
                        emailButton.setAttribute('title', chrome.i18n.getMessage('email') + ' ' + emailText);
                    } catch (error) {
                        if (configs.debugMode) console.log(error);
                    }
                }
            }

            /// Add HEX / RGB color preview button
            if (configs.addColorPreviewButton) {
                if ((!selectionContainsSpaces && selectionLength == 7 && textSnapshot.includes('#')) ||
                    (textSnapshot.includes('rgb') && textSnapshot.includes('('))) {
                    try {
                        let colorText;
                        if (textSnapshot.includes('rgb')) {
                            try {
                                const string = textSnapshot.toUpperCase().split('(')[1].split(')')[0];
                                const colors = string.replaceAll(' ', '').split(',').map((c) => parseInt(c, 10));
                                colorText = rgbToHex(colors[0], colors[1], colors[2]).toUpperCase();
                            } catch (e) {
                                colorText = textSnapshot.toUpperCase();
                            }
                        } else {
                            colorText = textSnapshot.toUpperCase().replaceAll(',', '').replaceAll('.', '').replaceAll("'", '').replaceAll('"', '');
                        }

                        colorText = colorText.toLowerCase();

                        const colorButton = addContextualTooltipButton(function (e) {
                            const url = returnSearchUrl(colorText.replaceAll('#', '%23'), false);
                            onTooltipButtonClick(e, url, colorText);
                        });

                        const colorCircle = document.createElement('div');
                        colorCircle.setAttribute('class', 'selection-popup-color-preview-circle');
                        colorCircle.style.background = colorText;
                        colorCircle.style.marginRight = '4.5px';

                        const rgbColor = hexToRgb(colorText);
                        colorButton.setAttribute('title', `red: ${rgbColor.red}, green: ${rgbColor.green}, blue: ${rgbColor.blue}`);

                        colorButton.appendChild(colorCircle);
                        colorButton.insertAdjacentHTML('beforeend', ' ' + (colorText.length > linkSymbolsToShow ? colorText.substring(0, linkSymbolsToShow) + '...' : colorText));
                        colorButton.classList.add('color-highlight');
                    } catch (error) {
                        if (configs.debugMode) console.log(error);
                    }
                }
            }

            /// Calendar button for dates
            if (configs.addCalendarButton) {
                checkToAddCalendarButton(textSnapshot);
            }

            /// Add 'open link' button
            if (configs.addOpenLinks) {
                if (!selectionContainsSpaces && textSnapshot.includes('.') && !tooltip.children[3]) {
                    let link = textSnapshot;
                    const splittedByDots = link.split('.');
                    if (splittedByDots[0].length > 1) {
                        const splittedByDotsLength = splittedByDots.length;
                        const domain = splittedByDots[splittedByDotsLength - 1].split('/')[0];
                        const domainLength = domain.length;
                        const includesUrlMarker = textSnapshot.includes('://');

                        if (includesUrlMarker || ((splittedByDotsLength == 2 || splittedByDotsLength == 3) && domainLength > 1 && domainLength < 4 && !isStringNumeric(domain))) {
                            for (let i = 0, l = filetypesToIgnoreAsDomains.length; i < l; i++) {
                                if (domain.includes(filetypesToIgnoreAsDomains[i])) {
                                    isFileName = true;
                                    break;
                                }
                            }

                            if (!isFileName || includesUrlMarker) {
                                link = link.replaceAll(',', '').replaceAll(')', '').replaceAll('(', '').replaceAll('\n', ' ');
                                let lastSymbol = link[link.length - 1];
                                if (lastSymbol == '.' || lastSymbol == ',') link = link.substring(0, link.length - 1);
                                lastSymbol = link[link.length - 1];
                                if (lastSymbol == '/') link = link.substring(0, link.length - 1);

                                const firstSymbol = link[0];
                                lastSymbol = link[link.length - 1];
                                if (firstSymbol == "'" || firstSymbol == '"' || firstSymbol == '«' || firstSymbol == '“')
                                    link = link.substring(1, link.length);
                                if (lastSymbol == "'" || lastSymbol == '"' || lastSymbol == '»' || lastSymbol == '”')
                                    link = link.substring(0, link.length - 1);

                                const linkToOpen = !link.includes('://') && !link.includes('about:') ? 'https://' + link : link;
                                const linkButton = addLinkTooltipButton(undefined, undefined, linkToOpen);

                                const linkText = document.createElement('div');
                                linkText.style.display = 'inline';
                                const linkToShow = link.replaceAll('http://', '').replaceAll('https://', '');
                                linkText.textContent = linkToShow.length > linkSymbolsToShow ? linkToShow.substring(0, linkSymbolsToShow) + '...' : linkToShow;
                                linkText.classList.add('color-highlight');

                                linkButton.setAttribute('title', openLinkLabel + ' ' + link);
                                linkButton.appendChild(createImageIconForButton(openLinkButtonIcon, undefined, true));
                                linkButton.appendChild(linkText);

                                const openLinkIcon = linkButton.querySelector('.selecton-button-img-icon');
                                if (openLinkIcon) {
                                    openLinkIcon.style.backgroundImage = 'url(' + openLinkButtonIcon + ')';
                                    const onFaviconLoadListener = () => {
                                        if (openLinkIcon.src == openLinkButtonIcon) return;
                                        openLinkIcon.style.backgroundImage = 'none';
                                        if (openLinkIcon.naturalHeight == 16) {
                                            openLinkIcon.removeEventListener('load', onFaviconLoadListener);
                                            openLinkIcon.src = openLinkButtonIcon;
                                        } else {
                                            openLinkIcon.classList.add('no-filter-icon');
                                        }
                                    };
                                    openLinkIcon.addEventListener('load', onFaviconLoadListener);
                                    openLinkIcon.onerror = () => {
                                        openLinkIcon.removeEventListener('load', onFaviconLoadListener);
                                        openLinkIcon.src = openLinkButtonIcon;
                                        openLinkIcon.classList.remove('no-filter-icon');
                                        openLinkIcon.style.backgroundImage = 'none';
                                    };
                                    openLinkIcon.src = 'https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=24&url=https://' + linkToShow.split('/')[0];
                                }
                            }
                        }
                    }
                } else if (!selectionContainsSpaces && textSnapshot[0] == 'r' && textSnapshot[1] == '/') {
                    const redditButton = addLinkTooltipButton(
                        chrome.i18n.getMessage('openLinkLabel'),
                        'https://www.redditstatic.com/desktop2x/img/favicon/apple-icon-57x57.png',
                        'https://www.reddit.com/' + textSnapshot,
                        false,
                        1.0
                    );
                    const highlightedText = document.createElement('span');
                    highlightedText.style.display = 'inline';
                    highlightedText.textContent = ' reddit';
                    highlightedText.classList.add('color-highlight');
                    redditButton.appendChild(highlightedText);

                    const redditFavicon = redditButton.querySelector('.selecton-button-img-icon');
                    if (redditFavicon) redditFavicon.classList.add('no-filter-icon');
                }
            }
        }

        const containsSpecialSymbols = /[`#$^*_\\[\]{}=|<>~]/.test(textSnapshot) || isFileName || (selectionLength == 1 && /[,.()]/.test(textSnapshot));
        const contextButtonWasAdded = tooltip.children[3] && configs.customSearchOptionsDisplay !== 'panelCustomSearchStyle';

        const wantTranslate = options.autoOpenTranslate || (configs.showTranslateButton && !containsSpecialSymbols && !contextButtonWasAdded);
        if (wantTranslate) {
            addTranslateButton(addStaticButtons, selectionLength, wordsCount, options);
        } else {
            addStaticButtons();
        }

        function addStaticButtons() {
            if (mySessionId !== tooltipSessionId || !tooltip) return;

            // Priority order: Search → Copy → Translate (unified with Dict when enabled) → Dictionary → Highlight → Expand → Copy Link → Quote
            const maxDictWords = configs.techDictionaryEnabled !== false
                ? Math.max(Number(configs.dictionaryButtonWordsAmount) || 1, 4)
                : (Number(configs.dictionaryButtonWordsAmount) || 1);
            const showSeparateDictionary =
                configs.showDictionaryButton &&
                !containsSpecialSymbols &&
                !contextButtonWasAdded &&
                wordsCount <= maxDictWords &&
                (!wantTranslate || configs.combineTranslateAndDictionary === false);

            if (showSeparateDictionary) {
                addDictionaryButton(selectionLength);
            }

            if (configs.addMarkerButton) {
                addMarkerButton();
            }

            if (configs.addExtendSelectionButton) {
                const extendSelectionBtn = addBasicTooltipButton(chrome.i18n.getMessage('extendSelection'), extendSelectionIcon, function () {
                    extendSelectionToParentEl();
                    setTimeout(function () {
                        selection = window.getSelection();
                        selectedText = selection.toString().trim();
                        if (selection && selectedText.length > 0) {
                            createTooltip(lastMouseUpEvent, true);
                        }
                    }, 300);
                });
                extendSelectionBtn.title = chrome.i18n.getMessage('extendSelectionTooltip');
                extendSelectionBtn.id = 'selecton-extend-selection-button';
            }

            if (configs.addButtonToCopyLinkToText) {
                const copyTextLinkBtn = addBasicTooltipButton(chrome.i18n.getMessage('linkToTextLabel'), linkIcon, function () {
                    const urlWithText = window.location.href + '#:~:text=' + encodeURIComponent(textSnapshot);
                    copyManuallyToClipboard(urlWithText);
                });
                copyTextLinkBtn.title = chrome.i18n.getMessage('linkToTextDescription');
            }

            if (configs.addQuoteButton) {
                // O(1) live tag lookup — avoids expensive querySelectorAll(':not(...)') on huge DOMs
                const textareas = document.getElementsByTagName('textarea');
                let textArea, areaRect;
                for (let i = 0; i < textareas.length; i++) {
                    const t = textareas[i];
                    if (!t || t.readOnly || t.getAttribute('aria-readonly') === 'true' || !t.getBoundingClientRect) continue;
                    areaRect = t.getBoundingClientRect();
                    if (areaRect.height == 0 || areaRect.width == 0) continue;
                    textArea = t;
                    break;
                }
                if (textArea) {
                    addBasicTooltipButton(chrome.i18n.getMessage('quote'), quoteIcon, function () {
                        textArea.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
                        textArea.focus();
                        const val = textArea.value;
                        textArea.value = '';
                        textArea.value = val;
                        document.execCommand(
                            'insertText',
                            false,
                            areaRect.height < 50 || textArea.rows == 1
                                ? ' ' + textSnapshot
                                : (val.length == 0 ? '' : '\n\n') + '> ' + textSnapshot + '\n\n'
                        );
                        setTimeout(() => textArea.focus(), 50);
                    });
                }
            }

            if (configs.collapseButtons) {
                collapseButtons();
            }

            setCopyButtonTitle(copyButton, selectionLength, wordsCount);
            callbackOnFinish();
        }
    }

    if (!shouldQueryWasm) {
        finishWithWasmData(null);
        return;
    }

    let settled = false;
    const guardTimer = setTimeout(() => {
        if (!settled) {
            settled = true;
            finishWithWasmData(null);
        }
    }, 300);

    try {
        chrome.runtime.sendMessage(
            {
                type: 'wasm_analyze',
                payload: {
                    text: textSnapshot,
                    preferredMetricsSystem: configs.preferredMetricsSystem || 'metric',
                    bidirectionalUnits: configs.bidirectionalUnitConversion !== false,
                    convertCurrencies: !!configs.convertCurrencies,
                    convertMetrics: !!configs.convertMetrics,
                    convertTime: !!configs.convertTime,
                    performMath: !!configs.performSimpleMathOperations,
                    primaryCurrency: configs.convertToCurrency || 'USD',
                    secondaryCurrency: configs.convertToCurrencySecondary || '',
                    rates: getSelectonRatesMap(),
                    localTzOffsetMinutes: -new Date().getTimezoneOffset(),
                },
            },
            (res) => {
                if (settled) return;
                settled = true;
                clearTimeout(guardTimer);
                if (chrome.runtime.lastError || !res || !res.ok) {
                    finishWithWasmData(null);
                    return;
                }
                finishWithWasmData(res.data);
            }
        );
    } catch (e) {
        if (!settled) {
            settled = true;
            clearTimeout(guardTimer);
            finishWithWasmData(null);
        }
    }
}
