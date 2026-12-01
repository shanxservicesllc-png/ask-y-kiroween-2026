"use strict";
/* Diagnostic only (not acceptance): measure layout before/during dictation.
   ASKY_UI_SECTIONS=tools/ui_diag_dictation.cjs node tools/ui_check.cjs  → .test_tmp/ui-results.json */
module.exports = function (t) {
  const { check, until, wait, ev, view, typeInto } = t;
  const measure = (label) => ev(`(() => {
    const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect();
      return { h: Math.round(b.height), w: Math.round(b.width), top: Math.round(b.top), left: Math.round(b.left), shown: !e.hidden && getComputedStyle(e).display !== 'none' }; };
    const ta = document.querySelector('#question'), cs = getComputedStyle(ta);
    const chat = document.querySelector('#chat-scroll').getBoundingClientRect(), orb = document.querySelector('#voice-orb').getBoundingClientRect();
    const lab = document.querySelector('#orb-label').getBoundingClientRect();
    const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return { label: ${JSON.stringify(label)}, vh: innerHeight, chat: r('#chat-scroll'), composerWrap: r('.composer-wrap'), notice: r('#notice'),
      noticeText: document.querySelector('#notice').textContent.length, review: r('#voice-review'), textarea: r('#question'),
      taInlineHeight: ta.style.height, taMaxHeight: cs.maxHeight, taOverflowY: cs.overflowY, orb: r('#voice-orb'), orbLabel: r('#orb-label'),
      orbOverChatPx: Math.round(overlap(orb, chat)), labelOverChatPx: Math.round(overlap(lab, chat)),
      orbRingScale: getComputedStyle(document.querySelector('#voice-orb .orb-ring.two')).animationName };
  })()`);
  return [["dictation layout diagnostics", 4, async () => {
    for (const [w, h, mobile] of [[390, 844, true], [1366, 900, false]]) {
      await view(w, h, mobile); await wait(400);
      await ev("document.querySelector('#load-demo') && !document.querySelector('#start-row').hidden && document.querySelector('#load-demo').click()");
      await typeInto("Typed before dictation.");
      const idle = await measure(w + " idle");
      await ev("document.querySelector('#mic').click()");
      await until(async () => (await ev("document.querySelector('#voice-orb').dataset.state")) === "listening", 3000, "listening");
      await ev("__fake.emit([[" + JSON.stringify("word ".repeat(300).trim()) + ", false]])");
      await wait(300);
      const listening = await measure(w + " listening, 300 interim words");
      check(w + "px idle", true, JSON.stringify(idle));
      check(w + "px listening", true, JSON.stringify(listening));
      await ev("document.querySelector('#mic').click()");
      await until(async () => !(await ev("ASKYVoice.listening")), 3000, "stopped");
      await typeInto("");
    }
  }]];
};
