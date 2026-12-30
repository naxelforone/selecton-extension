/// TODO: 
/// 1. On Firefox, using options page as a popup causes a bug - color picker closes the popup on init, and therefore selected color isn't saved
/// Those are used on settings page

let userConfigs, importedConfigs, isSafari = false;
const settingsHeaders = [];
const expandedSettingsSections = [];
let exportFileName = 'selecton-settings.json';
var keys = Object.keys(configs);
let markersData;

function loadSettings() {

    /// Load expanded sections list
    chrome.storage.local.get(['expandedSettingsSections'], function (val) {
        if (val.expandedSettingsSections !== null && val.expandedSettingsSections !== undefined)
            val.expandedSettingsSections.forEach(function (v) {
                expandedSettingsSections.push(v);
            })
    });

    /// Fix for older browsers
    if (!String.prototype.replaceAll) {
        String.prototype.replaceAll = function (search, replacement) {
            return this.replace(new RegExp(search, 'g'), replacement);
        };
    }

    isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
    if (isSafari) {
        document.querySelector("#donateButton").style.display = 'none';
        document.querySelector("#showUpdateNotification").parentNode.parentNode.style.display = 'none';
    }

    /// Load configs
    chrome.storage.local.get(keys, setInputs);

    /// Set options page
    setVersionLabel();
    setImportExportButtons();

    setTimeout(function () {
        chrome.storage.local.get(['websiteMarkers'], function (value) {
            setMarkerSection(value);
        });
    }, 15)
}

function setInputs(result) {
    userConfigs = result;

    keys.forEach(function (key) {
        // let input = document.querySelector('#' + key.toString());
        let input = document.getElementById(key.toString());

        /// Set input value
        if (input !== null && input !== undefined) {
            if (input.type == 'checkbox') {
                if ((result[key] !== null && result[key] == true) || (result[key] == null && configs[key] == true))
                    input.setAttribute('checked', 0);
                else input.removeAttribute('checked', 0);
            } else if (input.tagName == 'SELECT') {
                let options = input.querySelectorAll('option');
                if (options !== null)
                    options.forEach(function (option) {
                        let selectedValue = result[key] ?? configs[key];
                        if (option.value == selectedValue) option.setAttribute('selected', true);

                        try {
                            if (chrome.i18n.getMessage(option.innerHTML) != '')
                                option.innerHTML = chrome.i18n.getMessage(option.innerHTML);
                            else if (chrome.i18n.getMessage(option['value']) != '')
                                option.innerHTML = chrome.i18n.getMessage(option['value']);
                        } catch (e) { }

                    });
            } else {
                input.setAttribute('value', result[key] ?? configs[key]);
            }

            /// Set translated label for input
            if (!input.parentNode.innerHTML.includes(chrome.i18n.getMessage(key))) {
                if (input.tagName == 'SELECT' || input.id == 'excludedDomains' || input.id == 'wordSnappingBlacklist')
                    input.parentNode.innerHTML = chrome.i18n.getMessage(key) + ':   ' + input.parentNode.innerHTML;
                else
                    input.parentNode.innerHTML += chrome.i18n.getMessage(key);
            }

            input = document.querySelector('#' + key.toString());

            /// Set event listener
            input.addEventListener("input", function (e) {
                let id = input.getAttribute('id');
                let inputValue = input.getAttribute('type') == 'checkbox' ? input.checked : input.value;
                userConfigs[id] = inputValue;

                saveAllSettings();
                updateDisabledOptions();
            });

        }
    });

    /// Set event listeners
    // var inputs = document.querySelectorAll(ids.join(','));
    // inputs.forEach(function (input) {
    //     input.addEventListener("input", function (e) {
    //         let id = input.getAttribute('id');
    //         let inputValue = input.getAttribute('type') == 'checkbox' ? input.checked : input.value;
    //         userConfigs[id] = inputValue;

    //         saveAllSettings();
    //         updateDisabledOptions();
    //     });
    // });

    /// Set custom style for 'Excluded domains' textfields
    var excludedDomainsTextfields = document.querySelectorAll("#excludedDomains, #wordSnappingBlacklist");
    excludedDomainsTextfields.forEach(function (excludedDomainsTextfield) {
        excludedDomainsTextfield.setAttribute('placeholder', 'example.com, another.example.com');
        excludedDomainsTextfield.style.maxWidth = '200px';
    });

    setTranslatedLabels();

    updateDisabledOptions();

    setCurrenciesDropdown();

    setTimeout(function () {
        loadCustomSearchButtons();

        setTimeout(function (e) {
            setCollapsibleHeaders();
        }, 100);

    }, 1);

}

function setImportExportButtons() {
    /// Export settings
    const exportNameInput = document.getElementById('exportName');

    if (isSafari) {
        exportNameInput.style.visibility = 'hidden';
        exportNameInput.style.width = '1px';

        let exportNote = document.createElement('span');
        exportNote.innerText = chrome.i18n.getMessage('fallbackExportLabel');
        exportNameInput.parentNode.prepend(exportNote);
    } else {
        exportNameInput.onchange = function () {
            exportFileName = exportNameInput.value;
        }
    }

    document.getElementById('exportSettings').onclick = function () {
        if (markersData) userConfigs['websiteMarkers'] = markersData;
        // chrome.runtime.sendMessage({ type: 'selecton-export-configs', configs: !userConfigs ? {} : userConfigs, name: exportFileName });
        const filename = exportFileName ?? 'selecton-settings.json';
        const jsonStr = JSON.stringify(!userConfigs ? {} : userConfigs);

        if (/^((?!chrome|android).)*safari/i.test(navigator.userAgent)) {
            /// Safari-specific method, until 'download' attribute is properly supported
            window.open('data:text/plain;charset=utf-8,' + encodeURIComponent(jsonStr));
        } else {
            let element = document.createElement('a');
            element.setAttribute('href', 'data:text/plain;charset=utf-8,' + encodeURIComponent(jsonStr));
            element.setAttribute('download', filename);
            element.style.display = 'none';
            element.style.position = 'absolute';
            document.body.appendChild(element);
            element.click();
            element.remove();
        }
    }

    /// Import settings
    const fileSelector = document.getElementById('importSettings');
    const importSettingsConfirmButton = document.getElementById('importSettingsButton');
    disableImportButton();

    importedConfigs = null;

    fileSelector.addEventListener('change', (event) => {
        const reader = new FileReader();
        reader.addEventListener('load', (event) => {
            const result = event.target.result;
            importedConfigs = JSON.parse(result);

            if (importedConfigs != null && importedConfigs !== undefined) {
                enableImportButton();
            }
        });
        reader.readAsText(event.target.files[0]);
    });

    importSettingsConfirmButton.addEventListener('click', function () {

        /// Confirm prompt is disabled here, as on Chrome-based browsers, when options page is open fullscreen,
        /// it doesn't work due to the Chromium bug:
        /// https://bugs.chromium.org/p/chromium/issues/detail?id=476350
        /// and I was too lazy to come up with other way to display warning prompt

        // if (window.confirm(chrome.i18n.getMessage("importAlert"))) {

        /// restore configs
        userConfigs = importedConfigs;
        setInputs(importedConfigs);
        saveAllSettings();

        /// disable import button
        const fileSelector = document.getElementById('importSettings');
        fileSelector.value = null;
        disableImportButton();

        /// restore markers
        let restoredMarkers = importedConfigs['websiteMarkers'];
        if (restoredMarkers) {
            chrome.storage.local.set({ 'websiteMarkers': restoredMarkers });
            setMarkerSection({ 'websiteMarkers': restoredMarkers });
        }

        // }
    });

    function enableImportButton() {
        importSettingsConfirmButton.disabled = false;
        importSettingsConfirmButton.title = '';
    }

    function disableImportButton() {
        importSettingsConfirmButton.disabled = true;
        importSettingsConfirmButton.title = chrome.i18n.getMessage('chooseFileFirst');
    }
}

