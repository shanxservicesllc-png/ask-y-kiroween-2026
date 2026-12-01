"use strict";
/**
 * ShanX interactive Y orb (reusable component).
 * Binds an existing button to the shared voice state bus: sets data-state (styled by shanx.css),
 * aria-label, title, and an optional compact status element. It does not decide anything itself;
 * the application wires the click. One orb element per page: to move it between layouts, re-parent
 * the same element (see ShanX.placeOrb) instead of creating a second copy.
 *
 * Visual states come only from real events published on the bus (shanx/state.js):
 *   idle · starting · listening · processing_speech · recovering · interrupted · review ·
 *   responding · speaking · paused · error
 * No audio-level animation is shown, because no real amplitude data is available.
 *
 * API: ShanX.mountOrb(button, { bus, labels, statusEl, hideStatusWhen }) → unsubscribe
 *      ShanX.placeOrb(button, slots, mediaQueryList) → keeps the single orb in the slot that is
 *      visible for the current layout.
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  ShanX.ORB_LABELS = {
    idle: "Talk to Ask Y", starting: "Starting the microphone…", listening: "Listening. Tap to stop",
    processing_speech: "Still listening… take your time", recovering: "Reconnecting to the speech service… your words are kept",
    interrupted: "Stopped unexpectedly. Your words are kept; tap to continue", review: "Check your words, then press Send. Tap to keep talking",
    responding: "Checking your history…", speaking: "Speaking. Tap to pause", paused: "Paused. Tap to resume", error: "Voice problem",
  };
  ShanX.mountOrb = function (button, { bus = ShanX.voiceBus, labels = {}, statusEl = null, hideStatusWhen = ["idle"] } = {}) {
    const L = { ...ShanX.ORB_LABELS, ...labels };
    const render = (state, detail) => {
      const text = (state === "error" || state === "interrupted") && detail ? detail : (L[state] || L.idle);
      button.dataset.state = state;
      button.setAttribute("aria-label", "Ask Y voice: " + (L[state] || L.idle));
      button.title = L[state] || L.idle;
      button.setAttribute("aria-pressed", String(ShanX.RECOGNITION_ACTIVE.has(state)));
      if (statusEl) { statusEl.textContent = text; statusEl.dataset.state = state; statusEl.hidden = hideStatusWhen.includes(state); }
    };
    render(bus.state, bus.detail);
    return bus.subscribe(render);
  };
  ShanX.placeOrb = function (button, { wide, narrow }, mql) {
    const place = () => { const target = mql.matches ? narrow : wide; if (target && button.parentElement !== target) target.prepend(button); };
    place(); mql.addEventListener?.("change", place);
    return place;
  };
})(window);
