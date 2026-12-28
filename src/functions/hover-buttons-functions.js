/// Functions used for buttons with on-hover functionality
/// First of all, Live translate, Dictionary, Search and More buttons

function addAstrixToHoverButton(button) {
    if (configs.showDotForHoverButtons == false) return;

    const astrix = document.createElement('span');
    astrix.className = 'selecton-hover-button-indicator';
    button.appendChild(astrix);
    return astrix;
}

function showHoverIndicator(indicator) {
    if (!indicator || configs.showDotForHoverButtons == false) return;
    indicator.style.opacity = 0.3;
}

function hideHoverIndicator(indicator) {
    if (!indicator || configs.showDotForHoverButtons == false) return;
    indicator.style.opacity = 0;
}

function getStaticPanelVerticalShift() {
    return configs.showInfoPanel ? '107%' : '112%';
}

function createHoverPanelForButton(
    button,
    initialHtml,
    onHoverCallback,
    reverseOrder = false,
    revealAfterDelay = true,
    pinOnClick = false,
    unknownHeight = true,
    staticPanelMode = false,
    customHoverDelayMs = null
) {
    let timerToRemovePanel, timeoutToRevealPanel;
    const hoverIndicator = revealAfterDelay ? addAstrixToHoverButton(button) : undefined;
    const staticPanelVerticalShift = getStaticPanelVerticalShift();

    const panel = document.createElement('div');
    panel.className = 'hover-vertical-tooltip selecton-entity';
    panel.style.borderRadius = `${configs.useCustomStyle ? configs.borderRadius : 3}px`;
    panel.style.opacity = '0';
    panel.style.visibility = 'collapse';
    panel.style.width = 'max-content';
    panel.style.pointerEvents = 'none';
    panel.style.setProperty('--selecton-panel-shift-x', '0px');
    panel._shiftX = 0;
    panel._panelOnBottom = !!tooltipOnBottom;
    panel._isVisible = false;
    panel._isPinned = false;

    if (initialHtml) panel.innerHTML = initialHtml;

    if (tooltipOnBottom) {
        panel.style.top = staticPanelMode ? staticPanelVerticalShift : '125%';
        panel.style.bottom = 'unset';
    } else {
        panel.style.bottom = staticPanelMode ? staticPanelVerticalShift : '125%';
        panel.style.top = 'unset';
    }

    if (reverseOrder) {
        panel.style.left = '0px';
        panel.style.right = 'unset';
    } else {
        panel.style.right = '0px';
        panel.style.left = 'unset';
    }

    if (configs.addTooltipShadow) {
        panel.style.boxShadow = `0 2px 7px rgba(0,0,0,${configs.shadowOpacity})`;
    }

    const dxTransformValue = configs.verticalLayoutTooltip ? '2px' : (reverseOrder ? '-2px' : '2px');
    panel.style.setProperty('--selecton-panel-dx', dxTransformValue);

    function applyVisibleTransform() {
        const shift = panel._shiftX || 0;
        panel.style.setProperty('--selecton-panel-shift-x', `${Math.round(shift)}px`);
        panel.style.transform = `translate(calc(${dxTransformValue} + ${Math.round(shift)}px), 0px)`;
    }

    function applyHiddenTransform() {
        panel.style.transform = configs.verticalLayoutTooltip
            ? 'translate(-100%, 0)'
            : `translate(${dxTransformValue}, ${panel._panelOnBottom ? -12 : 12}px)`;
    }

    function reposition() {
        repositionHoverPanel(panel, button, staticPanelMode, applyVisibleTransform);
    }

    function revealNow(pin = false) {
        if (pin) {
            panel._isPinned = true;
            if (button) button.classList.add('highlighted-popup-button');
        }
        try {
            clearTimeout(timerToRemovePanel);
            clearTimeout(timeoutToRevealPanel);
        } catch (e) {}
        timerToRemovePanel = null;

        // Ensure parent button doesn't clip horizontally shifted panels
        if (button) {
            button.classList.remove('button-with-top-hover-panel', 'button-with-bottom-hover-panel');
            button.classList.add('higher-z-index');
        }

        revealHoverPanel(panel, dxTransformValue, applyVisibleTransform, reposition);
        if (revealAfterDelay) hideHoverIndicator(hoverIndicator);
        if (onHoverCallback) onHoverCallback();
    }

    function hideNow(force = false) {
        if (!force && panel._isPinned) return;
        panel._isPinned = false;
        if (button) {
            button.classList.remove('highlighted-popup-button');
            button.classList.remove('higher-z-index');
        }
        hideHoverPanel(panel, applyHiddenTransform);
        if (revealAfterDelay) showHoverIndicator(hoverIndicator);
    }

    function togglePin() {
        if (panel._isVisible && panel._isPinned) {
            hideNow(true);
        } else {
            revealNow(true);
        }
    }

    panel._reposition = reposition;
    panel._reveal = revealNow;
    panel._revealAndPin = () => revealNow(true);
    panel._hide = hideNow;
    panel._togglePin = togglePin;

    // Attach ResizeObserver so async translation/dictionary content auto-reclamps inside viewport
    if (typeof ResizeObserver !== 'undefined') {
        try {
            const ro = new ResizeObserver(() => {
                if (panel.isConnected && panel._isVisible) {
                    reposition();
                }
            });
            ro.observe(panel);
            panel._selectonResizeObserver = ro;
        } catch (e) {}
    }

    // Initial placement check after attach
    setTimeout(() => {
        if (!panel.isConnected) return;
        if (!configs.verticalLayoutTooltip) {
            if (tooltipOnBottom) {
                panel._panelOnBottom = true;
                movePanelToBottom(panel, button, staticPanelMode);
            } else if (button) {
                const btnRect = button.getBoundingClientRect();
                if (btnRect.top < 110) {
                    panel._panelOnBottom = true;
                    movePanelToBottom(panel, button, staticPanelMode);
                }
            }
        }
        if (!panel._isVisible) applyHiddenTransform();
    }, Math.min(configs.animationDuration, 60));

    if (staticPanelMode) {
        setTimeout(() => {
            if (!panel.isConnected) return;
            revealNow(true);
        }, Math.min(configs.animationDuration, 80));
    }

    if (button) {
        const delayToRevealOnHover = revealAfterDelay
            ? (customHoverDelayMs !== null && customHoverDelayMs !== undefined
                ? customHoverDelayMs
                : (configs.delayToRevealHoverPanels ?? 700))
            : 3;

        if (pinOnClick) {
            button.addEventListener('mousedown', (e) => {
                e.stopPropagation();
                panel._isPinned = !panel._isPinned;
                button.classList.toggle('highlighted-popup-button', panel._isPinned);
            });
        }

        button.addEventListener('mouseover', () => {
            try {
                clearTimeout(timerToRemovePanel);
                clearTimeout(timeoutToRevealPanel);
            } catch (e) {}
            timerToRemovePanel = null;

            timeoutToRevealPanel = setTimeout(() => {
                revealNow(false);
            }, delayToRevealOnHover);
        });

        button.addEventListener('mouseout', (e) => {
            if (panel._isPinned) return;
            if (e.relatedTarget && (button.contains(e.relatedTarget) || panel.contains(e.relatedTarget))) {
                return;
            }
            clearTimeout(timeoutToRevealPanel);
            timerToRemovePanel = setTimeout(() => {
                if (!panel || !panel.isConnected) return;
                hideNow(false);
            }, 180);
        });

        button.addEventListener('mousedown', () => {
            try {
                clearTimeout(timeoutToRevealPanel);
            } catch (e) {}
        });
    }

    return panel;
}