function setTranslatedLabels() {
    /// Set translated headers (null-safe for reorganized sections)
    const setHtml = (sel, key, fallback) => {
        const el = document.querySelector(sel);
        if (el) el.innerHTML = chrome.i18n.getMessage(key) || fallback || el.innerHTML;
    };
    const appendHtml = (sel, key, fallback) => {
        const el = document.querySelector(sel);
        if (el) el.innerHTML += chrome.i18n.getMessage(key) || fallback || '';
    };

    setHtml("#importSettingsLabel", "importSettingsLabel", "Import settings");
    setHtml("#exportSettingsLabel", "exportSettingsLabel", "Export settings");
    setHtml("#exportSettingsNote", "exportSettingsNote");
    setHtml("#dictionaryButtonRemark", "dictionaryButtonRemark");
    setHtml("#quoteButtonRemark", "quoteButtonRemark");

    appendHtml("#dictionaryHeader", "dictionaryHeader", "Dictionary & Providers");
    appendHtml("#translationHeader", "translationHeader", "Translation & Local AI");
    appendHtml("#searchHeader", "searchHeader", "Search & Custom Engines");
    appendHtml("#actionButtonsHeader", "contextualActionsHeader", "Contextual Action Buttons");
    appendHtml("#appearanceHeader", "appearanceHeader", "Appearance");
    appendHtml("#behaviorHeader", "behaviorHeader", "Behavior");
    appendHtml("#highlightHeader", "markersLabel", "Highlights");
    appendHtml("#textFieldsHeader", "textFieldsHeader", "Text fields");
    appendHtml("#convertionHeader", "convertionHeader", "Conversion");
    appendHtml("#selectionHeader", "selectionHeader", "Text Selection");
    appendHtml("#exportImportSettings", "exportImportSettings", "Export/Import settings");
    appendHtml("#techDictionaryHeader", "techDictionaryHeader", "Technical Dictionary (SQLite)");

    const techDictDesc = document.querySelector("#techDictionaryDescription");
    if (techDictDesc) techDictDesc.textContent = (chrome.i18n.getMessage("techDictionaryDescription") || techDictDesc.textContent);
    const dictProvHeader = document.querySelector("#dictionaryProvidersHeader");
    if (dictProvHeader) dictProvHeader.textContent = (chrome.i18n.getMessage("dictionaryProvidersHeader") || dictProvHeader.textContent);
    const addDictProvHeader = document.querySelector("#addDictionaryProviderHeader");
    if (addDictProvHeader) addDictProvHeader.textContent = (chrome.i18n.getMessage("addDictionaryProvider") || addDictProvHeader.textContent);

    setHtml("#customSearchTooltipHint", "customSearchTooltipHint");
    const csHeader = document.querySelector("#customSearchButtonsHeader");
    if (csHeader) csHeader.innerText = chrome.i18n.getMessage("customSearchButtonsHeader") || "Search buttons";
    const addTextFieldsEl = document.querySelector("#addActionButtonsForTextFields");
    if (addTextFieldsEl) addTextFieldsEl.parentNode.parentNode.setAttribute('title', chrome.i18n.getMessage("disableForBetterPerformance"));
    const liveTrEl = document.querySelector("#liveTranslation");
    if (liveTrEl) liveTrEl.parentNode.parentNode.setAttribute('title', chrome.i18n.getMessage("disableForBetterPerformance"));
    const recentMarkersEl = document.getElementById('recentMarkersLabel');
    if (recentMarkersEl) recentMarkersEl.innerText = chrome.i18n.getMessage('recentMarkersLabel') || 'Recent highlights';
    const testPageBtn = document.getElementById('testPageButton');
    if (testPageBtn) testPageBtn.innerText = chrome.i18n.getMessage('testPageButton') || 'Test page';
    // document.getElementById('markerHintHeader').innerText = chrome.i18n.getMessage('markerHint');

    /// Change CTRL key label on macs
    if (isSafari) {
        let k = document.querySelector("#disableWordSnappingOnCtrlKey");
        k.parentNode.innerHTML = k.parentNode.innerHTML.replaceAll('CTRL', '⌘cmd');
    }

    // try {
    //     const span = document.createElement('span');
    //     span.style.opacity = 0.5;
    //     span.id = 'applyConfigsImmediatelyPerformanceTip';
    //     const disableForBetterPerformanceLabel = chrome.i18n.getMessage("disableForBetterPerformance");
    //     span.innerHTML = '<br/>' + disableForBetterPerformanceLabel[0].toLowerCase() + disableForBetterPerformanceLabel.substring(1, disableForBetterPerformanceLabel.length);
    //     document.querySelector("#applyConfigsImmediately").parentNode.appendChild(span);
    // } catch (e) { }

    /// "All changes saved automatically" block
    let hintEl = document.querySelector("#allChangesSavedAutomaticallyHeader");
    hintEl.innerHTML = chrome.i18n.getMessage("allChangesSavedAutomatically");
    hintEl.innerHTML += '.<br />';
    hintEl.innerHTML += chrome.i18n.getMessage("updatePageToSeeChanges");

    /// Translate footer buttons
    document.querySelector("#writeAReviewButton").innerHTML = chrome.i18n.getMessage("writeAReview") + document.querySelector("#writeAReviewButton").innerHTML;
    document.querySelector("#githubButton").innerHTML = chrome.i18n.getMessage("visitGithub") + document.querySelector("#githubButton").innerHTML;
    document.querySelector("#donateButton").innerHTML = chrome.i18n.getMessage("buyMeCoffee") + document.querySelector("#donateButton").innerHTML;

    document.querySelector("#exportSettings").innerHTML = chrome.i18n.getMessage("export");
    document.querySelector("#importSettingsButton").innerHTML = chrome.i18n.getMessage("import");
}

function setVersionLabel() {
    let label = document.getElementById('selecton-version');
    var manifestData = chrome.runtime.getManifest();
    label.innerHTML = 'Selecton ' + manifestData.version + ` (<a target='_blank' href='https://github.com/emvaized/selecton-extension/blob/master/CHANGELOG.md'>${chrome.i18n.getMessage("whatsNew") ?? "What's new"}</a>)`;
}

function updateDisabledOptions() {
    /// Grey out unavailable optoins
    document.getElementById("all-options-container").className = document.getElementById("enabled").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("convertToCurrencyDropdown").parentNode.className = document.getElementById("convertCurrencies").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("convertToCurrencySecondaryDropdown").parentNode.className = document.getElementById("convertCurrencies").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("preferredMetricsSystem").parentNode.className = document.getElementById("convertMetrics").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("languageToTranslate").parentNode.className = document.getElementById("showTranslateButton").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("customStylesSection").className = document.getElementById("useCustomStyle").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("fullOpacityOnHover").parentNode.className = document.getElementById("tooltipOpacity").value < 1.0 ? 'enabled-option' : 'disabled-option';
    document.getElementById("shadowOpacity").parentNode.className = document.getElementById("addTooltipShadow").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("textSelectionBackground").parentNode.className = document.getElementById("changeTextSelectionColor").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("textSelectionColor").parentNode.className = document.getElementById("changeTextSelectionColor").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("textSelectionBackgroundOpacity").parentNode.className = document.getElementById("changeTextSelectionColor").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("shouldOverrideWebsiteSelectionColor").parentNode.className = document.getElementById("changeTextSelectionColor").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("preferredNewEmailMethod").parentNode.className = document.getElementById("showEmailButton").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("preferredMapsService").parentNode.className = document.getElementById("showOnMapButtonEnabled").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("secondaryTooltipIconSize").parentNode.className = document.getElementById("secondaryTooltipEnabled").checked ? 'enabled-option' : 'disabled-option';
    // document.getElementById("showSecondaryTooltipTitleOnHover").parentNode.className = document.getElementById("secondaryTooltipEnabled").checked ? 'enabled-option' : 'disabled-option';
    // document.getElementById("showSecondaryTooltipTitleOnHover").parentNode.parentNode.className = document.getElementById("secondaryTooltipLayout").value == 'verticalLayout' ? 'hidden-option' : 'option visible-option';
    document.getElementById("preferCurrencySymbol").parentNode.className = document.getElementById("convertCurrencies").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("disableWordSnappingOnCtrlKey").parentNode.className = document.getElementById("snapSelectionToWord").checked ? 'enabled-option' : 'disabled-option';
    // document.getElementById("dontSnapTextfieldSelection").parentNode.className = document.getElementById("snapSelectionToWord").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("secondaryTooltipLayout").parentNode.className = document.getElementById("secondaryTooltipEnabled").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("wordSnappingBlacklist").parentNode.className = document.getElementById("snapSelectionToWord").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("disableWordSnapForCode").parentNode.className = document.getElementById("snapSelectionToWord").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("addPasteOnlyEmptyField").parentNode.className = document.getElementById("addPasteButton").checked && document.getElementById("addActionButtonsForTextFields").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("addFontFormatButtons").parentNode.className = document.getElementById("addActionButtonsForTextFields").checked ? 'enabled-option' : 'disabled-option';
    // document.getElementById("liveTranslation").parentNode.className = document.getElementById("showTranslateButton").checked && document.getElementById("preferredTranslateService").value == 'google' ? 'enabled-option' : 'disabled-option';
    document.getElementById("liveTranslation").parentNode.className = document.getElementById("showTranslateButton").checked ? 'enabled-option' : 'disabled-option';
    const localAiToggle = document.getElementById("localAiEnabled");
    if (localAiToggle) {
        const aiCls = localAiToggle.checked ? 'enabled-option' : 'disabled-option';
        ["localAiProvider", "localAiEndpoint", "localAiModel", "localAiFallbackTimeoutMs"].forEach((id) => {
            const el = document.getElementById(id);
            if (el && el.parentNode) el.parentNode.className = aiCls;
        });
    }
    document.getElementById("hideTranslateButtonForUserLanguage").parentNode.className = document.getElementById("showTranslateButton").checked ? 'enabled-option' : 'disabled-option';
    // document.getElementById("delayToRevealTranslateTooltip").parentNode.className = document.getElementById("showTranslateButton").checked && document.getElementById("liveTranslation").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("showTranslateIfLanguageUnknown").parentNode.className = document.getElementById("showTranslateButton").checked && document.getElementById("hideTranslateButtonForUserLanguage").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("addPasteButton").parentNode.className = document.getElementById("addActionButtonsForTextFields").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("updateRatesEveryDays").parentNode.className = document.getElementById("convertCurrencies").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("preferredTranslateService").parentNode.className = document.getElementById("showTranslateButton").checked ? 'enabled-option' : 'disabled-option';
    // document.getElementById("shiftTooltipWhenWebsiteHasOwn").parentNode.className = document.getElementById("tooltipPosition").value == 'overCursor' ? 'disabled-option' : 'enabled-option';
    document.getElementById("customSearchButtonsContainer").className = document.getElementById("secondaryTooltipEnabled").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("dictionaryButtonWordsAmount").parentNode.className = document.getElementById("showDictionaryButton").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("dictionaryButtonResponseCharsAmount").parentNode.className = document.getElementById("showDictionaryButton").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("maxTooltipButtonsToShow").parentNode.className = document.getElementById("collapseButtons").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("correctTooltipPositionByMoreButtonWidth").parentNode.className = document.getElementById("collapseButtons").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("correctTooltipPositionByMoreButtonWidth").parentNode.className = document.getElementById("collapseAsSecondPanel").checked ? 'disabled-option' : 'enabled-option';
    document.getElementById("collapseAsSecondPanel").parentNode.className = document.getElementById("collapseButtons").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("addClearButton").parentNode.className = document.getElementById("addPasteOnlyEmptyField").checked || !document.getElementById("addPasteButton").checked || !document.getElementById("addActionButtonsForTextFields").checked ? 'disabled-option' : 'enabled-option';
    document.getElementById("hideTooltipWhenCursorMovesAway").parentNode.className = document.getElementById("tooltipPosition").value == 'overCursor' ? 'enabled-option' : 'disabled-option';
    document.getElementById("dragHandleStyle").parentNode.className = document.getElementById("addDragHandles").checked ? 'enabled-option' : 'disabled-option';
    document.getElementById("floatingOffscreenTooltip").parentNode.className = document.getElementById("recreateTooltipAfterScroll").checked ? 'enabled-option' : 'disabled-option';

    /// Fully hide options unless condition is met
    document.getElementById("customSearchUrl").parentNode.parentNode.className = document.getElementById("preferredSearchEngine").value == 'custom' ? 'option visible-option' : 'option hidden-option';
    document.getElementById("showButtonLabelOnHover").parentNode.parentNode.className = document.getElementById("buttonsStyle").value == 'onlyicon' ? 'option visible-option' : 'option hidden-option';
    document.getElementById("tooltipInvertedBackground").parentNode.parentNode.className = document.getElementById("invertColorOnDarkWebsite").checked ? 'option visible-option' : 'option hidden-option';
    // document.getElementById("applyConfigsImmediatelyPerformanceTip").className = document.getElementById("applyConfigsImmediately").checked ? 'visible-option' : 'hidden-option';
    document.getElementById("maxIconsInRow").parentNode.parentNode.className = document.getElementById("secondaryTooltipLayout").value == 'verticalLayout' ? 'hidden-option' : 'option visible-option';
    document.getElementById("hoverSearchPanelOptions").className = document.getElementById("customSearchOptionsDisplay").value == 'panelCustomSearchStyle' ? 'hidden-option' : 'visible-option';

    /// Hide language detection option if current browser doesn't support it
    if (!chrome.i18n.detectLanguage) {
        document.getElementById('hideTranslateButtonForUserLanguage').parentNode.parentNode.className = 'hidden-option';
        document.getElementById('showTranslateIfLanguageUnknown').parentNode.parentNode.className = 'hidden-option';
    }
}

