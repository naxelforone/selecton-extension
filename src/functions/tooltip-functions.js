function returnTooltipRevealTransform(endPosition = true, customDx) {
    const dx = customDx ?? '-50%';
    const dyPercentOffset = configs.verticalLayoutTooltip ? 30 : 100;

    switch (configs.tooltipRevealEffect) {
        case 'noTooltipEffect': return `translate(${dx},0)`;
        case 'moveUpTooltipEffect': return endPosition ? `translate(${dx},0)` : `translate(${dx}, ${dyPercentOffset}%)`;
        case 'moveDownTooltipEffect': return endPosition ? `translate(${dx},0)` : `translate(${dx}, -${dyPercentOffset}%)`;
        case 'scaleUpTooltipEffect': return endPosition ? `translate(${dx},0) scale(1.000001)` : `translate(${dx},0) scale(0.0)`;
        case 'scaleUpFromBottomTooltipEffect': return endPosition ? `translate(${dx},0) scale(1.000001)` : `translate(${dx},${dyPercentOffset / 2}%) scale(0.0)`;
    }
}

function onTooltipButtonClick(e, url, text) {
    // if (configs.addDragHandles)
    //     hideDragHandles();

    /// Open new tab with passed url
    try {
        const evt = e || window.event;

        if ("buttons" in evt) {
            if (evt.button == 0) {
                /// Left button click
                hideTooltip();
                removeSelectionOnPage();

                if (configs.convertResultClickAction == 'copy' && text)
                    copyManuallyToClipboard(text);
                else
                    chrome.runtime.sendMessage({ type: 'selecton-open-new-tab', url: url, 
                    // focused: configs.leftClickBackgroundTab ? false : true 
                    focused: true 
                });

            } else if (evt.button == 1) {
                /// Middle button click
                evt.preventDefault();
                if (configs.middleClickHidesTooltip) {
                    hideTooltip();
                    removeSelectionOnPage();
                }

                chrome.runtime.sendMessage({ type: 'selecton-open-new-tab', url: url, focused: false });
            }
        }
    } catch (e) {
        window.open(url, '_blank');
    }
}

function getViewportSize() {
    const vw = (window.visualViewport && window.visualViewport.width) || document.documentElement.clientWidth || window.innerWidth;
    const vh = (window.visualViewport && window.visualViewport.height) || document.documentElement.clientHeight || window.innerHeight;
    return { vw, vh };
}

