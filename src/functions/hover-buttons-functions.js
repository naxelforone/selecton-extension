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
    return configs.showInfoPanel ? 'calc(100% + 4px)' : 'calc(100% + 4px)';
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
    panel.style.borderRadius = `${configs.useCustomStyle ? configs.borderRadius : 10}px`;
    panel.style.opacity = '0';
    panel.style.visibility = 'collapse';
    panel.style.width = 'max-content';
    panel.style.pointerEvents = 'none';
    panel.style.transform = 'none';
    panel._reverseOrder = !!reverseOrder;
    panel._panelOnBottom = !!tooltipOnBottom;
    panel._isVisible = false;
    panel._isPinned = false;
    panel._repositioning = false;
    panel._lastMaxHeight = 0;

    if (initialHtml) panel.innerHTML = initialHtml;

    if (tooltipOnBottom) {
        panel.style.top = staticPanelMode ? staticPanelVerticalShift : 'calc(100% + 4px)';
        panel.style.bottom = 'unset';
        panel.classList.add('panel-on-bottom');
        panel.classList.remove('panel-on-top');
    } else {
        panel.style.bottom = staticPanelMode ? staticPanelVerticalShift : 'calc(100% + 4px)';
        panel.style.top = 'unset';
        panel.classList.add('panel-on-top');
        panel.classList.remove('panel-on-bottom');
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

    function reposition() {
        repositionHoverPanel(panel, button, staticPanelMode);
    }

    function revealNow(pin = false) {
        try {
            clearTimeout(timerToRemovePanel);
            clearTimeout(timeoutToRevealPanel);
        } catch (e) {}
        timerToRemovePanel = null;
        timeoutToRevealPanel = null;

        if (pin) {
            panel._isPinned = true;
            if (button) button.classList.add('highlighted-popup-button');
        }

        // If already visible, do NOT reset opacity/visibility or re-trigger onHoverCallback (prevents reload/flicker!)
        if (panel._isVisible) {
            if (revealAfterDelay) hideHoverIndicator(hoverIndicator);
            if (onHoverCallback) onHoverCallback();
            return;
        }

        // Ensure parent button doesn't clip horizontally shifted panels
        if (button) {
            button.classList.remove('button-with-top-hover-panel', 'button-with-bottom-hover-panel');
            button.classList.add('higher-z-index');
        }

        revealHoverPanel(panel, reposition);
        if (revealAfterDelay) hideHoverIndicator(hoverIndicator);
        if (onHoverCallback) onHoverCallback();
    }

    function hideNow(force = false) {
        try {
            clearTimeout(timerToRemovePanel);
            clearTimeout(timeoutToRevealPanel);
        } catch (e) {}
        timerToRemovePanel = null;
        timeoutToRevealPanel = null;

        if (!force && panel._isPinned) return;
        panel._isPinned = false;
        if (button) {
            button.classList.remove('highlighted-popup-button');
            button.classList.remove('higher-z-index');
        }
        hideHoverPanel(panel);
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

    // Prevent clicks/selections inside the popup from bubbling to any parent button or closing tooltip
    ['mousedown', 'mouseup', 'click'].forEach((evtName) => {
        panel.addEventListener(evtName, (e) => {
            e.stopPropagation();
        });
    });

    // Attach ResizeObserver so async translation/dictionary content stays cleanly clamped inside viewport
    if (typeof ResizeObserver !== 'undefined') {
        try {
            const ro = new ResizeObserver(() => {
                if (panel.isConnected && panel._isVisible && !panel._repositioning) {
                    reposition();
                }
            });
            ro.observe(panel);
            panel._selectonResizeObserver = ro;
        } catch (e) {}
    }

    // Initial vertical placement check after attach
    setTimeout(() => {
        if (!panel.isConnected) return;
        if (!configs.verticalLayoutTooltip) {
            if (tooltipOnBottom) {
                movePanelToBottom(panel, button, staticPanelMode);
            } else if (button) {
                const btnRect = button.getBoundingClientRect();
                if (btnRect.top < 110) {
                    movePanelToBottom(panel, button, staticPanelMode);
                }
            }
        }
    }, 20);

    if (staticPanelMode) {
        setTimeout(() => {
            if (!panel.isConnected) return;
            revealNow(true);
        }, 40);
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

        // Use mouseenter / mouseleave (do NOT bubble from children inside panel!)
        button.addEventListener('mouseenter', () => {
            try {
                clearTimeout(timerToRemovePanel);
                clearTimeout(timeoutToRevealPanel);
            } catch (e) {}
            timerToRemovePanel = null;

            if (panel._isVisible) return;

            timeoutToRevealPanel = setTimeout(() => {
                revealNow(false);
            }, delayToRevealOnHover);
        });

        button.addEventListener('mouseleave', () => {
            try {
                clearTimeout(timeoutToRevealPanel);
            } catch (e) {}
            timeoutToRevealPanel = null;

            if (panel._isPinned) return;

            timerToRemovePanel = setTimeout(() => {
                if (!panel || !panel.isConnected) return;
                hideNow(false);
            }, 180);
        });

        button.addEventListener('mousedown', () => {
            try {
                clearTimeout(timeoutToRevealPanel);
            } catch (e) {}
            timeoutToRevealPanel = null;
        });
    }

    return panel;
}

function movePanelToTop(panel, staticPanelMode = false) {
    panel.style.top = 'unset';
    panel.style.bottom = staticPanelMode ? getStaticPanelVerticalShift() : 'calc(100% + 4px)';
    panel._panelOnBottom = false;
    panel.classList.add('panel-on-top');
    panel.classList.remove('panel-on-bottom');
}

function movePanelToBottom(panel, button, staticPanelMode = false) {
    panel.style.bottom = 'unset';
    panel.style.top = staticPanelMode ? getStaticPanelVerticalShift() : 'calc(100% + 4px)';
    panel._panelOnBottom = true;
    panel.classList.add('panel-on-bottom');
    panel.classList.remove('panel-on-top');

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

function repositionHoverPanel(panel, button, staticPanelMode = false) {
    if (!panel || !panel.isConnected || panel._repositioning) return;
    panel._repositioning = true;

    try {
        const margin = typeof SELECTON_EDGE_MARGIN === 'number' ? SELECTON_EDGE_MARGIN : 8;
        const { vw, vh } = typeof getViewportSize === 'function'
            ? getViewportSize()
            : { vw: window.innerWidth, vh: window.innerHeight };

        const maxAllowedW = Math.max(140, Math.min(460, vw - margin * 2));
        panel.style.maxWidth = `${maxAllowedW}px`;

        const btnRect = button && button.isConnected
            ? button.getBoundingClientRect()
            : panel.getBoundingClientRect();

        if (!configs.verticalLayoutTooltip) {
            const spaceAbove = Math.max(0, btnRect.top - margin - 6);
            const spaceBelow = Math.max(0, vh - btnRect.bottom - margin - 6);
            const panelHeight = panel.offsetHeight || 0;

            if (!panel._panelOnBottom && panelHeight > spaceAbove && spaceBelow > spaceAbove) {
                movePanelToBottom(panel, button, staticPanelMode);
            } else if (panel._panelOnBottom && panelHeight > spaceBelow && spaceAbove > spaceBelow) {
                movePanelToTop(panel, staticPanelMode);
            }

            // Cap inner scrollable container height (only update if changed by > 2px to avoid ResizeObserver thrashing)
            const availH = panel._panelOnBottom ? spaceBelow : spaceAbove;
            const inner = panel.querySelector('.selecton-hover-panel-container');
            if (inner && availH > 60) {
                const newMaxH = Math.round(Math.max(70, Math.min(360, availH - 30)));
                if (Math.abs((panel._lastMaxHeight || 0) - newMaxH) > 2) {
                    panel._lastMaxHeight = newMaxH;
                    inner.style.maxHeight = `${newMaxH}px`;
                }
            }

            // Pure mathematical horizontal clamping via button-local `left` (zero transform transition lag!)
            const panelWidth = Math.min(maxAllowedW, panel.offsetWidth || maxAllowedW);
            let targetLeft = panel._reverseOrder ? btnRect.left : (btnRect.right - panelWidth);

            if (targetLeft + panelWidth > vw - margin) {
                targetLeft = vw - margin - panelWidth;
            }
            if (targetLeft < margin) {
                targetLeft = margin;
            }

            panel.style.right = 'unset';
            panel.style.left = `${Math.round(targetLeft - btnRect.left)}px`;
            panel.style.transform = 'none';
        }
    } catch (e) {
        // Non-fatal
    } finally {
        panel._repositioning = false;
    }
}

function checkHoverPanelHorizontalOverflow(panel) {
    repositionHoverPanel(panel, panel && panel.parentNode ? panel.parentNode : null, false);
}

function revealHoverPanel(panel, reposition) {
    panel._isVisible = true;
    panel.style.width = 'max-content';
    panel.style.visibility = 'visible';
    panel.style.transform = 'none';

    // Clamp mathematically BEFORE painting visible opacity to prevent any jump/cutoff flash
    if (reposition) reposition();

    requestAnimationFrame(() => {
        if (!panel || !panel.isConnected || !panel._isVisible) return;
        if (reposition) reposition();
        panel.style.opacity = '1';
        panel.style.pointerEvents = 'all';
    });
}

function hideHoverPanel(panel) {
    panel._isVisible = false;
    panel.style.opacity = '0';
    panel.style.pointerEvents = 'none';

    setTimeout(() => {
        if (!panel || panel._isVisible) return;
        panel.style.width = '0';
        panel.style.visibility = 'collapse';
    }, Math.min(configs.animationDuration, 140));
}