function movePanelToTop(panel, staticPanelMode = false) {
    panel.style.top = 'unset';
    panel.style.bottom = staticPanelMode ? getStaticPanelVerticalShift() : '125%';
    panel._panelOnBottom = false;
}

function movePanelToBottom(panel, button, staticPanelMode = false) {
    panel.style.bottom = 'unset';
    panel.style.top = staticPanelMode ? getStaticPanelVerticalShift() : '125%';
    panel._panelOnBottom = true;

    if (button) button.classList.add('higher-z-index');
    else if (panel.parentNode) panel.parentNode.classList.add('higher-z-index');
}

function checkHoverPanelToOverflowOnTop(panel, button, staticPanelMode = false) {
    try {
        if (panel.getBoundingClientRect().top < (SELECTON_EDGE_MARGIN || 8)) {
            movePanelToBottom(panel, button, staticPanelMode);
            return true;
        }
        return false;
    } catch (e) {
        return false;
    }
}

function repositionHoverPanel(panel, button, staticPanelMode = false, applyVisibleTransform = null) {
    if (!panel || !panel.isConnected) return;
    try {
        const margin = typeof SELECTON_EDGE_MARGIN === 'number' ? SELECTON_EDGE_MARGIN : 8;
        const { vw, vh } = typeof getViewportSize === 'function'
            ? getViewportSize()
            : { vw: window.innerWidth, vh: window.innerHeight };

        // Ensure panel stays within viewport width
        panel.style.maxWidth = `${Math.max(140, Math.min(460, vw - margin * 2))}px`;

        // Reset horizontal shift before measuring natural left/right edges
        const prevShift = panel._shiftX || 0;
        if (prevShift !== 0) {
            panel._shiftX = 0;
            if (applyVisibleTransform) applyVisibleTransform();
        }

        const rect = panel.getBoundingClientRect();
        const btnRect = button && button.isConnected ? button.getBoundingClientRect() : rect;

        // Vertical flip if clipped on top or bottom
        if (!configs.verticalLayoutTooltip) {
            const spaceAbove = Math.max(0, btnRect.top - margin - 8);
            const spaceBelow = Math.max(0, vh - btnRect.bottom - margin - 8);

            if (!panel._panelOnBottom && rect.top < margin && spaceBelow > spaceAbove) {
                movePanelToBottom(panel, button, staticPanelMode);
            } else if (panel._panelOnBottom && rect.bottom > vh - margin && spaceAbove > spaceBelow) {
                movePanelToTop(panel, staticPanelMode);
            }

            // Cap inner scrollable container height so tall dictionary/translation cards never clip
            const availH = panel._panelOnBottom ? spaceBelow : spaceAbove;
            const inner = panel.querySelector('.selecton-hover-panel-container');
            if (inner && availH > 60) {
                inner.style.maxHeight = `${Math.max(70, Math.min(360, availH - 28))}px`;
            }
        }

        // Re-measure after potential vertical flip / maxHeight update
        const finalRect = panel.getBoundingClientRect();
        let shiftX = 0;
        if (finalRect.left < margin) {
            shiftX = margin - finalRect.left;
        } else if (finalRect.right > vw - margin) {
            shiftX = (vw - margin) - finalRect.right;
        }

        // Guard against extreme viewport overflow on tiny windows
        if (finalRect.width + margin * 2 >= vw) {
            shiftX = margin - finalRect.left;
        }

        panel._shiftX = shiftX;
        if (applyVisibleTransform) {
            applyVisibleTransform();
        } else {
            const dxBase = panel.style.getPropertyValue('--selecton-panel-dx') || '0px';
            panel.style.setProperty('--selecton-panel-shift-x', `${Math.round(shiftX)}px`);
            panel.style.transform = `translate(calc(${dxBase} + ${Math.round(shiftX)}px), 0px)`;
        }
    } catch (e) {}
}