function clampTooltipToViewport() {
    if (!tooltip || !tooltip.isConnected) return;

    const margin = typeof SELECTON_EDGE_MARGIN === 'number' ? SELECTON_EDGE_MARGIN : 8;
    const { vw, vh } = getViewportSize();

    // Use unscaled offset dimensions so scale-up reveal animations don't break clamping
    const tooltipWidth = tooltip.offsetWidth || tooltip.clientWidth || 100;
    const tooltipHeight = tooltip.offsetHeight || tooltip.clientHeight || 30;

    // Correct tooltip position by 'More' button width when horizontal & centered
    if (configs.correctTooltipPositionByMoreButtonWidth && !configs.verticalLayoutTooltip
        && !configs.collapseAsSecondPanel && !tooltip._moreButtonCorrected) {
        const attachedMoreButton = tooltip.querySelector('.more-button');
        if (attachedMoreButton && tooltip.style.left && tooltip.style.left.endsWith('px')) {
            const moreButtonWidth = attachedMoreButton.offsetWidth || attachedMoreButton.clientWidth || 0;
            const currentLeftPx = parseFloat(tooltip.style.left);
            if (!isNaN(currentLeftPx) && moreButtonWidth > 0) {
                tooltip.style.left = `${currentLeftPx + (moreButtonWidth / 2)}px`;
                tooltip._moreButtonCorrected = true;
                if (configs.showTooltipArrow && arrow) {
                    const arrowPct = 50 - ((moreButtonWidth / 2) / tooltipWidth * 100);
                    arrow.style.left = `${Math.max(8, Math.min(92, arrowPct))}%`;
                }
            }
        }
    }

    // Tooltip uses transform: translate(-50%, ...), so style.left is its horizontal center
    let centerX = parseFloat(tooltip.style.left);
    if (isNaN(centerX)) {
        const rect = tooltip.getBoundingClientRect();
        centerX = rect.left + (rect.width / 2);
    }
    const desiredCenterX = centerX;
    let leftEdge = centerX - (tooltipWidth / 2);
    let rightEdge = centerX + (tooltipWidth / 2);

    if (leftEdge < margin) {
        centerX = margin + (tooltipWidth / 2);
    } else if (rightEdge > vw - margin) {
        centerX = vw - margin - (tooltipWidth / 2);
    }

    // If viewport is narrower than tooltip itself, pin to left margin
    if (tooltipWidth + margin * 2 >= vw) {
        centerX = margin + (tooltipWidth / 2);
    }

    tooltip.style.right = 'unset';
    tooltip.style.left = `${Math.round(centerX)}px`;

    // Shift arrow to keep pointing at the original selection anchor, clamped strictly to [8%, 92%]
    if (configs.showTooltipArrow && arrow) {
        const shiftPx = centerX - desiredCenterX;
        const basePct = tooltip._moreButtonCorrected ? (parseFloat(arrow.style.left) || 50) : 50;
        const finalPct = basePct - (shiftPx / tooltipWidth * 100);
        arrow.style.left = `${Math.max(8, Math.min(92, finalPct))}%`;
    }

    // Vertical viewport clamp
    let topPx = parseFloat(tooltip.style.top);
    if (!isNaN(topPx)) {
        if (topPx < margin) {
            topPx = margin;
        } else if (topPx + tooltipHeight > vh - margin) {
            topPx = Math.max(margin, vh - margin - tooltipHeight);
        }
        tooltip.style.top = `${Math.round(topPx)}px`;
    }
}

function checkTooltipForCollidingWithSideEdges() {
    clampTooltipToViewport();
}

function createImageIconForButton(url, title, shouldAlwaysAddSpacing = false, opacity) {
    const container = document.createDocumentFragment();

    const img = document.createElement('img');
    img.setAttribute('src', url);
    img.setAttribute('class', 'selecton-button-img-icon');
    img.setAttribute('loading', 'lazy');

    const onlyIconStyle = configs.buttonsStyle == 'onlyicon';
    img.style.opacity = opacity ?? (configs.buttonsStyle == 'onlylabel' ? 0.65 : onlyIconStyle ? 0.75 : 0.5);
    if (!onlyIconStyle || shouldAlwaysAddSpacing) img.style.marginRight = '3px';
    container.appendChild(img);

    if (title != undefined && title != '') {
        const label = document.createElement('span');
        label.textContent = title;
        container.appendChild(label);
    }

    return container;
}

function setBorderRadiusForSideButtons(parent, applyOnlyToButtons = true) {
    /// Set border radius for first and last buttons of horizontal tooltip
    const children = applyOnlyToButtons ? parent.querySelectorAll('.selecton-tooltip > .selection-popup-button') : parent.children;
    const childrenLength = children.length;

    if (childrenLength > 1) {
        const revertedVerticalButtons = configs.verticalLayoutTooltip && tooltipOnBottom;
        children[0].style.borderRadius = revertedVerticalButtons ? lastButtonBorderRadius : firstButtonBorderRadius;
        children[childrenLength - 1].style.borderRadius = revertedVerticalButtons ? firstButtonBorderRadius : lastButtonBorderRadius;
    } else if (childrenLength > 0) {
        children[0].style.borderRadius = onlyButtonBorderRadius;
    }
}