function setCollapsibleHeaders() {
    let coll = document.getElementsByClassName("collapsible-header");

    for (let i = 0, l = coll.length; i < l; i++) {
        const c = coll[i];

        /// Make section initially expanded
        if (expandedSettingsSections.includes(c.id)) {
            const it = coll[i];
            it.classList.toggle("active");
            let content = it.nextElementSibling;
            content.style.maxHeight = content.scrollHeight + "px";
        }

        c.onclick = function () {
            this.classList.toggle("active");
            let content = this.nextElementSibling;
            if (content.style.maxHeight) {
                /// Collapse
                content.style.maxHeight = null;
                let indexInArray = expandedSettingsSections.indexOf(this.id);
                if (indexInArray > -1) {
                    expandedSettingsSections.splice(indexInArray, 1);
                }
            } else {
                /// Expand
                content.style.maxHeight = content.scrollHeight + "px";
                if (!expandedSettingsSections.includes(this.id))
                    expandedSettingsSections.push(this.id);
            }
            saveExpandedSections();
        }
    }
}

/// Configure additional elements
function setCurrenciesDropdown() {
    // Fetch both primary and secondary values from storage
    chrome.storage.local.get(['convertToCurrency', 'convertToCurrencySecondary'], function (result) {
        let initialValue = result.convertToCurrency || 'USD';
        let initialSecondaryValue = result.convertToCurrencySecondary || '';

        let select = document.getElementById('convertToCurrencyDropdown');
        let selectSecondary = document.getElementById('convertToCurrencySecondaryDropdown');

        Object.keys(currenciesList).forEach((function (key) {
            const currencySymbol = currenciesList[key]['currencySymbol'] || currenciesList[key]['symbol'];
            let optionText = key + (currencySymbol == undefined ? '' : ` (${currencySymbol})`) + ' — ' + (currenciesList[key]['currencyName'] || currenciesList[key]['name']);

            // Add to primary menu
            let option = document.createElement('option');
            option.innerHTML = optionText;
            option.setAttribute('value', key);
            select.appendChild(option);
            if (option.value == initialValue) option.setAttribute('selected', true);

            // Add to secondary menu
            let optionSecondary = document.createElement('option');
            optionSecondary.innerHTML = optionText;
            optionSecondary.setAttribute('value', key);
            selectSecondary.appendChild(optionSecondary);
            if (optionSecondary.value == initialSecondaryValue) optionSecondary.setAttribute('selected', true);
        }));

        // Adding labels
        select.parentNode.innerHTML = (chrome.i18n.getMessage('convertToCurrency') || 'Currency to convert to') + '<br />' + select.parentNode.innerHTML;

        let secondaryCurrencyLabel = chrome.i18n.getMessage('convertToCurrencySecondary') || 'Currency for reverse conversion (when primary is selected)';
        let p = secondaryCurrencyLabel.split('(');
        if (p.length > 1) 
            secondaryCurrencyLabel = p[0] + '<span style="opacity:0.5">(' + p[1].replaceAll(' ', '&nbsp;') + '</span><br />';

        selectSecondary.parentNode.innerHTML = secondaryCurrencyLabel + selectSecondary.parentNode.innerHTML;

        setTimeout(function () {
            // Save when primary currency changes
            document.getElementById('convertToCurrencyDropdown').addEventListener("input", function (e) {
                let selectInput = document.getElementById('convertToCurrencyDropdown');
                chrome.storage.local.set({ 'convertToCurrency': selectInput.value.split(' — ')[0] });
            });

            // Save when secondary currency changes
            document.getElementById('convertToCurrencySecondaryDropdown').addEventListener("input", function (e) {
                let selectSecondaryInput = document.getElementById('convertToCurrencySecondaryDropdown');
                chrome.storage.local.set({ 'convertToCurrencySecondary': selectSecondaryInput.value.split(' — ')[0] });
            });
        }, 300);
    });
}

var customSearchButtonsList;

function loadCustomSearchButtons() {
    chrome.storage.local.get(['customSearchButtons'], function (value) {
        customSearchButtonsList = value.customSearchButtons ?? configs.customSearchButtons;

        generateCustomSearchButtonsList();
    });
}

