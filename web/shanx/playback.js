"use strict";
/**
 * ShanX audio playback controller (reusable component).
 *
 * One playback session at a time. A new session always ends the previous one first, and every
 * callback is checked against the session (and, for speech, the utterance) that created it, so a
 * late callback from an earlier session can never change, restart or end the current one.
 *
 * Providers (chosen per item):
 *  - "media":  item.audioUrl → HTMLAudioElement. Position, duration, seeking and speed come from
 *              the element itself (currentTime, duration, seekable, playbackRate). Nothing estimated.
 *  - "speech": item.text → browser SpeechSynthesis. The text is split into ordered parts (sentences,
 *              then clauses or words for very long sentences), so there is no length limit and
 *              nothing is cut off. SpeechSynthesis has no time timeline: position is reported as
 *              part N of M (timeline: "parts"), seeking moves between parts, and no times are shown.
 *              Speed and pitch changes apply from the start of the current part.
 *
 * Voice rule: every utterance gets an explicitly resolved voice (voices.resolve()): a voice the
 * browser marks local, or one the user explicitly chose. If none can be resolved (empty or loading
 * inventory, online-only list), nothing is passed to speechSynthesis, because an utterance without a
 * voice lets the browser pick its default, which may be online. The session ends with a plain
 * message instead. Nothing is faked.
 *
 * States published on the shared bus: "speaking" only after the engine reports that playback
 * actually started (utterance onstart / media "playing"); "paused"; "idle" when it ends. Playback
 * never overwrites an active recognition state.
 *
 * API: ShanX.createPlayback({ bus, voices }) → {
 *   toggle(item)  same item: play → pause → resume → pause …; different item: stop old, start new
 *   play(item), pause(), resume(), stop()          stop() = end and dismiss (the player's X)
 *   seek(value)   media: seconds; speech: part index
 *   skip(dir)     media: ±10 s; speech: ±1 part
 *   setRate(r)    0.5–2, default 1
 *   snapshot()    { itemId, provider, status, timeline, position, duration, seekable, part, parts, rate, error }
 *   subscribe(fn) → unsubscribe; available; segment(text) (exposed for tests) }
 * item = { id, text?, audioUrl?, label? }
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  const MAX_PART = 220;

  /** Split text into ordered parts. Joining the parts with single spaces gives back the whole text.
   *  Each line is its own part (titles, list items), then each sentence, so the voice pauses where
   *  the text has a line break or sentence punctuation instead of running items together. */
  function segment(text) {
    const lines = String(text || "").split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const sentences = [];
    for (const line of lines) sentences.push(...(line.match(/[^.!?…]+(?:[.!?…]+["')\]]*)?(?=\s|$)|\S+/g) || [line]));
    const parts = [];
    for (let s of sentences.map(x => x.trim()).filter(Boolean)) {
      while (s.length > MAX_PART) {
        const window = s.slice(0, MAX_PART);
        let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": "));
        if (cut < MAX_PART * 0.4) cut = window.lastIndexOf(" ");
        if (cut <= 0) cut = MAX_PART - 1;
        parts.push(s.slice(0, cut + 1).trim());
        s = s.slice(cut + 1).trim();
      }
      if (s) parts.push(s);
    }
    return parts;
  }

  const NO_VOICE = {
    loading: "No voice is ready on this device yet, so this reply wasn't spoken. Voices sometimes take a moment to load; try again shortly. The written reply is unchanged.",
    online_only: "This browser only offers online voices, which send the text to an outside service, so Ask Y didn't speak this reply. To use one anyway, choose it in Settings → Spoken voice. The written reply is unchanged.",
    none: "No local voice is available on this device, so this reply wasn't spoken. The written reply is unchanged.",
    none_allowed: "None of the voices this browser offers are allowed here, so this reply wasn't spoken and no other voice was used instead. The written reply is unchanged.",
  };
  ShanX.createPlayback = function ({ bus = ShanX.voiceBus, voices = null } = {}) {
    const synth = root.speechSynthesis;
    const Utterance = root.SpeechSynthesisUtterance;
    const speechOK = !!synth && typeof Utterance === "function";
    // Without a voices component there is no way to verify a local voice, so nothing is spoken.
    const resolveVoice = () => (voices && voices.resolve ? voices.resolve() : { voice: null, reason: "none" });
    const listeners = new Set();
    let gen = 0, cur = null, rate = 1;

    const busPlayback = (st) => {
      if (ShanX.RECOGNITION_ACTIVE?.has(bus.state)) return;               // never overwrite listening
      if (st === "idle") { if (bus.state === "speaking" || bus.state === "paused") bus.set("idle"); return; }
      bus.set(st);
    };
    function snapshot() {
      if (!cur) return { itemId: null, provider: null, status: "idle", timeline: null, position: 0, duration: null, seekable: false,
                         part: 0, parts: 0, rate, error: "" };
      const m = cur.media, media = cur.kind === "media";
      return { itemId: cur.item.id, provider: cur.kind, status: cur.status, label: cur.item.label || "",
               timeline: media ? "time" : "parts",
               position: media ? (m ? m.currentTime : 0) : cur.part,
               duration: media && m && Number.isFinite(m.duration) ? m.duration : null,
               seekable: media ? !!(m && m.seekable && m.seekable.length > 0) : cur.parts.length > 1,
               part: cur.part, parts: media ? 0 : cur.parts.length, rate, error: cur.error || "",
               mediaRate: media && m ? m.playbackRate : null, voice: cur.voice || null };
    }
    const publish = () => { const s = snapshot(); listeners.forEach(fn => { try { fn(s); } catch {} }); };
    const live = (sess) => sess === cur && sess.gen === gen;

    // ------------------------------------------------------------------ speech
    function speakPart(sess, i) {
      if (!live(sess)) return;
      sess.part = Math.max(0, Math.min(i, sess.parts.length - 1));
      const token = ++sess.utter;          // each utterance has its own token
      // Resolve the voice for EVERY part: never hand the engine an utterance without an explicit
      // voice, because the browser's own default may be an online service.
      const r = resolveVoice();
      if (!r.voice) { end(sess, NO_VOICE[r.reason] || NO_VOICE.none); return; }
      const u = new Utterance(sess.parts[sess.part].replace(/https?:\/\/\S+/g, "website link"));
      const p = voices?.prefs?.() || {};
      u.voice = r.voice; u.lang = r.voice.lang;
      sess.voice = { name: r.voice.name, online: r.online, explicit: r.explicit };
      u.rate = (p.rate || 1) * rate; u.pitch = p.pitch || 1;
      const mine = () => live(sess) && sess.utter === token;
      u.onstart = () => { if (!mine()) return; if (sess.status !== "paused") { sess.status = "playing"; busPlayback("speaking"); } publish(); };
      u.onend = () => {
        if (!mine()) return;
        if (sess.part + 1 < sess.parts.length) { speakPart(sess, sess.part + 1); publish(); }
        else end(sess);
      };
      u.onerror = (e) => {
        if (!mine()) return;
        if (e && (e.error === "interrupted" || e.error === "canceled")) return;
        end(sess, "The spoken reply stopped because the browser's voice failed" + (e?.error ? " (" + e.error + ")" : "") + ".");
      };
      try { synth.speak(u); } catch { end(sess, "Spoken replies couldn't start in this browser."); }
    }
    function restartPart(sess) {          // used by seek, skip and speed changes
      sess.utter++;                        // invalidate the utterance being cancelled
      try { synth.cancel(); } catch {}
      if (sess.status === "paused") { sess.pendingPart = true; publish(); return; }
      speakPart(sess, sess.part);
    }

    // ------------------------------------------------------------------- media
    function startMedia(sess) {
      const m = new (root.Audio)();
      sess.media = m;
      m.preload = "auto"; m.playbackRate = rate;
      const on = (ev, fn) => m.addEventListener(ev, (e) => { if (live(sess)) fn(e); });
      on("loadedmetadata", publish);
      on("durationchange", publish);
      on("timeupdate", publish);
      on("playing", () => { sess.status = "playing"; busPlayback("speaking"); publish(); });
      on("pause", () => { if (sess.status === "playing" && !m.ended) { sess.status = "paused"; busPlayback("paused"); publish(); } });
      on("ended", () => end(sess));
      on("error", () => end(sess, "The audio couldn't be played."));
      m.src = sess.item.audioUrl;
      const pr = m.play();
      if (pr && pr.catch) pr.catch((err) => { if (live(sess)) end(sess, "The browser blocked or failed audio playback: " + (err?.name || "error") + "."); });
    }

    // --------------------------------------------------------------- sessions
    function end(sess, error) {
      if (!live(sess)) return;
      sess.gen = -1;                       // nothing from this session may act again
      if (sess.media) { try { sess.media.pause(); sess.media.removeAttribute("src"); sess.media.load(); } catch {} }
      if (sess.kind === "speech") { try { synth.cancel(); } catch {} }
      cur = null; gen++;
      if (error) { bus.set("error", error); } else busPlayback("idle");
      publish();
      if (error) listeners.forEach(fn => { try { fn({ ...snapshot(), error }); } catch {} });
    }
    function stop() { if (cur) end(cur); else { try { if (speechOK) synth.cancel(); } catch {} } }
    function play(item) {
      if (!item || (!item.audioUrl && !String(item.text || "").trim())) return false;
      stop();
      const kind = item.audioUrl ? "media" : "speech";
      if (kind === "speech" && !speechOK) { bus.set("error", "Spoken replies aren't available in this browser."); return false; }
      if (kind === "speech") {   // check before starting, so no player or "starting" state is shown for nothing
        const r = resolveVoice();
        if (!r.voice) { const msg = NO_VOICE[r.reason] || NO_VOICE.none; bus.set("error", msg);
          listeners.forEach(fn => { try { fn({ ...snapshot(), error: msg }); } catch {} }); return false; }
      }
      const sess = cur = { gen: ++gen, item, kind, status: "starting", part: 0, utter: 0, parts: kind === "speech" ? segment(item.text) : null, media: null };
      publish();
      if (kind === "speech") { try { synth.cancel(); } catch {} speakPart(sess, 0); }
      else startMedia(sess);
      return true;
    }
    function pause() {
      if (!cur || cur.status !== "playing") return;
      if (cur.media) cur.media.pause();                      // "pause" event updates the state
      else { try { synth.pause(); } catch {} cur.status = "paused"; busPlayback("paused"); publish(); }
    }
    function resume() {
      if (!cur || cur.status !== "paused") return;
      if (cur.media) { const pr = cur.media.play(); if (pr && pr.catch) pr.catch(() => {}); return; }
      cur.status = "playing"; busPlayback("speaking");
      if (cur.pendingPart) { cur.pendingPart = false; speakPart(cur, cur.part); }
      else { try { synth.resume(); } catch {} }
      publish();
    }
    function toggle(item) {
      if (cur && item && cur.item.id === item.id) {
        if (cur.status === "playing") pause();
        else if (cur.status === "paused") resume();
        return true;                                         // never restart the same item
      }
      return play(item);
    }
    function seek(value) {
      if (!cur) return;
      if (cur.media) {
        const m = cur.media;
        if (!(m.seekable && m.seekable.length)) return;
        const max = Number.isFinite(m.duration) ? m.duration : m.seekable.end(m.seekable.length - 1);
        m.currentTime = Math.max(0, Math.min(Number(value) || 0, max));
        publish(); return;
      }
      const i = Math.max(0, Math.min(Math.round(Number(value) || 0), cur.parts.length - 1));
      if (i === cur.part && cur.status !== "paused") return;
      cur.part = i; restartPart(cur); publish();
    }
    function skip(dir) {
      if (!cur) return;
      if (cur.media) seek(cur.media.currentTime + (dir < 0 ? -10 : 10));
      else seek(cur.part + (dir < 0 ? -1 : 1));
    }
    function setRate(r) {
      const v = Math.max(0.5, Math.min(2, Number(r) || 1));
      rate = v;
      if (cur?.media) cur.media.playbackRate = v;
      else if (cur && cur.status === "playing") restartPart(cur);
      publish();
    }
    root.addEventListener?.("pagehide", stop);
    return { play, pause, resume, stop, toggle, seek, skip, setRate, snapshot, segment,
             subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
             get available() { return speechOK; } };
  };
  ShanX.segmentSpeech = segment;
})(window);