function setCopyButtonTitle(copyButton, symbols, words) {
    let infoString = `${symbols ?? selectedText.length} ${chrome.i18n.getMessage('symbolsCount').toLowerCase()}`;
    
    if (selectedTextIsCode){
        const lines = (selectedText.match(/\n/g) || '').length;
        if (lines > 0) infoString += ` · ${lines + 1} ` + chrome.i18n.getMessage('linesCount').toLowerCase();
    } else{
        if (!words) words = selectedText.split(' ').length;
        
        if (words && words > 1) 
            infoString += ` · ${words} ${chrome.i18n.getMessage('wordsCount').toLowerCase()}`;
    }
    if (configs.showStatsOnCopyButtonHover)
        setTimeout(function () {
            if (copyButton.isConnected)
                // copyButton.title = (configs.buttonsStyle == 'onlyicon' ? copyLabel + ' ' : '') + infoString;
                copyButton.title = copyLabel + ': ' + infoString;
        }, 3)

    /// add info panel
    if (configs.showInfoPanel) {
        infoPanel = document.createElement('div');
        infoPanel.className = 'selecton-info-panel';

        configs.verticalLayoutTooltip ? tooltip.appendChild(infoPanel) : tooltip.insertBefore(infoPanel, tooltip.children[1]);
        makeTooltipElementDraggable(infoPanel, false);

        if (selectedTextIsCode == true) {
            infoPanel.innerText += ' · code';

            // setTimeout(function () {
            //     if (!tooltipIsShown) return;

            /// Detect language of code (currently disabled)
            // let detectedLang = detectCodeLanguage(selectedText);
            // if (detectedLang && detectedLang !== 'Unknown')
            //     infoPanel.innerText += ' · ' + detectedLang;
            // else
            // infoPanel.innerText += ' · code';
            // }, 5)
        }
        infoPanel.innerText = infoString;

        // /// Add input field to edit selected text (draft)
        // infoPanel.style.borderBottom = 'none';
        // const textEdit = document.createElement('input');
        // textEdit.type = 'text';
        // textEdit.className = 'selecton-info-panel-text-edit';
        // textEdit.value = selectedText;
        // textEdit.style = `color:white; background-color: rgba(256,256,256,0.1); border: 1px solid gray; outline: none; width: 100%; font-size: 14px;color:white;display:block;border-radius:2px;margin-bottom:3px;text-align:center;`;
        // textEdit.oninput = function () {
        //     selectedText = textEdit.value;
        //     infoString = `${symbols ?? selectedText.length} ${chrome.i18n.getMessage('symbolsCount').toLowerCase()}`;
        //     infoPanel.innerText = infoString;
        // }
        // textEdit.onmousedown = function (e) {
        //     e.stopPropagation();
        //     e.stopImmediatePropagation();
        //     // e.preventDefault();
        // }
        // textEdit.onkeydown = function (e) {
        //     e.stopPropagation();
        //     e.stopImmediatePropagation();
        // }
        // configs.verticalLayoutTooltip ? tooltip.appendChild(textEdit) : tooltip.insertBefore(textEdit, tooltip.children[2]);
    }
}

function addBasicTooltipButton(label, icon, onClick, isFirstButton = false, iconOpacity, checkToRemoveSelection = true) {
    /// Used for basic button with action label + icon, when enabled
    const button = document.createElement('button');
    button.setAttribute('class', isFirstButton || configs.showButtonBorders == false ? 'selection-popup-button' : 'selection-popup-button button-with-border');

    if (configs.buttonsStyle == 'onlyicon' && configs.showButtonLabelOnHover)
        button.setAttribute('title', label);
    if (addButtonIcons)
        button.appendChild(createImageIconForButton(icon, configs.buttonsStyle == 'onlyicon' ? '' : label, false, iconOpacity));
    else
        button.textContent = label;

    // button.onmousedown = onClick;
    button.onmousedown = function(e){
        e.stopPropagation();
        e.preventDefault();
    }
    button.onmouseup = function(e){
        if (e.button == 0){
            e.stopPropagation();
            onClick(e);

            if (configs.hideTooltipOnActionButtonClick){
                hideDragHandles();
                hideTooltip();
            }
            if (checkToRemoveSelection) {
                removeSelectionOnPage();
            }
        }
    }

    tooltip.appendChild(button);

    return button;
}