function generateCustomSearchButtonsList() {
    var container = document.getElementById('customSearchButtonsContainer');
    container.innerHTML = '';

    for (var i = 0; i < customSearchButtonsList.length; i++) {
        var item = customSearchButtonsList[i];

        let entry = document.createElement('div');
        entry.setAttribute('class', 'option');
        entry.setAttribute('style', 'margin: 8px 0px;');

        if (item['enabled'] == false)
            entry.style.opacity = 0.7;
        else
            entry.style.opacity = 1.0;

        /// Enabled checkbox
        let checkbox = document.createElement('input');
        checkbox.setAttribute('type', 'checkbox');
        checkbox.setAttribute('title', 'On/off');
        checkbox.setAttribute('style', 'pointer: cursor; vertical-align: middle !important;');
        checkbox.value = item['enabled'];
        if (item['enabled'])
            checkbox.setAttribute('checked', 0);
        else checkbox.removeAttribute('checked', 0);
        checkbox.setAttribute('id', 'checkbox' + i.toString());
        checkbox.addEventListener("input", function (e) {
            customSearchButtonsList[parseInt(this.id.replaceAll('checkbox', ''))]['enabled'] = this.checked;
            saveCustomSearchButtons();

            if (this.checked)
                entry.style.opacity = 1.0;
            else
                entry.style.opacity = 0.7;
        });
        entry.appendChild(checkbox);

        /// Create favicon preview
        let imgButton = document.createElement('img');
        let icon = item['icon'];
        imgButton.setAttribute('src', icon !== null && icon !== undefined && icon !== '' ? icon : 'https://www.google.com/s2/favicons?domain=' + item['url'].split('/')[2])
        imgButton.setAttribute('width', '18px');
        imgButton.setAttribute('height', '18px');
        imgButton.setAttribute('loading', 'lazy');
        imgButton.setAttribute('style', 'margin-left: 3px; padding: 1px; vertical-align: middle !important;min-width:18px !important;');
        entry.appendChild(imgButton);

        /// Title field
        let title = document.createElement('input');
        title.setAttribute('type', 'text');
        // title.setAttribute('placeholder', returnDomainFromUrl(item['url']));
        title.setAttribute('placeholder', 'Title');
        title.setAttribute('style', 'margin-left: 3px; min-width: 100px; margin-bottom: 3px; display: inline;');
        title.value = item['title'];
        title.setAttribute('id', 'title' + i.toString());
        title.addEventListener("input", function (e) {
            customSearchButtonsList[parseInt(this.id.replaceAll('title', ''))]['title'] = this.value;
            saveCustomSearchButtons();
        });
        entry.appendChild(title);

        /// 'Use google icon' switch
        let useGoogleIconSwitch = document.createElement('input');
        useGoogleIconSwitch.setAttribute('type', 'checkbox');
        useGoogleIconSwitch.setAttribute('id', 'useCustomIcon' + i.toString());

        let switched = item['icon'] !== null && item['icon'] !== undefined;
        if (switched == false)
            useGoogleIconSwitch.setAttribute('checked', 0);

        let label = document.createElement('label');
        label.appendChild(useGoogleIconSwitch);

        setTimeout(function () {
            label.addEventListener('change', function (e) {
                let currentIcon = customSearchButtonsList[parseInt(this.firstChild.id.replaceAll('useCustomIcon', ''))]['icon'];

                if (currentIcon !== null && currentIcon !== undefined) {
                    customSearchButtonsList[parseInt(this.firstChild.id.replaceAll('useCustomIcon', ''))]['icon'] = null;
                } else {
                    customSearchButtonsList[parseInt(this.firstChild.id.replaceAll('useCustomIcon', ''))]['icon'] = '';
                }
                saveCustomSearchButtons();
                generateCustomSearchButtonsList();
            });
        }, 1);

        label.innerHTML += chrome.i18n.getMessage("useIconFromGoogle");
        label.setAttribute('style', 'padding-right: 3px; display: inline; float: right; max-width: 60%;');
        entry.appendChild(label);

        /// URL field
        let urlInputDiv = document.createElement('div');

        // let urlLabel = document.createElement('label');
        // urlLabel.setAttribute('class', 'custom-search-option-url-label');
        // urlLabel.textContent = 'URL ';
        // urlInputDiv.appendChild(urlLabel);

        var urlInput = document.createElement('input');
        urlInput.setAttribute('type', 'text');
        urlInput.setAttribute('placeholder', 'URL');
        urlInput.setAttribute('title', 'URL');
        urlInput.setAttribute('class', 'custom-search-option-url-input');
        urlInput.value = item['url'];
        urlInput.setAttribute('id', 'url' + i.toString());
        urlInput.addEventListener("input", function (e) {
            customSearchButtonsList[parseInt(this.id.replaceAll('url', ''))]['url'] = this.value;
            saveCustomSearchButtons();
        });
        urlInputDiv.appendChild(urlInput);

        entry.appendChild(urlInputDiv);

        /// Custom icon URL field
        if (item['icon'] !== null && item['icon'] !== undefined) {
            var iconInputDiv = document.createElement('div');

            // let iconLabel = document.createElement('span');
            // iconLabel.setAttribute('style', 'display: inline;opacity: 0.5;');
            // iconLabel.textContent = 'Icon ';
            // iconInputDiv.appendChild(iconLabel);

            /// Custom icon URL field
            var iconInput = document.createElement('input');
            iconInput.setAttribute('type', 'text');
            iconInput.setAttribute('placeholder', chrome.i18n.getMessage("customIconUrl"));
            iconInput.setAttribute('class', 'custom-search-option-icon-input');
            iconInput.setAttribute('title', chrome.i18n.getMessage("customIconUrl"));
            iconInput.setAttribute('id', 'icon' + i.toString());
            iconInput.value = item['icon'];
            iconInput.addEventListener("input", function (e) {
                customSearchButtonsList[parseInt(this.id.replaceAll('icon', ''))]['icon'] = this.value;
                saveCustomSearchButtons();

                generateCustomSearchButtonsList();
            });
            iconInputDiv.appendChild(iconInput);

            /// Remove custom icon button
            // var removeCustomIconButton = document.createElement('button');
            // removeCustomIconButton.textContent = '✕';
            // removeCustomIconButton.setAttribute('title', chrome.i18n.getMessage("removeCustomIcon"));
            // removeCustomIconButton.setAttribute('style', ' max-width: 1px !important;  margin: 0px 6px;padding: 1px; align-items: center');
            // removeCustomIconButton.setAttribute('id', 'useCustomIcon' + i.toString());
            // removeCustomIconButton.onmouseup = function () {
            //     customSearchButtonsList[parseInt(this.id.replaceAll('useCustomIcon', ''))]['icon'] = null;
            //     saveCustomSearchButtons();
            //     generateCustomSearchButtonsList();
            // };
            // iconInputDiv.appendChild(removeCustomIconButton);

            entry.appendChild(iconInputDiv);
        }

        /// Move up/down buttons
        var moveButtonsContainer = document.createElement('div');
        moveButtonsContainer.setAttribute('style', ' display: inline;');

        var moveUpButton = document.createElement('button');
        moveUpButton.textContent = 'ᐱ';
        moveUpButton.setAttribute('id', 'moveup' + i.toString());
        moveUpButton.className = 'custom-search-option-move-button';
        moveUpButton.setAttribute('title', chrome.i18n.getMessage("moveUpLabel"));
        moveUpButton.onmouseup = function () {
            var currentIndex = parseInt(this.id.replaceAll('moveup', ''), 10);
            if (currentIndex > 0) {
                var movedItem = customSearchButtonsList[currentIndex];
                customSearchButtonsList.splice(currentIndex, 1);
                customSearchButtonsList.splice(currentIndex - 1, 0, movedItem);
                saveCustomSearchButtons();
                generateCustomSearchButtonsList();
            }
        };

        var moveDownButton = document.createElement('button');
        moveDownButton.textContent = 'ᐯ';
        moveDownButton.setAttribute('id', 'movedown' + i.toString());
        moveDownButton.className = 'custom-search-option-move-button';
        moveDownButton.setAttribute('title', chrome.i18n.getMessage("moveDownLabel"));
        moveDownButton.onmouseup = function () {
            var currentIndex = parseInt(this.id.replaceAll('movedown', ''), 10);
            if (currentIndex < customSearchButtonsList.length) {
                var movedItem = customSearchButtonsList[currentIndex];
                customSearchButtonsList.splice(currentIndex, 1);
                customSearchButtonsList.splice(currentIndex + 1, 0, movedItem);
                saveCustomSearchButtons();
                generateCustomSearchButtonsList();
            }
        };
        moveButtonsContainer.appendChild(moveUpButton);
        moveButtonsContainer.appendChild(moveDownButton);
        entry.appendChild(moveButtonsContainer);

        /// Delete button
        var deleteButton = document.createElement('button');
        deleteButton.textContent = chrome.i18n.getMessage("deleteLabel");
        deleteButton.setAttribute('style', ' float: right;display: inline-block; max-width: 100px;');
        deleteButton.setAttribute('id', 'delete' + i.toString());
        deleteButton.onmouseup = function () {
            var index = parseInt(this.id.replaceAll('delete', ''));
            if (customSearchButtonsList[index] !== null && customSearchButtonsList[index] !== undefined) {
                customSearchButtonsList.splice(parseInt(this.id.replaceAll('delete', ''), 10), 1);
                saveCustomSearchButtons();
                generateCustomSearchButtonsList();
            }

        };
        entry.appendChild(deleteButton);

        container.appendChild(entry);
    }

    var addButton = document.createElement('button');
    addButton.textContent = chrome.i18n.getMessage("addNewSearchOption") + ' ＋';
    addButton.setAttribute('style', 'max-width: 99%;')
    addButton.onmouseup = function () {
        customSearchButtonsList.push({
            'url': '',
            'title': '',
            'enabled': true,
            // 'icon': ''
        });
        saveCustomSearchButtons();
        generateCustomSearchButtonsList();

        /// Increase max height of collapsible section
        let customSearchConfigs = document.getElementById('searchHeader') || document.getElementById('customSearchTooltip');
        if (customSearchConfigs && customSearchConfigs.nextElementSibling) {
            let content = customSearchConfigs.nextElementSibling;
            content.style.maxHeight = content.scrollHeight + "px";
        }

    };
    container.appendChild(addButton);
}

function saveCustomSearchButtons() {
    chrome.storage.local.set({ 'customSearchButtons': customSearchButtonsList });
}

function saveExpandedSections() {
    chrome.storage.local.set({ 'expandedSettingsSections': expandedSettingsSections });
}

function saveAllSettings() {
    chrome.storage.local.set(userConfigs);
}

// function resetSettings() {
//     /// Reset custom search engines
//     customSearchButtonsList = [
//         {
//             'url': 'https://www.youtube.com/results?search_query=%s',
//             'title': 'YouTube',
//             'enabled': true
//         },
//         {
//             'url': 'https://open.spotify.com/search/%s',
//             'title': 'Spotify',
//             'enabled': true
//         },
//         {
//             'url': 'https://aliexpress.com/wholesale?SearchText=%s',
//             'title': 'Aliexpress',
//             'icon': 'https://symbols.getvecta.com/stencil_73/76_aliexpress-icon.a7d3b2e325.png',
//             'enabled': true
//         },
//         {
//             'url': 'https://www.amazon.com/s?k=%s',
//             'title': 'Amazon',
//             'enabled': true
//         },
//         {
//             'url': 'https://wikipedia.org/wiki/SpecialSearch?search=%s',
//             'title': 'Wikipedia',
//             'enabled': false
//         },
//         {
//             'url': 'https://www.imdb.com/find?s=alt&q=%s',
//             'title': 'IMDB',
//             'enabled': false
//         },
//     ];
//     saveCustomSearchButtons();
//     setTimeout(function () {
//         generateCustomSearchButtonsList();
//     }, 50);

//     /// Reset regular options
//     var dataToSave = {};
//     defaultConfigs.forEach(function (value, key) {
//         dataToSave[key] = value;
//     });

//     chrome.storage.local.set(dataToSave);

//     defaultConfigs.forEach(function (value, key) {
//         var input = document.getElementById(key);

//         /// Set input value
//         if (input !== null && input !== undefined) {
//             if (input.type == 'checkbox') {
//                 if ((value !== null && value == true) || (value == null && value == true))
//                     input.setAttribute('checked', 0);
//                 else input.removeAttribute('checked', 0);
//             } else if (input.tagName == 'SELECT') {
//                 var options = input.querySelectorAll('option');
//                 if (options !== null)
//                     options.forEach(function (option) {
//                         var selectedValue = value;
//                         if (chrome.i18n.getMessage(option.innerHTML) !== (null || undefined || ''))
//                             option.innerHTML = chrome.i18n.getMessage(option.innerHTML);
//                         if (option.value == selectedValue) option.setAttribute('selected', true);
//                         else option.setAttribute('selected', false);
//                     });
//             }
//             else {
//                 input.setAttribute('value', value);
//             }
//         }
//     });
// }

const expandedMarkerSections = [];