function checkHoverPanelHorizontalOverflow(panel) {
    repositionHoverPanel(panel, panel && panel.parentNode ? panel.parentNode : null, false, null);
}

function revealHoverPanel(panel, dxTransformValue, applyVisibleTransform, reposition) {
    if (panel._isVisible && panel.style.opacity === '1') {
        if (reposition) reposition();
        return;
    }
    panel._isVisible = true;
    panel.style.width = 'max-content';
    panel.style.visibility = 'visible';

    requestAnimationFrame(() => {
        if (!panel || !panel.isConnected || !panel._isVisible) return;
        panel.style.opacity = '1';
        if (applyVisibleTransform) applyVisibleTransform();
        else panel.style.transform = `translate(${dxTransformValue}, 0)`;

        if (reposition) {
            reposition();
            // Double-check after layout/fonts settle
            requestAnimationFrame(() => {
                if (panel && panel.isConnected && panel._isVisible) reposition();
            });
        }

        setTimeout(() => {
            if (!panel || !tooltipIsShown || !panel._isVisible) return;
            panel.style.pointerEvents = 'all';
        }, Math.min(configs.animationDuration, 120));
    });
}

function hideHoverPanel(panel, applyHiddenTransform) {
    panel._isVisible = false;
    if (applyHiddenTransform) applyHiddenTransform();
    panel.style.opacity = '0';
    panel.style.pointerEvents = 'none';

    setTimeout(() => {
        if (!panel || panel._isVisible) return;
        panel.style.width = '0';
        panel.style.visibility = 'collapse';
    }, Math.min(configs.animationDuration, 150));
}