function addContextualTooltipButton(onClick, isFirstButton = false) {
    /// Used for more custom button, which contents will be created in code
    const button = document.createElement('button');
    button.setAttribute('class', isFirstButton || configs.showButtonBorders == false ? 'selection-popup-button' : 'selection-popup-button button-with-border');
    // button.addEventListener("mousedown", onClick);
    button.onmousedown = function(e){
        e.stopPropagation();
        e.preventDefault();
    }
    button.onmouseup = function(e){
        if (e.button == 0){
            onClick();

            if (configs.hideTooltipOnActionButtonClick){
                hideDragHandles();
                hideTooltip();
            }
            removeSelectionOnPage();
        }
    }

    tooltip.appendChild(button);
    return button;
}

function addLinkTooltipButton(label, icon, url, isFirstButton = false, iconOpacity) {
    /// Used for links, button with action label + icon, when enabled
    const button = document.createElement('a');
    button.setAttribute('class', isFirstButton || configs.showButtonBorders == false ? 'selection-popup-button' : 'selection-popup-button button-with-border');

    if (label && icon){
        if (configs.buttonsStyle == 'onlyicon' && configs.showButtonLabelOnHover)
            button.setAttribute('title', label);

        if (addButtonIcons)
            button.appendChild(createImageIconForButton(icon, configs.buttonsStyle == 'onlyicon' ? '' : label, false, iconOpacity));
        else
            button.textContent = label;
    }

    button.onmousedown = function(e){
        if (e.button == 0){
            e.stopPropagation();
            e.preventDefault();
        }
    }
    button.onmouseup = function(e){
        if (e.button == 0){
            if (configs.hideTooltipOnActionButtonClick){
                hideDragHandles();
                hideTooltip();
            }
            removeSelectionOnPage();
        }
    }
    button.classList.add('selecton-link-button')
    button.href = url;
    button.target = '_blank';

    tooltip.appendChild(button);
    return button;
}

function addHoverLinkTooltipButton(label, icon, url, isFirstButton = false, iconOpacity) {
    /// Decoupled wrapper so hover panels attached to this button are NOT inside the <a> link
    const wrapper = document.createElement('div');
    wrapper.setAttribute(
        'class',
        isFirstButton || configs.showButtonBorders == false
            ? 'selection-popup-button selecton-hover-btn-wrapper'
            : 'selection-popup-button selecton-hover-btn-wrapper button-with-border'
    );

    const link = document.createElement('a');
    link.className = 'selecton-link-trigger';
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';

    if (label && icon) {
        if (configs.buttonsStyle == 'onlyicon' && configs.showButtonLabelOnHover)
            link.setAttribute('title', label);

        if (addButtonIcons)
            link.appendChild(createImageIconForButton(icon, configs.buttonsStyle == 'onlyicon' ? '' : label, false, iconOpacity));
        else
            link.textContent = label;
    }

    link.onmousedown = function (e) {
        if (e.button == 0) {
            e.stopPropagation();
            e.preventDefault();
        }
    };
    link.onmouseup = function (e) {
        if (e.button == 0) {
            e.stopPropagation();
            if (configs.hideTooltipOnActionButtonClick) {
                hideDragHandles();
                hideTooltip();
            }
            removeSelectionOnPage();
        }
    };

    wrapper.appendChild(link);
    wrapper._linkEl = link;
    wrapper.setHref = function (nextUrl) {
        link.href = nextUrl;
    };

    tooltip.appendChild(wrapper);
    return wrapper;
}

