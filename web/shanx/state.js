"use strict";
/**
 * ShanX shared operational state (reusable component).
 *
 * One state bus for everything voice-related, so every control (orb, microphone, player, speaker
 * buttons) shows the same truth. States, and who sets them:
 *   recognition: starting, listening, processing_speech, recovering, interrupted, review, error
 *   playback:    speaking, paused (and idle when playback ends)
 *   application: responding, review, idle, error
 * Rule: playback never overwrites an active recognition state.
 *
 * API: ShanX.createBus(initial) → { state, detail, set(state, detail), subscribe(fn) → unsubscribe }
 *      ShanX.voiceBus: the shared instance used by the ShanX voice components.
 *      ShanX.RECOGNITION_ACTIVE: states in which a microphone session is open or opening.
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  ShanX.RECOGNITION_ACTIVE = new Set(["starting", "listening", "processing_speech", "recovering"]);
  ShanX.createBus = function createBus(initial = "idle") {
    let state = initial, detail = "";
    const listeners = new Set();
    return {
      get state() { return state; },
      get detail() { return detail; },
      set(next, d) { state = next; detail = d || ""; listeners.forEach(fn => { try { fn(next, d); } catch {} }); },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
  };
  ShanX.voiceBus = ShanX.voiceBus || ShanX.createBus();
})(window);
