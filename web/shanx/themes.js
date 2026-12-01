"use strict";
/**
 * ShanX themes (reusable, presentation-only component).
 *
 * A theme is a value of <html data-theme="…"> plus CSS variables and optional decorative CSS in
 * shanx-themes.css, and optional wording overrides for elements marked data-theme-label="key".
 * Switching changes only attributes, CSS and those labels: no page reload, no re-rendering of
 * application state, so drafts, conversation, audio and recognition sessions are untouched.
 *
 * API: ShanX.createThemes({ storageKey, themes, fallback }) → {
 *   current(), apply(id) (invalid → fallback), list(), word(key, normalText), onChange(fn) }
 * themes = { id: { label, words: { key: text } } }. The fallback theme must have no overrides.
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  ShanX.createThemes = function ({ storageKey = "shanx-theme-v1", themes, fallback = "classic" }) {
    const listeners = new Set();
    let cur = fallback;
    const valid = (id) => typeof id === "string" && Object.prototype.hasOwnProperty.call(themes, id);
    function relabel() {
      const words = themes[cur].words || {};
      document.querySelectorAll("[data-theme-label]").forEach(n => {
        if (!n.dataset.labelNormal) n.dataset.labelNormal = n.textContent;
        const k = n.dataset.themeLabel;
        n.textContent = words[k] || n.dataset.labelNormal;
      });
    }
    function apply(id, persist = true) {
      cur = valid(id) ? id : fallback;
      document.documentElement.dataset.theme = cur;
      relabel();
      if (persist) { try { root.localStorage?.setItem(storageKey, cur); } catch {} }
      listeners.forEach(fn => { try { fn(cur); } catch {} });
      return cur;
    }
    let saved = null; try { saved = root.localStorage?.getItem(storageKey); } catch {}
    apply(saved, false);
    return { current: () => cur, apply, list: () => Object.entries(themes).map(([id, t]) => ({ id, label: t.label })),
             word: (key, normal) => (themes[cur].words || {})[key] || normal,
             onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  };
})(window);