function setMarkerSection(value) {
    if (!value) return;
    let container = document.getElementById('website-markers-list');

    markersData = value['websiteMarkers'];
    if (!markersData) return;
    let markerKeys = Object.keys(markersData);

    if (!markersData || markerKeys.length == 0) {
        container.innerText = '—';
        return;
    }

    container.innerText = null;

    /// sort pages by timeUpdated
    markerKeys.sort(function (a, b) {
        return a.timeUpdated > b.timeUpdated ? 1 : -1;
    });

    markerKeys.forEach(function (url) {
        /// create website tile
        let tile = document.createElement('div');
        tile.className = 'option marker-website-tile';

        let favicon = document.createElement('img');
        favicon.className = 'marker-website-favicon';
        favicon.height = '15px';
        favicon.width = '15px';
        favicon.src = 'https://www.google.com/s2/favicons?domain=' + url.split('/')[2];
        tile.appendChild(favicon);

        let link = document.createElement('span');
        let title = markersData[url]['title'];
        link.innerText = title ?? url;
        if (title)
            link.title = url;
        // if (url == window.location.href) link.style.color = 'blue';
        tile.appendChild(link);

        container.appendChild(tile);

        /// expand if previously expanded
        if (expandedMarkerSections.includes(url)) {
            setTimeout(function () {
                let content = tile.nextElementSibling;
                content.style.maxHeight = content.scrollHeight + "px";
            }, 50)
        }

        /// create markers
        let markersContainer = document.createElement('div');
        markersContainer.className = 'collapsible-content';
        markersContainer.style.marginLeft = '20px';
        markersContainer.style.marginBottom = '10px';

        let websiteMarkers = markersData[url]['markers'];

        /// add counter
        let counter = document.createElement('div');
        counter.className = 'markers-counter-circle';
        counter.textContent = websiteMarkers.length;
        tile.appendChild(counter);

        /// sort markers by dateAdded
        websiteMarkers.sort(function (a, b) {
            return a.dateAdded > b.dateAdded ? -1 : 1;
        });

        /// append tiles for each marker
        for (let i = 0, websiteMarkersLength = websiteMarkers.length; i < websiteMarkersLength; i++) {
            const marker = websiteMarkers[i], tile = document.createElement('div');
            tile.className = 'option marker-tile';

            /// color preview
            const colorCircle = document.createElement('div');
            colorCircle.setAttribute('class', 'marker-color-preview');
            colorCircle.style.background = marker.background;
            tile.appendChild(colorCircle);

            /// set text
            tile.innerHTML += marker.text;

            /// show time added on hover
            if (marker.timeAdded)
                tile.title = new Date(marker.timeAdded).toLocaleString();

            /// append delete button
            let deleteButton = document.createElement('div');
            deleteButton.className = 'marker-highlight-delete';
            deleteButton.innerText = '✕';
            deleteButton.title = chrome.i18n.getMessage('deleteLabel');
            tile.appendChild(deleteButton);

            deleteButton.onclick = async function (e) {
                e.stopPropagation();

                // remove data
                const indexOfMarker = websiteMarkers.indexOf(marker);
                if (indexOfMarker > -1) websiteMarkers.splice(indexOfMarker, 1);
                markersData[url]['markers'] = websiteMarkers;
                if (websiteMarkers.length <= 0)
                    delete markersData[url];

                /// save updated markers
                try {
                    chrome.storage.local.set({ 'websiteMarkers': markersData });
                } catch (e) {
                    alert(e);
                }

                /// Recreate the view
                setTimeout(function () {
                    container.innerHTML = '';
                    setMarkerSection({ 'websiteMarkers': markersData });
                }, 5);
            }

            markersContainer.appendChild(tile);

            if (i !== websiteMarkersLength - 1)
                markersContainer.appendChild(document.createElement('hr'));

            /// add click listener
            tile.onclick = function () {
                /// open page, and scroll to selected marker

                // let w = window.open(url, '_blank');
                // setTimeout(function () {
                //     w.postMessage("selecton-scroll-to-marker-message:" + marker.hintDy.toString(), url);
                // }, 1500);

                chrome.tabs.create({ url: url, active: true }, async tab => {
                    let timeoutToDispatch, isTabLoaded = false, timeout = 5000;

                    chrome.tabs.onUpdated.addListener(onTabLoad);

                    timeoutToDispatch = setTimeout(function () {
                        if (isTabLoaded) return;
                        chrome.tabs.onUpdated.removeListener(onTabLoad);
                    }, timeout);

                    function onTabLoad(tabId, info) {
                        if (info.status === 'complete' && tabId === tab.id) {
                            chrome.tabs.onUpdated.removeListener(onTabLoad);
                            isTabLoaded = true;
                            clearTimeout(timeoutToDispatch);

                            chrome.tabs.sendMessage(
                                tabId,
                                { command: "selecton-scroll-to-marker-message:" + marker.hintDy.toString() }
                            ).then(response => { }).catch(error => { });
                        }
                    }
                });
            }
        }
        // );

        container.appendChild(markersContainer);

        /// set expand/collapse on hover
        tile.onclick = function () {
            // this.classList.toggle("active");
            let content = markersContainer;
            if (content.style.maxHeight) {
                /// Collapse
                content.style.maxHeight = null;

                let indexInArray = expandedMarkerSections.indexOf(url);
                if (indexInArray > -1) {
                    expandedMarkerSections.splice(indexInArray, 1);
                }
            } else {
                if (!expandedMarkerSections.includes(url))
                    expandedMarkerSections.push(url);

                /// Expand
                content.style.maxHeight = content.scrollHeight + "px";
                setTimeout(function () {
                    tile.parentNode.parentNode.style.maxHeight = tile.parentNode.parentNode.scrollHeight + "px";
                }, 201)
            }
        }
    })
}



document.addEventListener("DOMContentLoaded", loadSettings);

document.querySelector("#donateButton").addEventListener("click", function() {
    window.open('https://github.com/emvaized/emvaized.github.io/wiki/Donate-Page', '_blank');
});

document.querySelector("#githubButton").addEventListener("click", function() {
    window.open('https://github.com/emvaized/selecton-extension', '_blank');
});
document.querySelector("#writeAReviewButton").addEventListener("click", function() {
    if (/^((?!chrome|android).)*safari/i.test(navigator.userAgent)) {
        window.open('mailto:maximtsyba@gmail.com'); return;
    }

    let isFirefox = navigator.userAgent.indexOf("Firefox") > -1;
    window.open(isFirefox ? 'https://addons.mozilla.org/firefox/addon/selection-actions/' : 'https://chrome.google.com/webstore/detail/selecton/pemdbnndbdpbelmfcddaihdihdfmnadi/reviews', '_blank');
});

document.querySelector('#testPageButton').addEventListener('click', function (e) {
    window.open(chrome.runtime.getURL('options/test-page.html'));
});

function refreshCacheStatsUI() {
    const statsEl = document.getElementById('translationCacheStats');
    if (!statsEl) return;
    try {
        chrome.runtime.sendMessage({ type: 'cache_stats' }, (res) => {
            if (chrome.runtime.lastError || !res) {
                statsEl.textContent = 'Cache: —';
                return;
            }
            statsEl.textContent = `Cache: ${res.entries || 0} entries`;
        });
    } catch (_) {}
}

document.addEventListener('DOMContentLoaded', () => {
    refreshCacheStatsUI();
    initDictionaryProvidersManager();
    initTranslationProvidersManager();
    initTechDictionaryManager();

    const clearBtn = document.getElementById('clearTranslationCacheBtn');
    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            chrome.runtime.sendMessage({ type: 'cache_clear' }, () => {
                refreshCacheStatsUI();
            });
        });
    }

    const testAiExplainBtn = document.getElementById('testAiExplainBtn');
    const testAiExplainStatus = document.getElementById('testAiExplainStatus');
    if (testAiExplainBtn && testAiExplainStatus) {
        testAiExplainBtn.addEventListener('click', () => {
            testAiExplainStatus.style.color = 'grey';
            testAiExplainStatus.textContent = 'Testing AI Explain...';
            chrome.runtime.sendMessage(
                {
                    type: 'test_ai_explain',
                    payload: {
                        aiExplainProvider: document.getElementById('aiExplainProvider')?.value || 'auto',
                        aiExplainLanguage: document.getElementById('aiExplainLanguage')?.value || 'id',
                        aiExplainGroqKey: document.getElementById('aiExplainGroqKey')?.value || '',
                        aiExplainGeminiKey: document.getElementById('aiExplainGeminiKey')?.value || '',
                        aiExplainOpenRouterKey: document.getElementById('aiExplainOpenRouterKey')?.value || '',
                        aiExplainModel: document.getElementById('aiExplainModel')?.value || '',
                        localAiEndpoint: document.getElementById('localAiEndpoint')?.value || 'http://127.0.0.1:11434',
                        localAiModel: document.getElementById('localAiModel')?.value || 'qwen2.5:1.5b',
                    },
                },
                (res) => {
                    if (chrome.runtime.lastError || !res) {
                        testAiExplainStatus.style.color = '#d9534f';
                        testAiExplainStatus.textContent = 'AI Explain test failed.';
                        return;
                    }
                    testAiExplainStatus.style.color = res.ok ? '#2e8b57' : '#d9534f';
                    testAiExplainStatus.textContent = res.message || (res.ok ? 'OK' : 'Failed');
                }
            );
        });
    }

    const testAiBtn = document.getElementById('testLocalAiBtn');
    const testAiStatus = document.getElementById('testLocalAiStatus');
    if (testAiBtn && testAiStatus) {
        testAiBtn.addEventListener('click', () => {
            testAiStatus.style.color = 'grey';
            testAiStatus.textContent = 'Testing...';
            chrome.runtime.sendMessage(
                {
                    type: 'test_local_ai',
                    payload: {
                        localAiProvider: document.getElementById('localAiProvider')?.value || 'auto',
                        localAiEndpoint: document.getElementById('localAiEndpoint')?.value || 'http://127.0.0.1:11434',
                        localAiModel: document.getElementById('localAiModel')?.value || 'qwen2.5:1.5b',
                    },
                },
                (res) => {
                    if (chrome.runtime.lastError || !res) {
                        testAiStatus.style.color = '#d9534f';
                        testAiStatus.textContent = 'Connection test failed.';
                        return;
                    }
                    testAiStatus.style.color = res.ok ? '#2e8b57' : '#d9534f';
                    testAiStatus.textContent = res.message || (res.ok ? 'OK' : 'Failed');
                }
            );
        });
    }
});

