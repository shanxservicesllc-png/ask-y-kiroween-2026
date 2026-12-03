"use strict";
/**
 * ShanX voice selection and preferences (reusable component).
 *
 * Lists only voices the browser actually reports (speechSynthesis.getVoices()). Nothing is
 * downloaded. Voices with localService === false are spoken by an online service (the text is
 * sent to it); they are labelled "online" and are never chosen automatically.
 * Automatic choice, when the user hasn't picked one: a voice the browser marks local
 * (localService === true), preferring the page language and Natural/Neural names. If no local voice
 * is listed (empty or still loading, or online-only), there is NO automatic voice: resolve() says why,
 * and the playback component then refuses to speak rather than letting the browser pick a default,
 * which could be an online service. An online voice is used only when the user explicitly picks it.
 * A saved voice that is no longer available is reported (unavailable) and the automatic choice is used.
 *
 * API: ShanX.createVoices({ storageKey, allow? }) → {
 *   list() → [{ name, lang, local, natural, isDefault }], current() → SpeechSynthesisVoice|null,
 *   resolve() → { voice, explicit, online } | { voice: null, reason: "loading"|"online_only"|"none"|"none_allowed" },
 *   prefs() → { voice, rate, pitch }, setPrefs(partial), unavailable() → saved name or "",
 *   onChange(fn) → unsubscribe }
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  const NATURAL = /natural|neural|premium|enhanced/i;
  /*
   * Optional `allow(voice) → boolean` limits every list, automatic choice and saved choice to the
   * voices it accepts (an app can offer one voice family only). A rejected voice is never used,
   * not even as a fallback; when the browser offers voices but none are allowed, resolve() reports
   * reason "none_allowed". Without `allow`, behaviour is unchanged.
   */
  ShanX.createVoices = function ({ storageKey = "shanx-voice-prefs-v1", allow = null } = {}) {
    const synth = root.speechSynthesis;
    const listeners = new Set();
    const read = () => { try { return JSON.parse(root.localStorage?.getItem(storageKey) || "{}") || {}; } catch { return {}; } };
    const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
    function prefs() {
      const p = read();
      return { voice: typeof p.voice === "string" ? p.voice : "", rate: clamp(p.rate, 0.5, 2, 1), pitch: clamp(p.pitch, 0.5, 1.5, 1) };
    }
    function setPrefs(part) {
      const p = { ...prefs(), ...part };
      try { root.localStorage?.setItem(storageKey, JSON.stringify(p)); } catch {}
      listeners.forEach(fn => { try { fn(); } catch {} });
      return prefs();
    }
    const every = () => { try { return synth?.getVoices?.() || []; } catch { return []; } };
    const ok = v => { if (typeof allow !== "function") return true; try { return !!allow(v); } catch { return false; } };
    const raw = () => every().filter(ok);
    function list() {
      return raw().map(v => ({ name: v.name, lang: v.lang, local: isLocal(v), natural: NATURAL.test(v.name), isDefault: !!v.default }));
    }
    // A voice counts as local only when the browser says so explicitly (localService === true).
    const isLocal = v => !!v && v.localService === true;
    function auto() {
      const vs = raw(); const lang = String(root.navigator?.language || "en-US").toLowerCase();
      const same = v => String(v.lang || "").toLowerCase().startsWith(lang.slice(0, 2));
      const local = vs.filter(isLocal);
      return local.find(v => same(v) && NATURAL.test(v.name)) || local.find(v => same(v) && String(v.lang).toLowerCase() === lang)
          || local.find(same) || local.find(v => v.default) || local[0] || null;
    }
    function current() {
      const want = prefs().voice;
      if (want) { const v = raw().find(x => x.name === want); if (v) return v; }   // explicit choice, even online
      return auto();
    }
    /**
     * The voice to speak with, or why there is none. Never returns "use the browser default":
     * { voice, explicit, online } or { voice: null, reason: "loading" | "online_only" | "none" | "none_allowed" }.
     */
    function resolve() {
      const vs = raw(), want = prefs().voice;
      const chosen = want ? vs.find(x => x.name === want) : null;
      if (chosen) return { voice: chosen, explicit: true, online: !isLocal(chosen) };
      const a = auto();
      if (a) return { voice: a, explicit: false, online: false };
      if (!vs.length && every().length) return { voice: null, reason: "none_allowed" };
      return { voice: null, reason: !vs.length ? "loading" : vs.some(v => v.localService !== true) ? "online_only" : "none" };
    }
    function unavailable() {
      const want = prefs().voice, vs = raw();
      return want && every().length && !vs.some(v => v.name === want) ? want : "";
    }
    try { synth?.addEventListener?.("voiceschanged", () => listeners.forEach(fn => { try { fn(); } catch {} })); } catch {}
    return { list, current, resolve, prefs, setPrefs, unavailable, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  };
})(window);
