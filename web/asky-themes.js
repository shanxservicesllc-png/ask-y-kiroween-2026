"use strict";
/* Ask Y's theme set for the reusable ShanX theme component. Loaded before first paint.
   Classic has no overrides: it is the approved look and normal wording. */
window.ASKYThemes = window.ShanX.createThemes({
  storageKey: "asky-kw-theme-v1",
  fallback: "classic",
  themes: {
    classic: { label: "ShanX Classic", words: {} },
    kiroween: { label: "Kiroween", words: {
      history: "Ghosts of the Past",
      historyTitle: "Ghosts of the Past",
      historyIntro: "Recovered history: search every imported conversation, or bring back another chat export.",
      restored: "Resurrected: checkpoint restored and checked.",
    } },
  },
});