// ====================================
// Dictionary Providers & Priority UI
// ====================================

const DEFAULT_DICT_PROVIDERS_UI = [
    { id: 'tech_sqlite', name: 'Technical Dictionary (SQLite)', type: 'builtin', enabled: true },
    { id: 'oxford', name: 'Oxford Languages', type: 'builtin', enabled: true },
    { id: 'kbbi', name: 'KBBI (Wiktionary ID)', type: 'builtin', enabled: true },
    { id: 'free_dict', name: 'Free Dictionary API', type: 'builtin', enabled: true },
    { id: 'wiktionary', name: 'Wiktionary (EN)', type: 'builtin', enabled: true },
    { id: 'wikipedia', name: 'Wikipedia', type: 'builtin', enabled: true },
];

const DICT_PROVIDER_PRESETS = {
    custom_json: {
        name: '',
        url: '',
        appId: '',
        jsonPath: '',
    },
    freedictionaryapi: {
        name: 'FreeDictionaryAPI.com',
        url: 'https://freedictionaryapi.com/api/v1/entries/en/%s',
        appId: '',
        jsonPath: '',
    },
    oxford_official: {
        name: 'Oxford Official API v2',
        url: 'https://od-api-sandbox.oxforddictionaries.com/api/v2/entries/en-gb/%s',
        appId: '',
        jsonPath: '',
    },
    merriam_webster: {
        name: 'Merriam-Webster Collegiate',
        url: 'https://www.dictionaryapi.com/api/v3/references/collegiate/json/%s?key=%k',
        appId: '',
        jsonPath: '',
    },
    api_ninjas: {
        name: 'API Ninjas Dictionary',
        url: 'https://api.api-ninjas.com/v1/dictionary?word=%s',
        appId: '',
        jsonPath: '',
    },
};

function mergeWithDefaultDictProviders(rawList) {
    const builtins = new Set(DEFAULT_DICT_PROVIDERS_UI.map((p) => p.id));
    const list = Array.isArray(rawList) ? rawList : [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
        if (!item || !item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        out.push({ ...item, enabled: item.enabled !== false });
    }
    for (const def of DEFAULT_DICT_PROVIDERS_UI) {
        if (!seen.has(def.id)) out.push({ ...def });
    }
    return out.map((p) => (builtins.has(p.id) ? { ...p, type: 'builtin' } : p));
}

function initTranslationProvidersManager() {
    const section = document.getElementById('translationSection');
    const container = document.getElementById('translationProvidersContainer');
    if (!container) return;

    const defaults = [
        { id: 'google', name: 'Google Translate', enabled: true },
        { id: 'mymemory', name: 'MyMemory (Free)', enabled: false, email: '' },
        { id: 'deepl_free', name: 'DeepL API Free', enabled: false, apiKey: '' },
        { id: 'libretranslate', name: 'LibreTranslate', enabled: false, endpoint: 'http://127.0.0.1:5000/translate', apiKey: '' },
    ];

    let providers = defaults.map((p) => ({ ...p }));

    function mergeList(rawList) {
        const byId = new Map();
        const order = [];
        if (Array.isArray(rawList)) {
            for (const item of rawList) {
                if (!item || !item.id) continue;
                const def = defaults.find((d) => d.id === item.id);
                if (!def || byId.has(item.id)) continue;
                byId.set(item.id, { ...def, ...item });
                order.push(item.id);
            }
        }
        for (const def of defaults) {
            if (!byId.has(def.id)) {
                byId.set(def.id, { ...def });
                order.push(def.id);
            }
        }
        return order.map((id) => byId.get(id));
    }

    function refreshSectionHeight() {
        if (section && section.style.maxHeight && section.style.maxHeight !== '0px') {
            section.style.maxHeight = `${section.scrollHeight + 48}px`;
        }
    }

    function saveProviders() {
        if (userConfigs) userConfigs.translationProviders = providers;
        chrome.storage.local.set({ translationProviders: providers });
    }

    function render() {
        container.innerHTML = '';
        providers.forEach((p, idx) => {
            const row = document.createElement('div');
            row.className = 'dict-provider-row';
            row.style.flexWrap = 'wrap';

            const rank = document.createElement('span');
            rank.className = 'dict-provider-rank';
            rank.textContent = String(idx + 1);
            row.appendChild(rank);

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = Boolean(p.enabled);
            cb.addEventListener('change', () => {
                p.enabled = cb.checked;
                saveProviders();
                render();
            });
            row.appendChild(cb);

            const info = document.createElement('div');
            info.className = 'dict-provider-info';
            const title = document.createElement('div');
            title.className = 'dict-provider-name';
            title.textContent = p.name;
            info.appendChild(title);

            if (p.id === 'mymemory') {
                const sub = document.createElement('div');
                sub.className = 'dict-provider-meta';
                sub.textContent = 'Keyless (5k/day, or 50k/day with optional email)';
                info.appendChild(sub);
            } else if (p.id === 'deepl_free') {
                const sub = document.createElement('div');
                sub.className = 'dict-provider-meta';
                sub.textContent = '500k chars/mo free tier (requires API key)';
                info.appendChild(sub);
            } else if (p.id === 'libretranslate') {
                const sub = document.createElement('div');
                sub.className = 'dict-provider-meta';
                sub.textContent = 'Self-hosted / custom instance URL';
                info.appendChild(sub);
            }
            row.appendChild(info);

            const ctrls = document.createElement('div');
            ctrls.className = 'dict-provider-actions';
            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.textContent = '↑';
            upBtn.disabled = idx === 0;
            upBtn.title = 'Move up';
            upBtn.addEventListener('click', () => {
                const tmp = providers[idx - 1];
                providers[idx - 1] = providers[idx];
                providers[idx] = tmp;
                saveProviders();
                render();
            });
            ctrls.appendChild(upBtn);

            const dnBtn = document.createElement('button');
            dnBtn.type = 'button';
            dnBtn.textContent = '↓';
            dnBtn.disabled = idx === providers.length - 1;
            dnBtn.title = 'Move down';
            dnBtn.addEventListener('click', () => {
                const tmp = providers[idx + 1];
                providers[idx + 1] = providers[idx];
                providers[idx] = tmp;
                saveProviders();
                render();
            });
            ctrls.appendChild(dnBtn);
            row.appendChild(ctrls);

            // Optional inline config inputs only when provider is enabled
            if (p.enabled && p.id === 'mymemory') {
                const emailIn = document.createElement('input');
                emailIn.type = 'email';
                emailIn.placeholder = 'Optional email for 50,000 chars/day quota';
                emailIn.value = p.email || '';
                emailIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                emailIn.addEventListener('input', () => {
                    p.email = emailIn.value.trim();
                    saveProviders();
                });
                row.appendChild(emailIn);
            } else if (p.enabled && p.id === 'deepl_free') {
                const keyIn = document.createElement('input');
                keyIn.type = 'password';
                keyIn.placeholder = 'DeepL Free API key (ends with :fx)';
                keyIn.value = p.apiKey || '';
                keyIn.autocomplete = 'off';
                keyIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                keyIn.addEventListener('input', () => {
                    p.apiKey = keyIn.value.trim();
                    saveProviders();
                });
                row.appendChild(keyIn);
            } else if (p.enabled && p.id === 'libretranslate') {
                const epIn = document.createElement('input');
                epIn.type = 'text';
                epIn.placeholder = 'http://127.0.0.1:5000/translate';
                epIn.value = p.endpoint || 'http://127.0.0.1:5000/translate';
                epIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                epIn.addEventListener('input', () => {
                    p.endpoint = epIn.value.trim();
                    saveProviders();
                });
                row.appendChild(epIn);
                const keyIn = document.createElement('input');
                keyIn.type = 'password';
                keyIn.placeholder = 'Optional LibreTranslate API key';
                keyIn.value = p.apiKey || '';
                keyIn.autocomplete = 'off';
                keyIn.style.cssText = 'width:100%;margin-top:4px;box-sizing:border-box;font-size:11px;';
                keyIn.addEventListener('input', () => {
                    p.apiKey = keyIn.value.trim();
                    saveProviders();
                });
                row.appendChild(keyIn);
            }

            container.appendChild(row);
        });
        refreshSectionHeight();
    }

    chrome.storage.local.get(['translationProviders'], (res) => {
        providers = mergeList(res && res.translationProviders);
        render();
    });
}

function initDictionaryProvidersManager() {
    const section = document.getElementById('dictionarySection');
    const container = document.getElementById('dictionaryProvidersContainer');
    const presetEl = document.getElementById('dictProviderPreset');
    const nameEl = document.getElementById('dictProviderName');
    const urlEl = document.getElementById('dictProviderUrl');
    const appIdEl = document.getElementById('dictProviderAppId');
    const apiKeyEl = document.getElementById('dictProviderApiKey');
    const jsonPathEl = document.getElementById('dictProviderJsonPath');
    const addBtn = document.getElementById('addDictProviderBtn');
    const resetBtn = document.getElementById('resetDictProvidersBtn');
    const statusEl = document.getElementById('dictProvidersStatus');

    if (!container) return;

    let providersList = [];

    function refreshSectionHeight() {
        if (section && section.style.maxHeight) {
            section.style.maxHeight = section.scrollHeight + 'px';
        }
    }

    function setStatus(msg, isError = false) {
        if (!statusEl) return;
        statusEl.style.color = isError ? '#d9534f' : '#2e8b57';
        statusEl.textContent = msg || '';
        refreshSectionHeight();
    }

    function saveProviders() {
        if (userConfigs) userConfigs.dictionaryProviders = providersList;
        chrome.storage.local.set({ dictionaryProviders: providersList });
    }

    function renderProviders() {
        container.innerHTML = '';
        providersList.forEach((prov, idx) => {
            const row = document.createElement('div');
            row.className = 'dict-provider-row' + (prov.enabled === false ? ' is-disabled' : '');

            const main = document.createElement('div');
            main.className = 'dict-provider-main';

            const rank = document.createElement('span');
            rank.className = 'dict-provider-rank';
            rank.textContent = String(idx + 1);
            main.appendChild(rank);

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = prov.enabled !== false;
            cb.title = 'Enable / disable provider';
            cb.addEventListener('change', () => {
                providersList[idx].enabled = cb.checked;
                saveProviders();
                renderProviders();
            });
            main.appendChild(cb);

            const name = document.createElement('span');
            name.className = 'dict-provider-name';
            name.textContent = prov.name || prov.id;
            if (prov.url) name.title = prov.url;
            main.appendChild(name);

            const badge = document.createElement('span');
            badge.className = 'tech-dict-badge' + (prov.type === 'builtin' ? '' : ' tech-dict-badge-user');
            badge.textContent = prov.type === 'builtin' ? 'Built-in' : 'Custom';
            main.appendChild(badge);

            const actions = document.createElement('div');
            actions.className = 'dict-provider-actions';

            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.textContent = '▲';
            upBtn.title = 'Move up (higher priority)';
            upBtn.disabled = idx === 0;
            upBtn.addEventListener('click', () => {
                if (idx === 0) return;
                const tmp = providersList[idx - 1];
                providersList[idx - 1] = providersList[idx];
                providersList[idx] = tmp;
                saveProviders();
                renderProviders();
            });
            actions.appendChild(upBtn);

            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.textContent = '▼';
            downBtn.title = 'Move down (lower priority)';
            downBtn.disabled = idx === providersList.length - 1;
            downBtn.addEventListener('click', () => {
                if (idx >= providersList.length - 1) return;
                const tmp = providersList[idx + 1];
                providersList[idx + 1] = providersList[idx];
                providersList[idx] = tmp;
                saveProviders();
                renderProviders();
            });
            actions.appendChild(downBtn);

            if (prov.type !== 'builtin') {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.textContent = '✕';
                delBtn.title = 'Remove custom provider';
                delBtn.addEventListener('click', () => {
                    providersList.splice(idx, 1);
                    saveProviders();
                    renderProviders();
                    setStatus(`Removed "${prov.name}".`);
                });
                actions.appendChild(delBtn);
            }

            row.appendChild(main);
            row.appendChild(actions);
            container.appendChild(row);
        });
        refreshSectionHeight();
    }

    chrome.storage.local.get(['dictionaryProviders'], (data) => {
        providersList = mergeWithDefaultDictProviders(data && data.dictionaryProviders);
        renderProviders();
    });

    if (presetEl) {
        presetEl.addEventListener('change', () => {
            const p = DICT_PROVIDER_PRESETS[presetEl.value];
            if (!p) return;
            if (presetEl.value !== 'custom_json') {
                nameEl.value = p.name;
                urlEl.value = p.url;
                appIdEl.value = p.appId;
                jsonPathEl.value = p.jsonPath;
            }
            refreshSectionHeight();
        });
    }

    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const name = (nameEl && nameEl.value.trim()) || '';
            const url = (urlEl && urlEl.value.trim()) || '';
            if (!name || !url) {
                setStatus('Provider Name and URL template are required.', true);
                return;
            }
            if (!/^https?:\/\//i.test(url)) {
                setStatus('URL template must start with http:// or https://', true);
                return;
            }
            const type = (presetEl && presetEl.value) || 'custom_json';
            const newProv = {
                id: `custom_${Date.now()}`,
                name,
                type,
                url,
                appId: (appIdEl && appIdEl.value.trim()) || '',
                apiKey: (apiKeyEl && apiKeyEl.value.trim()) || '',
                jsonPath: (jsonPathEl && jsonPathEl.value.trim()) || '',
                enabled: true,
            };
            providersList.push(newProv);
            saveProviders();
            renderProviders();
            nameEl.value = '';
            urlEl.value = '';
            if (appIdEl) appIdEl.value = '';
            if (apiKeyEl) apiKeyEl.value = '';
            if (jsonPathEl) jsonPathEl.value = '';
            setStatus(`Added "${name}" to dictionary providers.`);
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            providersList = DEFAULT_DICT_PROVIDERS_UI.map((p) => ({ ...p }));
            saveProviders();
            renderProviders();
            setStatus('Restored default provider order.');
        });
    }
}

