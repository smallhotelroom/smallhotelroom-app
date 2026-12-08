/**
 * @file src/shared/useHorizontalSwipe.js
 * @version 1.0.0
 * Touch hook for horizontal left/right swipe navigation.
 * Guards against Android edge-back gestures, vertical scrolling, multi-touch,
 * and interactive/horizontally-scrollable elements.
 */
import { useRef } from 'react';

export const __version__ = '1.0.0';

function isIgnoredTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (target.closest('input, textarea, select, [data-no-swipe="true"]')) {
        return true;
    }
    // Walk up to check if the touch started inside a horizontally scrollable container
    let el = target;
    while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 4) {
            const style = window.getComputedStyle(el);
            if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
                return true;
            }
        }
        el = el.parentElement;
    }
    return false;
}

export default function useHorizontalSwipe({
    onSwipeLeft,
    onSwipeRight,
    minDistance = 65,
    edgeMargin = 28,
    enabled = true,
} = {}) {
    const touchRef = useRef(null);

    const onTouchStart = (e) => {
        if (!enabled || !e.touches || e.touches.length !== 1) {
            touchRef.current = null;
            return;
        }
        const touch = e.touches[0];
        const vw = window.innerWidth || 0;
        if (touch.clientX < edgeMargin || (vw > 0 && touch.clientX > vw - edgeMargin)) {
            touchRef.current = null;
            return;
        }
        if (isIgnoredTarget(e.target)) {
            touchRef.current = null;
            return;
        }
        touchRef.current = {
            startX: touch.clientX,
            startY: touch.clientY,
            startTime: Date.now(),
        };
    };

    const onTouchEnd = (e) => {
        const start = touchRef.current;
        touchRef.current = null;
        if (!enabled || !start || !e.changedTouches || e.changedTouches.length === 0) {
            return;
        }
        const touch = e.changedTouches[0];
        const dx = touch.clientX - start.startX;
        const dy = touch.clientY - start.startY;
        const elapsed = Date.now() - start.startTime;

        // Reject slow drags (> 800ms), short movements, or mostly vertical scrolls
        if (elapsed > 800) return;
        if (Math.abs(dx) < minDistance) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.5) return;

        if (dx < 0 && typeof onSwipeLeft === 'function') {
            onSwipeLeft();
        } else if (dx > 0 && typeof onSwipeRight === 'function') {
            onSwipeRight();
        }
    };

    const onTouchCancel = () => {
        touchRef.current = null;
    };

    return { onTouchStart, onTouchEnd, onTouchCancel };
}