function addHoverPopupTooltipButton(label, icon, onTriggerClick, isFirstButton = false, iconOpacity) {
    /// Non-redirecting popup trigger button: hover opens preview, click pins & fans out all sources
    const wrapper = document.createElement('div');
    wrapper.setAttribute(
        'class',
        isFirstButton || configs.showButtonBorders == false
            ? 'selection-popup-button selecton-hover-btn-wrapper'
            : 'selection-popup-button selecton-hover-btn-wrapper button-with-border'
    );

    const triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'selecton-link-trigger selecton-popup-trigger-btn';

    if (label && icon) {
        if (configs.buttonsStyle == 'onlyicon' && configs.showButtonLabelOnHover)
            triggerBtn.setAttribute('title', label);

        if (addButtonIcons)
            triggerBtn.appendChild(createImageIconForButton(icon, configs.buttonsStyle == 'onlyicon' ? '' : label, false, iconOpacity));
        else
            triggerBtn.textContent = label;
    }

    const handlePress = (e) => {
        if (e.button !== 0 && e.type !== 'click') return;
        e.stopPropagation();
        e.preventDefault();
    };
    triggerBtn.onmousedown = handlePress;
    triggerBtn.onmouseup = handlePress;
    triggerBtn.onclick = function (e) {
        e.stopPropagation();
        e.preventDefault();
        if (typeof wrapper._onTriggerClick === 'function') {
            wrapper._onTriggerClick(e);
        } else if (typeof onTriggerClick === 'function') {
            onTriggerClick(e);
        }
    };

    wrapper.appendChild(triggerBtn);
    wrapper._triggerEl = triggerBtn;
    wrapper._onTriggerClick = onTriggerClick;

    tooltip.appendChild(wrapper);
    return wrapper;
}
function mouseMoveToHideListener(mouseMoveEvent) {
    if (tooltipIsShown == false || configs.hideTooltipWhenCursorMovesAway == false || floatingTooltipTop || floatingTooltipBottom) {
        window.removeEventListener('mousemove', mouseMoveToHideListener);
        return;
    }

    if (Math.abs(mouseMoveEvent.clientX - lastMouseUpEvent.clientX) > this.window.screen.width / 4 ||
        Math.abs(mouseMoveEvent.clientY - lastMouseUpEvent.clientY) > this.window.screen.height / 4) {
        window.removeEventListener('mousemove', mouseMoveToHideListener);

        try {
            hideTooltip();
            hideDragHandles();
        } catch (e) { }
    }
}

/// Set tooltip styling to be on bottom of text selection
function setTooltipOnBottom() {
    arrow.classList.add('arrow-on-bottom');
    tooltipOnBottom = true;
    moveInfoPanelToBottom();
}

function moveInfoPanelToBottom(){
    if (configs.showInfoPanel && infoPanel && infoPanel.isConnected) {
        infoPanel.classList.add('info-panel-on-bottom');
        tooltip.appendChild(infoPanel);
    }
}

/// Makes tooltip draggable by given element (for example, arrow)
function makeTooltipElementDraggable(element, compensateTooltipHeight = true) {
    element.style.cursor = 'grab';
    element.onmousedown = function (e) {
        isDraggingTooltip = true;
        e.preventDefault();

        tooltip.style.left = `0px`;
        tooltip.style.top = `0px`;
        tooltip.style.transition = `opacity ${configs.animationDuration}ms ease-in-out`;
        document.body.style.cursor = 'grabbing';

        // const tooltipOnBottom = arrow.classList.contains('arrow-on-bottom');
        const tooltipHeightCompensation = tooltipOnBottom ? (arrow.clientHeight / 3) : compensateTooltipHeight ? tooltip.clientHeight : 0;
        tooltip.style.transform = `translate(${e.clientX - tooltip.clientWidth / 2}px, ${tooltipOnBottom ? (e.clientY + tooltipHeightCompensation) : (e.clientY - tooltipHeightCompensation)}px)`;
        tooltip.style.pointerEvents = 'none';

        document.onmousemove = function (e) {
            e.preventDefault();

            /// Move main tooltip
            tooltip.style.transform = `translate(${e.clientX - tooltip.clientWidth / 2}px, ${tooltipOnBottom ? (e.clientY + tooltipHeightCompensation) : (e.clientY - tooltipHeightCompensation)}px)`;
        };

        document.onmouseup = function (e) {
            e.preventDefault();
            document.onmousemove = null;
            document.onmouseup = null;
            isDraggingTooltip = false;
            document.body.style.cursor = 'unset';

            tooltip.style.left = `${e.clientX - tooltip.clientWidth / 2}px`;
            tooltip.style.top = `${tooltipOnBottom ? (e.clientY + tooltipHeightCompensation) : (e.clientY - tooltipHeightCompensation)}px`;
            tooltip.style.transform = null;
            tooltip.style.pointerEvents = 'auto';
        };

        if (configs.hideTooltipWhenCursorMovesAway) {
            window.removeEventListener('mousemove', mouseMoveToHideListener);
        }
    }
}