// ====================================
// Technical Dictionary (SQLite) Manager
// ====================================

function initTechDictionaryManager() {
    const section = document.getElementById('techDictionarySection');
    const statsEl = document.getElementById('techDictStatsText');
    const searchEl = document.getElementById('techDictSearch');
    const catFilterEl = document.getElementById('techDictCategoryFilter');
    const onlyUserEl = document.getElementById('techDictOnlyUser');
    const listEl = document.getElementById('techDictList');
    const statusEl = document.getElementById('techDictStatus');

    const editIdEl = document.getElementById('techDictEditId');
    const editorTitleEl = document.getElementById('techDictEditorTitle');
    const termEl = document.getElementById('techDictTerm');
    const aliasesEl = document.getElementById('techDictAliases');
    const categoryEl = document.getElementById('techDictCategory');
    const posEl = document.getElementById('techDictPos');
    const idGlossEl = document.getElementById('techDictIdGloss');
    const synonymsEl = document.getElementById('techDictSynonyms');
    const definitionEl = document.getElementById('techDictDefinition');
    const exampleEl = document.getElementById('techDictExample');

    const saveBtn = document.getElementById('techDictSaveBtn');
    const clearFormBtn = document.getElementById('techDictClearFormBtn');
    const exportBtn = document.getElementById('techDictExportBtn');
    const importFileEl = document.getElementById('techDictImportFile');
    const importModeEl = document.getElementById('techDictImportMode');
    const importBtn = document.getElementById('techDictImportBtn');
    const resetBtn = document.getElementById('techDictResetBtn');

    if (!section || !listEl || !saveBtn) return;

    let searchTimer = null;
    let resetConfirmTimer = null;
    let resetArmed = false;

    function refreshSectionHeight() {
        if (section && section.style.maxHeight) {
            section.style.maxHeight = section.scrollHeight + 'px';
        }
    }

    function setStatus(msg, isError = false) {
        if (!statusEl) return;
        statusEl.style.color = isError ? '#d9534f' : '#2e8b57';
        statusEl.textContent = msg || '';
        refreshSectionHeight();
    }

    function updateStatsUI(stats) {
        if (!stats) return;
        if (statsEl) {
            statsEl.textContent = `Built-in: ${stats.builtinCount || 0} · Custom: ${stats.userCount || 0} · Notes: ${stats.noteCount || 0} · Total: ${stats.totalTerms || 0} (${stats.totalAliases || 0} aliases)`;
        }
        if (catFilterEl && Array.isArray(stats.categories)) {
            const prev = catFilterEl.value;
            catFilterEl.innerHTML = '';
            const allOpt = document.createElement('option');
            allOpt.value = '';
            allOpt.textContent = 'All categories';
            catFilterEl.appendChild(allOpt);
            for (const cat of stats.categories) {
                const opt = document.createElement('option');
                opt.value = cat;
                opt.textContent = cat;
                if (cat === prev) opt.selected = true;
                catFilterEl.appendChild(opt);
            }
        }
    }

    function clearForm() {
        editIdEl.value = '';
        editorTitleEl.textContent = 'Add / Edit Term';
        termEl.value = '';
        aliasesEl.value = '';
        categoryEl.value = 'Custom';
        posEl.value = 'noun';
        idGlossEl.value = '';
        synonymsEl.value = '';
        definitionEl.value = '';
        exampleEl.value = '';
    }

    function populateForm(item) {
        editIdEl.value = item.id ? String(item.id) : '';
        editorTitleEl.textContent = `Editing: ${item.term}`;
        termEl.value = item.term || '';
        aliasesEl.value = Array.isArray(item.aliases) ? item.aliases.join(', ') : '';
        categoryEl.value = item.category || 'Custom';
        posEl.value = item.pos || 'noun';
        idGlossEl.value = item.idGloss || '';
        synonymsEl.value = Array.isArray(item.synonyms) ? item.synonyms.join(', ') : '';
        definitionEl.value = item.definition || '';
        exampleEl.value = item.example || '';
        termEl.focus();
        refreshSectionHeight();
    }

    function renderTerms(terms) {
        listEl.innerHTML = '';
        if (!Array.isArray(terms) || terms.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'tech-dict-empty';
            empty.textContent = 'No matching terms found.';
            listEl.appendChild(empty);
            refreshSectionHeight();
            return;
        }

        for (const item of terms) {
            const row = document.createElement('div');
            row.className = 'tech-dict-row';

            const main = document.createElement('div');
            main.className = 'tech-dict-row-main';

            const title = document.createElement('div');
            title.className = 'tech-dict-row-title';

            const name = document.createElement('strong');
            name.textContent = item.term;
            title.appendChild(name);

            const catBadge = document.createElement('span');
            catBadge.className = 'tech-dict-badge';
            catBadge.textContent = item.category || 'Tech';
            title.appendChild(catBadge);

            if (item.isUser) {
                const userBadge = document.createElement('span');
                userBadge.className = 'tech-dict-badge tech-dict-badge-user';
                userBadge.textContent = 'Custom';
                title.appendChild(userBadge);
            }

            main.appendChild(title);

            const def = document.createElement('div');
            def.className = 'tech-dict-row-def';
            def.textContent = item.definition || '';
            main.appendChild(def);

            const actions = document.createElement('div');
            actions.className = 'tech-dict-row-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.textContent = 'Edit';
            editBtn.addEventListener('click', () => populateForm(item));
            actions.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => {
                chrome.runtime.sendMessage(
                    { type: 'tech_db_delete', payload: { id: item.id, term: item.term } },
                    (res) => {
                        if (chrome.runtime.lastError || !res || !res.ok) {
                            setStatus('Failed to delete term.', true);
                            return;
                        }
                        setStatus(`Deleted "${item.term}".`);
                        if (editIdEl.value === String(item.id)) clearForm();
                        loadTerms();
                    }
                );
            });
            actions.appendChild(delBtn);

            row.appendChild(main);
            row.appendChild(actions);
            listEl.appendChild(row);
        }
        refreshSectionHeight();
    }

    function loadTerms() {
        chrome.runtime.sendMessage(
            {
                type: 'tech_db_query',
                payload: {
                    query: searchEl ? searchEl.value.trim() : '',
                    category: catFilterEl ? catFilterEl.value : '',
                    onlyUser: Boolean(onlyUserEl && onlyUserEl.checked),
                    limit: 200,
                },
            },
            (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) {
                    if (statsEl) statsEl.textContent = 'Built-in: — · Custom: — · Total: —';
                    return;
                }
                updateStatsUI(res.stats);
                renderTerms(res.terms || []);
            }
        );
    }

    const notesListEl = document.getElementById('techNotesList');

    function renderNotes(notes) {
        if (!notesListEl) return;
        notesListEl.innerHTML = '';
        if (!Array.isArray(notes) || notes.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'tech-dict-empty';
            empty.textContent = 'No saved term notes yet. Click "+ Note" inside any popup to add one.';
            notesListEl.appendChild(empty);
            refreshSectionHeight();
            return;
        }

        for (const item of notes) {
            const row = document.createElement('div');
            row.className = 'tech-dict-row';

            const main = document.createElement('div');
            main.className = 'tech-dict-row-main';

            const title = document.createElement('div');
            title.className = 'tech-dict-row-title';
            const name = document.createElement('strong');
            name.textContent = item.term;
            title.appendChild(name);
            main.appendChild(title);

            const noteText = document.createElement('div');
            noteText.className = 'tech-dict-row-def';
            noteText.textContent = item.note;
            main.appendChild(noteText);

            const actions = document.createElement('div');
            actions.className = 'tech-dict-row-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.textContent = 'Edit';
            editBtn.addEventListener('click', () => {
                if (main.querySelector('textarea')) return;
                const ta = document.createElement('textarea');
                ta.className = 'tech-note-edit-area';
                ta.rows = 2;
                ta.value = item.note;
                noteText.style.display = 'none';
                main.appendChild(ta);

                const saveNoteBtn = document.createElement('button');
                saveNoteBtn.type = 'button';
                saveNoteBtn.textContent = 'Save';
                saveNoteBtn.addEventListener('click', () => {
                    chrome.runtime.sendMessage(
                        { type: 'tech_note_upsert', payload: { id: item.id, term: item.term, note: ta.value.trim() } },
                        (res) => {
                            if (chrome.runtime.lastError || !res || !res.ok) {
                                setStatus('Failed to update note.', true);
                                return;
                            }
                            setStatus(`Updated note for "${item.term}".`);
                            updateStatsUI(res.stats);
                            loadNotes();
                        }
                    );
                });

                const cancelNoteBtn = document.createElement('button');
                cancelNoteBtn.type = 'button';
                cancelNoteBtn.textContent = 'Cancel';
                cancelNoteBtn.addEventListener('click', () => loadNotes());

                actions.innerHTML = '';
                actions.appendChild(saveNoteBtn);
                actions.appendChild(cancelNoteBtn);
                ta.focus();
                refreshSectionHeight();
            });
            actions.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.textContent = 'Delete';
            delBtn.addEventListener('click', () => {
                chrome.runtime.sendMessage(
                    { type: 'tech_note_delete', payload: { id: item.id, term: item.term } },
                    (res) => {
                        if (chrome.runtime.lastError || !res || !res.ok) {
                            setStatus('Failed to delete note.', true);
                            return;
                        }
                        setStatus(`Deleted note for "${item.term}".`);
                        updateStatsUI(res.stats);
                        loadNotes();
                    }
                );
            });
            actions.appendChild(delBtn);

            row.appendChild(main);
            row.appendChild(actions);
            notesListEl.appendChild(row);
        }
        refreshSectionHeight();
    }

    function loadNotes() {
        if (!notesListEl) return;
        chrome.runtime.sendMessage(
            {
                type: 'tech_note_list',
                payload: { query: searchEl ? searchEl.value.trim() : '', limit: 200 },
            },
            (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) return;
                updateStatsUI(res.stats);
                renderNotes(res.notes || []);
            }
        );
    }

    clearForm();
    loadTerms();
    loadNotes();

    if (searchEl) {
        searchEl.addEventListener('input', () => {
            if (searchTimer) clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                loadTerms();
                loadNotes();
            }, 180);
        });
    }
    if (catFilterEl) catFilterEl.addEventListener('change', loadTerms);
    if (onlyUserEl) onlyUserEl.addEventListener('change', loadTerms);

    clearFormBtn.addEventListener('click', () => {
        clearForm();
        setStatus('');
    });

    saveBtn.addEventListener('click', () => {
        const term = termEl.value.trim();
        const definition = definitionEl.value.trim();
        if (!term || !definition) {
            setStatus('Term and definition are required.', true);
            return;
        }
        chrome.runtime.sendMessage(
            {
                type: 'tech_db_upsert',
                payload: {
                    id: editIdEl.value ? Number(editIdEl.value) : undefined,
                    term,
                    aliases: aliasesEl.value,
                    category: categoryEl.value.trim() || 'Custom',
                    pos: posEl.value.trim() || 'noun',
                    idGloss: idGlossEl.value.trim(),
                    synonyms: synonymsEl.value,
                    definition,
                    example: exampleEl.value.trim(),
                },
            },
            (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) {
                    setStatus((res && res.error) || 'Failed to save term.', true);
                    return;
                }
                setStatus(`Saved "${term}" to SQLite DB.`);
                clearForm();
                loadTerms();
            }
        );
    });

    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            chrome.runtime.sendMessage({ type: 'tech_db_export' }, (res) => {
                if (chrome.runtime.lastError || !res || !res.ok || !Array.isArray(res.bytes)) {
                    setStatus('Failed to export .sqlite file.', true);
                    return;
                }
                const blob = new Blob([new Uint8Array(res.bytes)], { type: 'application/x-sqlite3' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = res.filename || 'selecton-tech-dictionary.sqlite';
                a.style.display = 'none';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                setStatus(`Exported ${(res.bytes.length / 1024).toFixed(1)} KB SQLite database.`);
            });
        });
    }

    if (importFileEl && importBtn) {
        importFileEl.addEventListener('change', () => {
            importBtn.disabled = !(importFileEl.files && importFileEl.files.length > 0);
        });

        importBtn.addEventListener('click', () => {
            const file = importFileEl.files && importFileEl.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                const bytes = Array.from(new Uint8Array(reader.result));
                const mode = importModeEl ? importModeEl.value : 'merge';
                chrome.runtime.sendMessage(
                    { type: 'tech_db_import', payload: { bytes, mode } },
                    (res) => {
                        importFileEl.value = '';
                        importBtn.disabled = true;
                        if (chrome.runtime.lastError || !res || !res.ok) {
                            setStatus((res && res.error) || 'Failed to import SQLite database.', true);
                            return;
                        }
                        setStatus(`Imported ${res.importedCount || 0} terms (${mode}).`);
                        loadTerms();
                        loadNotes();
                    }
                );
            };
            reader.readAsArrayBuffer(file);
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            if (!resetArmed) {
                resetArmed = true;
                resetBtn.textContent = 'Confirm Reset';
                setStatus('Click "Confirm Reset" again to restore the built-in SQLite DB.', true);
                if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
                resetConfirmTimer = setTimeout(() => {
                    resetArmed = false;
                    resetBtn.textContent = 'Reset to Built-in';
                }, 4000);
                return;
            }
            resetArmed = false;
            if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
            resetBtn.textContent = 'Reset to Built-in';
            chrome.runtime.sendMessage({ type: 'tech_db_reset' }, (res) => {
                if (chrome.runtime.lastError || !res || !res.ok) {
                    setStatus((res && res.error) || 'Failed to reset SQLite DB.', true);
                    return;
                }
                clearForm();
                setStatus('Restored built-in SQLite technical dictionary.');
                loadTerms();
                loadNotes();
            });
        });
    }
}



/// Experiments to add search field
// document.getElementById('searchOptionsField').addEventListener('input', function (e) {
//     let allInputs = document.getElementsByClassName('option');

//     for (let i = 0, l = allInputs.length; i < l; i++) {
//         let opt = allInputs[i];

//         if (opt.innerText.toLowerCase().includes(e.target.value.toLowerCase()))
//             opt.style.display = 'block';
//         else
//             opt.style.display = 'none';
//     }
// })


/// Experiments to restore previous scroll position when window is re-opened
// var timerToSaveScrollPosition;

// window.onscroll = function (e) {
//     clearTimeout(timerToSaveScrollPosition);

//     timerToSaveScrollPosition = setTimeout(function () {
//         chrome.storage.local.set({ 'optionsScrollProgress': window.scrollY });
//     }, 50);
// };

// setTimeout(function () {
//     chrome.storage.local.get(['optionsScrollProgress'], function (val) {
//         if (val.optionsScrollProgress !== null && val.optionsScrollProgress !== undefined)
//             window.scrollTo(0, val.optionsScrollProgress);
//     });
// }, 100)