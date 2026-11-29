const ZH = {
  title: '界面缩放',
  hint: 'Ctrl+= 放大 · Ctrl+- 缩小 · Ctrl+0 还原 · Ctrl+滚轮也可缩放',
  level: '缩放 {percent}%',
};

const EN = {
  title: 'Display zoom',
  hint: 'Ctrl+= in · Ctrl+- out · Ctrl+0 reset · Ctrl+wheel also works',
  level: 'Zoom {percent}%',
};

window.__ModuleLoader__.load({
  id: 'dsh-ui-zoom',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Zoom ladder mirroring a browser's own steps, so the keys feel native. */
    const STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
    const DEFAULT_ZOOM = 1;
    const STORE_KEY = 'dsh-ui-zoom:factor';
    const LABEL_MS = 1400;
    /** Attribute carrying the active factor, read by the injected stylesheet. */
    const ATTR = 'data-dsh-ui-zoom';
    const STYLE_ID = 'dsh-ui-zoom-style';
    /** Marks a box the fixer rewrote, so a re-scan never stacks on its own work. */
    const FIX_ATTR = 'data-dsh-ui-zoom-fix';
    /** Sub-pixel slack when comparing a rendered box against the viewport. */
    const TOLERANCE = 1.5;
    /** Debounce for mutation-driven rescans: streaming output mutates constantly. */
    const SCAN_DELAY_MS = 120;

    function clamp(factor) {
      if (!Number.isFinite(factor)) return DEFAULT_ZOOM;
      return Math.min(STEPS[STEPS.length - 1], Math.max(STEPS[0], factor));
    }

    /** Nearest ladder step strictly beyond `factor` in the given direction. */
    function stepFrom(factor, direction) {
      const current = clamp(factor);
      if (direction > 0) {
        for (const step of STEPS) if (step > current + 1e-6) return step;
        return STEPS[STEPS.length - 1];
      }
      for (let i = STEPS.length - 1; i >= 0; i -= 1) if (STEPS[i] < current - 1e-6) return STEPS[i];
      return STEPS[0];
    }

    function readStored() {
      try {
        const raw = window.localStorage.getItem(STORE_KEY);
        if (raw === null) return DEFAULT_ZOOM;
        return clamp(Number.parseFloat(raw));
      } catch {
        return DEFAULT_ZOOM;
      }
    }

    function writeStored(factor) {
      try {
        window.localStorage.setItem(STORE_KEY, String(factor));
      } catch {
        /* private mode or quota refusal: the in-memory factor still applies */
      }
    }

    /**
     * The injected stylesheet, deliberately two narrow groups.
     *
     * 1. `html`/`body` stop scrolling. `zoom` is a layout-time multiplier, so a
     *    scaled page can end up with a scrollable area larger than the window
     *    (measured: 1182×704 viewport → 1773×1071 scroll box at 150%). A
     *    scrollable body lets the user drag the whole shell around and, worse,
     *    lets a stray `scrollIntoView` from plugin content shift the frame so
     *    the controls near an edge can never be reached again. `clip` instead
     *    of `hidden` keeps the box from becoming a programmatic scroller.
     *
     * 2. The right-side panel host is undone by exactly one level. The host is
     *    `body > [data-dsh-better-sidebar] > [data-dsh-panel-host]`, and BOTH
     *    carry `height: 100dvh`, so both would otherwise render a factor too
     *    tall and push their own controls below the fold. Only the inner layer
     *    is undone: cancelling both levels multiplies to `1/f` — the sidebar
     *    shrank when zooming in — and it also feeds the host's own geometry
     *    self-check (`dsh-better-sidebar` multiplies the computed `zoom` of
     *    every ancestor and compares it with `innerHeight`); a solo `1/f`
     *    makes that check exact, so its per-frame degraded-mode sync never
     *    starts.
     *
     * 3. …but an undone host would leave the sidebar the one surface that
     *    ignores the zoom. Its direct children (the panels) are re-zoomed, and
     *    that is enough: a panel's own box keeps the host's height while its
     *    authored width and every descendant length scale (measured 320×704 →
     *    480×704 at 150%), so panels stay full-height and their bottom-anchored
     *    controls stay on screen.
     */
    function zoomStyle(factor) {
      const inverse = 1 / factor;
      return `html[${ATTR}],
body[${ATTR}] {
  overflow: clip;
}

body[${ATTR}] [data-dsh-panel-host] {
  zoom: ${inverse} !important;
}

body[${ATTR}] [data-dsh-panel-host] > * {
  zoom: ${factor} !important;
}

/*
 * Overlay surfaces that DSH portals to <body> escape the zoomed subtree, but
 * their geometry was computed inside it — so each lands in the wrong place.
 * Measured in Chromium 1182×704 (zoomlab/mv):
 *   - a right-click menu is a 0×0 fixed span planted at event.clientX/Y with
 *     anchor-name, and the panel anchors to it; under body zoom the span
 *     renders at clientX × factor (750,450 instead of 500,300 at 150%),
 *     dragging the menu off toward the bottom-right. Counter-zooming the span
 *     puts the anchor back at the pointer (500,300 at every factor).
 *   - the menu panel and the tooltip bubble read as factor × oversized if left
 *     at the body zoom (151×41 vs the authored 100×27 at 150%), so they are
 *     counter-zoomed too. Their position stays correct either way: the panel
 *     tracks its anchor, and the tooltip's inline left/top came from
 *     getBoundingClientRect() — already-screen pixels.
 * The root span of an anchorRef menu also matches the span rule — harmless:
 * without an inline "position: fixed" it is a 0-area inline-flex, so zooming
 * it moves nothing (measured: its panel stayed put).
 *
 * The two panel rules are scoped to DIRECT children of body: that is exactly
 * the set DSH portals there, and it is what keeps an inline surface — a menu
 * or tooltip that stays inside the sidebar — from being counter-zoomed on top
 * of the panel's own re-zoom. Measured at 150%: an inline menu inside the
 * panel reads 212×122 (correct) with the child combinator, but 142×82 (back
 * at 1×, i.e. it stops scaling) with a descendant selector.
 */
body[${ATTR}] span[style*="anchor-name"][style*="position: fixed"] {
  zoom: ${inverse} !important;
}

body[${ATTR}] > [data-menu-material] {
  zoom: ${inverse} !important;
}

body[${ATTR}] > [role="tooltip"] {
  zoom: ${inverse} !important;
}`;
    }

    function ensureZoomStyle(doc, factor) {
      let tag = doc.getElementById(STYLE_ID);
      if (tag === null) {
        tag = doc.createElement('style');
        tag.id = STYLE_ID;
        if (doc.head === null || doc.head === undefined) return;
        doc.head.appendChild(tag);
      }
      tag.textContent = zoomStyle(factor);
    }

    function removeZoomStyle(doc) {
      const tag = doc.getElementById(STYLE_ID);
      if (tag === null || tag === undefined) return;
      // `remove()` is standard on Element; the parent fallback keeps a shell
      // that hands back a bare node object from leaving a stale stylesheet.
      if (typeof tag.remove === 'function') tag.remove();
      else if (tag.parentNode && typeof tag.parentNode.removeChild === 'function') {
        tag.parentNode.removeChild(tag);
      }
    }

    /**
     * Undo the `vh`/`vw` damage that `zoom` cannot reach.
     *
     * Measured in Chromium (1182×704 viewport, `body{zoom:1.5}`):
     *   - percentage chains stay correct — `body`/`#root` still render 1182×704;
     *   - `100vh`/`100dvh`/`100vw` are resolved against the UNSCALED viewport,
     *     so such a box renders `1.5 ×` its intended size (704 → 1056 tall);
     *   - `position: fixed; inset: 0` without an explicit height keeps the
     *     authored size, so only the unit-sized boxes overflow.
     * That makes the fix surgical: a box whose rendered size is exactly the
     * viewport × factor IS a `100vh`/`100vw` box, and rewriting that one
     * declaration with a divided length puts it back on screen. Popovers that
     * only cap themselves (`max-height: calc(100vh - 24px)`) are caught by the
     * second rule, which clamps any fixed surface that hangs off the bottom.
     *
     * Everything inside the panel host is skipped: that subtree is already
     * back at 1:1 by the stylesheet, so its boxes are authored-sized and must
     * not be rewritten a second time.
     */
    function createViewportFixer(doc) {
      /** el → the inline declarations we replaced, for an exact restore. */
      const patched = new Map();

      const restore = (el, previous) => {
        for (const [prop, value] of Object.entries(previous)) {
          if (value === '') el.style.removeProperty(prop);
          else el.style.setProperty(prop, value);
        }
        if (typeof el.removeAttribute === 'function') el.removeAttribute(FIX_ATTR);
      };

      const revert = () => {
        for (const [el, previous] of patched) restore(el, previous);
        patched.clear();
      };

      const rewrite = (el, factor) => {
        const previous = {
          height: el.style.getPropertyValue('height'),
          width: el.style.getPropertyValue('width'),
          'max-height': el.style.getPropertyValue('max-height'),
        };
        let changed = false;
        const { vh, vw } = measure(doc);
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);

        const isFullHeight = Math.abs(rect.height - vh * factor) <= TOLERANCE;
        const isFullWidth = Math.abs(rect.width - vw * factor) <= TOLERANCE;

        if (isFullHeight && rect.bottom > vh + TOLERANCE) {
          el.style.setProperty('height', `calc(100vh / ${factor})`, 'important');
          changed = true;
        }
        if (isFullWidth && rect.right > vw + TOLERANCE) {
          el.style.setProperty('width', `calc(100vw / ${factor})`, 'important');
          changed = true;
        }
        if (!changed && style.maxHeight !== 'none') {
          // Any surface that caps itself against the viewport (`max-height:
          // calc(100vh - Npx)` — menus, dialog cards, scroll panes) grows by the
          // factor too, so its far edge leaves the window. Re-express the cap in
          // the element's own pixels: a length of `L` renders as `L × factor`, so
          // dividing by the factor restores the authored fit.
          if (rect.top < -TOLERANCE) {
            // Anchored to the bottom edge: it grows UPWARD, so the space that
            // actually exists is the gap below its own bottom edge.
            const bottomGap = Math.max(0, vh - Math.min(rect.bottom, vh));
            el.style.setProperty('max-height', `calc((100vh - ${Math.round(bottomGap)}px) / ${factor})`, 'important');
            changed = true;
          } else if (rect.bottom > vh + TOLERANCE) {
            // Pushed past the bottom edge: keep only the room above its top.
            const topGap = Math.max(0, Math.round(rect.top));
            el.style.setProperty('max-height', `calc((100vh - ${topGap}px) / ${factor})`, 'important');
            changed = true;
          }
        }
        if (!changed) return false;
        patched.set(el, previous);
        if (typeof el.setAttribute === 'function') el.setAttribute(FIX_ATTR, '');
        return true;
      };

      /**
       * True for a surface whose own zoom is already 1/f (see zoomStyle): the
       * portal anchor span, and the menu panel / tooltip bubble DSH appends
       * directly to body. Inline surfaces are excluded — they live inside the
       * zoomed subtree, so their vh units still need the fixer.
       */
      const isCounterZoomed = (el) => {
        if (typeof el.closest !== 'function') return false;
        const overlay = el.closest(
          '[data-menu-material], [role="tooltip"], span[style*="anchor-name"][style*="position: fixed"]',
        );
        if (overlay === null) return false;
        if (overlay.matches('span[style*="anchor-name"][style*="position: fixed"]')) return true;
        return overlay.parentElement === doc.body;
      };

      /** Collect overflow candidates from `root`, outermost first. */
      const scan = (root, factor) => {
        if (root === null || root === undefined) return 0;
        const { vh, vw } = measure(doc);
        const candidates = [];
        for (const el of root.querySelectorAll('*')) {
          if (el === doc.body || el === doc.documentElement) continue;
          // The panel host subtree is already at 1:1 and never overflows.
          if (typeof el.closest === 'function' && el.closest('[data-dsh-panel-host]') !== null) continue;
          // Overlays counter-zoomed by zoomStyle already resolve their own vh
          // units against the viewport (inside a 1/f box, 100vh renders as
          // viewport px again), so rewriting them here would divide twice.
          if (isCounterZoomed(el)) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 && rect.height <= 0) continue;
          // All four edges: a capped surface anchored to the bottom edge grows
          // upward, so it can sit entirely above the viewport (measured top
          // -340 at 150%) while its bottom edge still looks in bounds.
          if (
            rect.bottom <= vh + TOLERANCE &&
            rect.right <= vw + TOLERANCE &&
            rect.top >= -TOLERANCE &&
            rect.left >= -TOLERANCE
          ) continue;
          candidates.push(el);
        }
        let count = 0;
        for (const el of candidates) {
          // An ancestor that was just rewritten already carries the fix; the
          // descendant's box will follow it, so leave it alone.
          if (typeof el.closest === 'function' && el.closest(`[${FIX_ATTR}]`) !== null) continue;
          if (rewrite(el, factor)) count += 1;
        }
        return count;
      };

      return { scan, revert };
    }

    function measure(doc) {
      const root = doc.documentElement;
      const vh = (root && root.clientHeight) || window.innerHeight || 0;
      const vw = (root && root.clientWidth) || window.innerWidth || 0;
      return { vh, vw };
    }

    /**
     * Body zoom multiplies every px-based layout, which is the whole point:
     * this ecosystem ships 0 rem and thousands of px, so a root font-size
     * change would move nothing.
     */
    function applyZoom(doc, factor, fixer) {
      const body = doc.body;
      if (!body || !body.style) return;
      if (typeof body.style.setProperty !== 'function') return;
      if (Math.abs(factor - 1) < 1e-6) {
        body.style.removeProperty('zoom');
        if (typeof body.removeAttribute === 'function') body.removeAttribute(ATTR);
        doc.documentElement.removeAttribute?.(ATTR);
        removeZoomStyle(doc);
        fixer?.revert();
        return;
      }
      body.style.setProperty('zoom', String(factor));
      body.setAttribute(ATTR, String(factor));
      doc.documentElement.setAttribute(ATTR, String(factor));
      ensureZoomStyle(doc, factor);
      // Previous rewrites were computed for the old factor; leaving them in
      // place would keep a box at `100vh / 1.5` after the user moved to 2×.
      fixer?.revert();
      fixer?.scan(doc.body, factor);
    }

    function translate(localeApi, key, percent) {
      let dict = ZH;
      try {
        const id = localeApi?.getLocale?.()?.id;
        if (id === 'en' || id === 'en-US') dict = EN;
      } catch {
        /* an unavailable locale service falls back to Chinese */
      }
      const raw = dict[key] ?? ZH[key] ?? key;
      return percent === undefined ? raw : raw.replace('{percent}', String(percent));
    }

    /** A transient, non-interactive readout placed over the whole frame. */
    function ZoomBadge(props) {
      if (!props.visible) return null;
      return h('div', {
        style: {
          position: 'fixed',
          right: '18px',
          bottom: '18px',
          zIndex: 2147483000,
          padding: '6px 13px',
          borderRadius: '999px',
          background: 'rgba(24,24,27,0.88)',
          color: '#f4f4f5',
          font: '600 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
          letterSpacing: '0.02em',
          boxShadow: '0 6px 20px rgba(0,0,0,0.28)',
          pointerEvents: 'none',
          whiteSpace: 'nowrap',
          // The badge reports the factor, so it must not also be scaled by it.
          zoom: 1 / props.factor,
        },
        'aria-live': 'polite',
        role: 'status',
      }, translate(props.localeApi, 'level', props.percent));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        let factor = readStored();
        const fixer = createViewportFixer(document);
        // Apply before the first component mounts so the initial paint already
        // uses the stored factor instead of flashing at 100%.
        applyZoom(document, factor, fixer);

        const listeners = [];
        let hideTimer = null;
        let scanTimer = null;
        let observer = null;
        let publish = () => {};

        /**
         * Content that mounts after the zoom was applied (a plugin page opened
         * later, a dialog, a lazily rendered layer) needs the same treatment,
         * and streaming output mutates the tree constantly — so rescan only
         * the added subtrees instead of the whole document.
         */
        const observe = () => {
          if (typeof window.MutationObserver !== 'function') return;
          /** Subtrees added since the last flush; later records join the batch. */
          const pending = [];
          observer = new window.MutationObserver((records) => {
            if (Math.abs(factor - 1) < 1e-6) return;
            for (const record of records) {
              for (const node of record.addedNodes) {
                if (node.nodeType === 1 && node !== document.body) pending.push(node);
              }
            }
            if (pending.length === 0) return;
            if (scanTimer !== null) return;
            scanTimer = window.setTimeout(() => {
              scanTimer = null;
              const roots = pending.splice(0, pending.length);
              if (Math.abs(factor - 1) < 1e-6) return;
              for (const root of roots) {
                if (!root.isConnected) continue;
                fixer.scan(root, factor);
              }
            }, SCAN_DELAY_MS);
          });
          observer.observe(document.body, { childList: true, subtree: true });
        };
        observe();

        const onResize = () => {
          if (Math.abs(factor - 1) < 1e-6) return;
          fixer.revert();
          fixer.scan(document.body, factor);
        };
        window.addEventListener('resize', onResize);
        listeners.push(() => window.removeEventListener('resize', onResize));

        const show = (next) => {
          factor = clamp(next);
          applyZoom(document, factor, fixer);
          writeStored(factor);
          publish({ percent: Math.round(factor * 100), visible: true, factor });
          if (hideTimer !== null) window.clearTimeout(hideTimer);
          hideTimer = window.setTimeout(() => {
            hideTimer = null;
            publish((prev) => ({ ...prev, visible: false }));
          }, LABEL_MS);
        };

        const onKeyDown = (event) => {
          if (!event.ctrlKey || event.altKey || event.metaKey) return;
          const key = event.key;
          let handled = true;
          if (key === '0' || key === ')') show(DEFAULT_ZOOM);
          else if (key === '=' || key === '+') show(stepFrom(factor, 1));
          else if (key === '-' || key === '_') show(stepFrom(factor, -1));
          else handled = false;
          if (!handled) return;
          event.preventDefault();
          event.stopPropagation();
        };

        /** Ctrl+wheel: capture phase, non-passive so preventDefault is allowed. */
        const onWheel = (event) => {
          if (!event.ctrlKey || event.altKey || event.metaKey) return;
          if (event.deltaY === 0) return;
          event.preventDefault();
          event.stopPropagation();
          show(stepFrom(factor, event.deltaY < 0 ? 1 : -1));
        };

        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('wheel', onWheel, { capture: true, passive: false });
        listeners.push(() => window.removeEventListener('keydown', onKeyDown, true));
        listeners.push(() => window.removeEventListener('wheel', onWheel, { capture: true }));

        ctx.effect(() => () => {
          for (const dispose of listeners) {
            try { dispose(); } catch { /* a partly removed listener is harmless */ }
          }
          if (observer !== null) observer.disconnect();
          if (hideTimer !== null) window.clearTimeout(hideTimer);
          if (scanTimer !== null) window.clearTimeout(scanTimer);
          // Leave the page at the factor the user chose: the body style is a
          // view preference, not plugin-owned state.
        });

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-ui-zoom-badge',
          order: 9000,
          label: () => translate(ctx.locale, 'title'),
        }, () => {
          const [view, set] = React.useState({
            percent: Math.round(factor * 100),
            visible: false,
            factor,
          });
          publish = set;
          return h(ZoomBadge, {
            percent: view.percent,
            visible: view.visible,
            factor: view.factor,
            localeApi: ctx.locale,
          });
        }));
      },
    };
  },
});
