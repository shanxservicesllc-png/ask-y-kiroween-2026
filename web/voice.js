"use strict";
/**
 * Ask Y voice adapter. Builds window.ASKYVoice from the reusable ShanX components in web/shanx/:
 *   state.js (shared state bus) · recognition.js (dictation + recovery) · playback.js (audio) ·
 *   voices.js (voice choice and preferences).
 * One recognition system and one playback system for the whole page; the microphone and the Y orb
 * both use them. Ask Y-specific parts kept here: the project-term rules (Kiro, KW, Kiroween, Ask Y,
 * ASKY, HemiSync, Infinity Sync) and the storage key for voice preferences.
 *
 * Earlier behaviour preserved (see git-less history in docs/KIRO_USAGE.md): spoken replies adapted
 * from the established Ask Y voice-v05.js; recognition rules verified in receipt d8d0f2ac72cd48f3.
 * Changed: read() no longer cuts text at 3,500 characters; long replies are spoken in ordered parts.
 */
(function (root) {
  const X = root.ShanX;
  const bus = X.voiceBus;
  // Owner X (Phase 2): Ask Y offers Google voices only. Other voices (for example Microsoft voices on
  // Windows) are not listed and are never used as a fallback. Windows settings are not touched.
  // Most desktop Google voices are online (localService false): they are used only when chosen.
  const GOOGLE = (v) => /^google\b/i.test(String(v?.name || ""));
  const voices = X.createVoices({ storageKey: "asky-kw-voice-v1", allow: GOOGLE });
  const playback = X.createPlayback({ bus, voices });
  const recognition = X.createRecognition({ bus, beforeStart: () => playback.stop() });   // never listen over our own voice

  // Each rule fixes a known mis-hearing only where the context makes the meaning clear.
  const CTX_AFTER = "(?=\\s+(?:app|spec|specs|steering|hook|hooks|ide|agent|project|credits?|competition|cli|says|said|shows?|panel|interface|build|team|submission|entry)\\b|\\s*[.,!?;:]|\\s*$)";
  const CTX_BEFORE = "(?<=\\b(?:open|in|into|use|using|with|from|the|hey|hi|ok|okay|on|for|via|tell|ask)\\s)";
  const normalize = X.createNormalizer([
    { id: "kiroween", rx: /\b(?:kiro|kero|keiro|kyro|kirow|kiero)[\s-]?(?:ween|wean|wheen)\b/gi, to: "Kiroween" },
    { id: "askyAcr", rx: /\b(?:a[\s.]s[\s.]k[\s.]y|asky)\b/gi, to: "ASKY" },
    { id: "askY", rx: new RegExp("(?:" + CTX_BEFORE + "ask[\\s-]?(?:why|wy|y)" + CTX_AFTER + "|\\bask[\\s-]y\\b)", "gi"), to: "Ask Y" },
    { id: "kiro", rx: new RegExp("(?:" + CTX_BEFORE + "(?:kero|keiro|kyro|kirow|kiero|kiro)\\b(?!-?\\s?(?:ween|wean|wheen)\\b)" + "|\\b(?:kero|keiro|kyro|kirow|kiero|kiro)(?=\\s+(?:spec|specs|steering|hook|hooks|ide|agent|cli|credits?)\\b))", "gi"), to: "Kiro" },
    { id: "kw", rx: /\b(?:k[\s.]w\.?|kw|kay double you)(?=\s|$|[.,!?;:])/gi, to: "KW" },
    { id: "hemisync", rx: /\bhemi[\s-]?(?:sync|sink|synch)\b/gi, to: "HemiSync" },
    { id: "infinity", rx: /\binfinity[\s-]?(?:sync|synch|sink(?=\s+(?:delivery|ack\w*|message|channel|status|queue)\b))\b/gi, to: "Infinity Sync" },
  ]);
  let adhoc = 0;
  root.ASKYVoice = Object.freeze({
    // playback
    read: (text) => playback.play({ id: "adhoc-" + (++adhoc), text }),
    toggle: (item) => playback.toggle(item),
    stop: () => playback.stop(),
    pauseResume: () => { const s = playback.snapshot(); if (s.status === "playing") playback.pause(); else if (s.status === "paused") playback.resume(); },
    playback, voices, voiceFamily: "Google",
    get available() { return playback.available; },
    // recognition
    listen: (opts) => recognition.listen(opts), normalize,
    get canListen() { return recognition.canListen; },
    get listening() { return recognition.listening; },
    get session() { return recognition.session; },
    stopListening: () => recognition.stopListening(),
    where: recognition.where,
    // shared state
    onState: (fn) => bus.subscribe(fn),
    setState: (s, d) => bus.set(s, d),
    get state() { return bus.state; }, get detail() { return bus.detail; },
  });
})(window);
