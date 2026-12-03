"use strict";
/*
 * Browser acceptance for Owner X's Phase 1 physical-test corrections (sections 2–13) and the
 * theme addendum (section 15). Appended to tools/ui_sections.cjs; same runner, same rules
 * (declared counts; failures, errors and NOT_RUN are reported per section).
 * Simulated recognition and speech are test doubles. They do not replace real-device acceptance.
 */
module.exports = function owner(t) {
  const { check, until, wait, ev, send, view, val, state, asks, chatTexts, typeInto, fs, path, DL } = t;
  const open = () => t.open();
  const snap = () => ev("ASKYVoice.playback.snapshot()");
  async function reset() {
    await ev("window.__fake.failStart = false; window.__fake.holdStart = false; window.__fake.partMs = 400; ASKYVoice.stop(); ASKYVoice.playback.setRate(1); if (ASKYVoice.listening) ASKYVoice.stopListening();");
    await until(async () => !(await ev("ASKYVoice.listening")), 3000, "dictation stopped");
    await ev("document.querySelector('#settings-dialog').open && document.querySelector('#settings-dialog').close(); document.querySelector('#nav [data-view=ask]').click()");
    await typeInto("");
  }
  const rect = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, vis: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }; })()`);
  const inView = (r, vw, vh) => r && r.vis && r.x >= -1 && r.y >= -1 && r.right <= vw + 1 && r.bottom <= vh + 1;
  async function startMic() { await ev("document.querySelector('#mic').click()"); await until(async () => (await state()) === "listening", 3000, "listening"); }
  async function stopVia(sel) { await ev(`document.querySelector('${sel}').click()`); await until(async () => !(await ev("ASKYVoice.listening")), 3000, "stopped"); }

  return [
    ["owner: dictation layout stays usable", 8, async () => {
      for (const [w, h, mobile] of [[390, 844, true], [1366, 900, false]]) {
        await view(w, h, mobile); await wait(400); await reset();
        await typeInto("Typed before.");
        await startMic();
        await ev("__fake.emit([[" + JSON.stringify("word ".repeat(300).trim()) + ", false]])");
        await wait(250);
        const chat = await rect("#chat-scroll"), notice = await rect("#notice"), chip = await rect("#orb-label"), review = await rect("#voice-review");
        check(w + "px: conversation keeps at least 40% of the height during dictation", chat.h >= 0.4 * h, Math.round(chat.h) + "px of " + h);
        check(w + "px: listening indicator is compact (notice ≤ 80px, status chip ≤ 30px, no review box)",
              (!notice.vis || notice.h <= 80) && chip.vis && chip.h <= 30 && !review.vis, JSON.stringify({ notice: Math.round(notice.h), chip: Math.round(chip.h) }));
        const ta = await ev("(() => { const i = document.querySelector('#question'); return { v: i.value, end: i.scrollTop + i.clientHeight >= i.scrollHeight - 4, h: i.getBoundingClientRect().height, max: parseFloat(getComputedStyle(i).maxHeight) }; })()");
        check(w + "px: words appear live in the composer, newest in view, bounded height", ta.v.startsWith("Typed before. word") && ta.v.endsWith("word") && ta.end && ta.h <= ta.max + 1, JSON.stringify({ h: Math.round(ta.h), max: ta.max }));
        const orb = await rect("#voice-orb"), mic = await rect("#mic"), sendB = await rect("#send"), nav = await rect(mobile ? "#open-rail" : "#rail");
        check(w + "px: navigation, Y orb, microphone and Send stay on screen", inView(orb, w, h) && inView(mic, w, h) && inView(sendB, w, h) && nav.vis);
        await stopVia("#mic");
      }
      await view(1366, 900, false); await wait(300);
    }],

    ["owner: orb and microphone share one recognition session", 5, async () => {
      await reset();
      const sent = await asks();
      await startMic();
      check("started with the mic: orb and mic both show listening", await ev("document.querySelector('#voice-orb').dataset.state === 'listening' && document.querySelector('#voice-orb').getAttribute('aria-pressed') === 'true' && document.querySelector('#mic').getAttribute('aria-pressed') === 'true'"));
      await ev("__fake.emit([['from the mic', true]])");
      await stopVia("#voice-orb");
      check("stopped with the orb: words kept, nothing sent", (await val()) === "from the mic" && (await asks()) === sent);
      await ev("document.querySelector('#voice-orb').click()"); await until(async () => (await state()) === "listening", 3000, "orb listening");
      check("started with the orb: the mic shows the same session", await ev("document.querySelector('#mic').getAttribute('aria-pressed') === 'true' && document.querySelector('#mic').textContent === '■'"));
      const alive = await ev("__fake.instances.filter(i => i.alive).length");
      await ev("__fake.emit([['and the orb', true]])");
      await stopVia("#mic");
      check("stopped with the mic: words added, nothing sent", (await val()) === "from the mic and the orb" && (await asks()) === sent, await val());
      check("never more than one recognition session at a time", alive === 1, alive + " live");
    }],

    ["owner: header Y orb placement across layouts", 5, async () => {
      await reset();
      check("exactly one Y orb, no floating voice control", await ev("document.querySelectorAll('#voice-orb').length === 1 && document.querySelectorAll('.sx-orb').length === 1 && !document.querySelector('.voice-orb') && ![...document.querySelectorAll('button')].some(b => getComputedStyle(b).position === 'fixed')"));
      check("desktop: orb in the brand position of the navigation", await ev("document.querySelector('#voice-orb').parentElement.id === 'orb-slot-wide'") && inView(await rect("#voice-orb"), 1366, 900));
      await ev("document.querySelector('#rail-toggle').click()");
      await until(async () => (await ev("document.querySelector('#app').dataset.left")) === "closed" && (await rect("#rail")).w < 100, 3000, "rail collapsed");
      await wait(300);
      const o = await rect("#voice-orb");
      check("collapsed navigation: orb still visible and usable", inView(o, 1366, 900) && o.w >= 36, JSON.stringify(o));
      await ev("document.querySelector('#rail-toggle').click()"); await wait(300);
      await view(820, 1180, true); await wait(400);
      check("tablet: orb visible", inView(await rect("#voice-orb"), 820, 1180));
      await view(390, 844, true); await wait(400);
      const po = await rect("#voice-orb");
      const visibleVoice = await ev("['#voice-orb', '#mic'].filter(s => { const r = document.querySelector(s).getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight; }).length");
      check("phone: the same orb moves into the header; exactly two voice controls visible", await ev("document.querySelector('#voice-orb').parentElement.id === 'orb-slot-narrow'") && po.y < 64 && visibleVoice === 2, JSON.stringify(po));
      await view(1366, 900, false); await wait(400);
    }],

    ["owner: orb states follow real events; reduced motion", 6, async () => {
      await reset();
      await ev("__fake.holdStart = true; document.querySelector('#mic').click()");
      await wait(150);
      check("before the browser starts recognition: 'starting', not 'listening'", (await state()) === "starting" && (await ev("document.querySelector('#orb-label').textContent")).startsWith("Starting"));
      await ev("__fake.holdStart = false; __fake.release()");
      await until(async () => (await state()) === "listening", 3000, "listening");
      check("listening: electric-blue glow animation", (await ev("getComputedStyle(document.querySelector('#voice-orb .sx-orb-ring')).animationName")) === "sx-glow");
      await ev("__fake.speechEnd()");
      check("pause in speech: 'processing_speech' (still listening)", (await state()) === "processing_speech" && await ev("ASKYVoice.listening"));
      await ev("__fake.emit([['state test', true]])");
      await stopVia("#mic");
      check("after stop with words: 'review'", (await state()) === "review");
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await startMic();
      const anim = await ev("getComputedStyle(document.querySelector('#voice-orb .sx-orb-ring')).animationName");
      check("reduced motion: no animation, state still shown by label", anim === "none" && (await ev("document.querySelector('#voice-orb').getAttribute('aria-label')")).includes("Listening"), anim);
      await stopVia("#mic");
      await send("Emulation.setEmulatedMedia", { features: [] });
      await typeInto("");
      await ev("__fake.partMs = 3000; ASKYVoice.toggle({ id: 'orb-speak', text: 'Orb speaking test. Second part.' })");
      await until(async () => (await snap()).status === "playing", 3000, "playing");
      const sp = await state();
      await ev("ASKYVoice.toggle({ id: 'orb-speak', text: 'x' })");
      check("orb shows 'speaking' only once playback started, then 'paused'", sp === "speaking" && (await state()) === "paused");
      await ev("ASKYVoice.stop()");
    }],

    ["owner: speaker button play / pause / resume, player, X", 8, async () => {
      await reset();
      if ((await ev("document.querySelectorAll('.speak-btn').length")) < 2) {
        await typeInto("What's unfinished?"); await ev("document.querySelector('#send').click()");
        await until(() => ev("document.querySelectorAll('.speak-btn').length >= 2"), 10000, "two answers");
      }
      await ev("__fake.partMs = 4000");
      const btn = "[...document.querySelectorAll('.speak-btn')].pop()";
      await ev(btn + ".click()");
      await until(async () => (await snap()).status === "playing", 3000, "playing");
      check("first click plays; button shows Pause; player appears in the header", (await ev(btn + ".textContent")) === "⏸ Pause" && await ev("!document.querySelector('#player-slot .sx-player').hidden"));
      const n = await ev("__fake.utter.length");
      await ev(btn + ".click()");
      check("second click pauses (no restart)", (await snap()).status === "paused" && await ev("speechSynthesis.paused") && (await ev(btn + ".textContent")) === "▶ Resume" && (await ev("__fake.utter.length")) === n);
      await ev(btn + ".click()");
      check("third click resumes from the paused position", (await snap()).status === "playing" && !(await ev("speechSynthesis.paused")) && (await ev("__fake.utter.length")) === n);
      await ev(btn + ".click()");
      check("further clicks keep alternating (paused again)", (await snap()).status === "paused" && (await ev("__fake.utter.length")) === n);
      await ev("document.querySelector('.sx-pl-play').click()");
      check("player and speaker button stay in sync (resumed from the player)", (await snap()).status === "playing" && (await ev(btn + ".textContent")) === "⏸ Pause" && (await state()) === "speaking");
      await ev("{ const s = document.querySelector('.sx-pl-speed'); s.value = '1.5'; s.dispatchEvent(new Event('change')) }");
      await until(async () => (await ev("__fake.utter[__fake.utter.length - 1].rate")) === 1.5, 3000, "rate");
      check("speed control changes the speaking rate (1× default)", (await snap()).rate === 1.5);
      await ev("{ const s = document.querySelector('.sx-pl-speed'); s.value = '1'; s.dispatchEvent(new Event('change')) }");
      const firstId = (await snap()).itemId;
      await ev("[...document.querySelectorAll('.speak-btn')].slice(-2)[0].click()");
      await until(async () => (await snap()).itemId !== firstId, 3000, "switched");
      check("another reply ends the first: one session, first button back to Listen", (await ev(btn + ".textContent")) === "🔊 Listen" && (await snap()).itemId !== firstId);
      await ev("document.querySelector('.sx-pl-close').click()");
      const u2 = await ev("__fake.utter.length");
      await wait(2500);
      check("X stops and closes; nothing restarts afterwards", (await snap()).status === "idle" && await ev("document.querySelector('#player-slot .sx-player').hidden") && (await ev("__fake.utter.length")) === u2 && (await state()) !== "speaking");
    }],

    ["owner: real audio timeline (seek, time, speed)", 6, async () => {
      await reset();
      // A genuine 3-second WAV made in the page: the player must show the element's real timeline.
      await ev(`(() => { const sr = 8000, n = sr * 3, b = new ArrayBuffer(44 + n), v = new DataView(b); const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
        w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, sr, true); v.setUint32(28, sr, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
        for (let i = 0; i < n; i++) v.setUint8(44 + i, 128 + Math.round(20 * Math.sin(i / 8)));
        window.__wav = URL.createObjectURL(new Blob([b], { type: 'audio/wav' })); ASKYVoice.playback.play({ id: 'wav-test', audioUrl: window.__wav, label: 'Test tone' }); })()`);
      await until(async () => { const s = await snap(); return s.status === "playing" && s.duration; }, 8000, "media playing");
      const s1 = await snap();
      check("duration and elapsed time come from the audio element", Math.abs(s1.duration - 3) < 0.1 && /^\d:\d\d \/ 0:03$/.test(await ev("document.querySelector('.sx-pl-time').textContent")), s1.duration + " / " + await ev("document.querySelector('.sx-pl-time').textContent"));
      await ev("{ const r = document.querySelector('.sx-pl-range'); r.value = '2'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')) }");
      await until(async () => (await snap()).position >= 1.9, 3000, "seek");
      check("seek bar moves playback to the chosen time", (await snap()).position >= 1.9);
      await ev("document.querySelector('.sx-pl-back').click()");
      check("back 10 s goes to the start (clamped)", (await snap()).position < 0.6, (await snap()).position);
      await ev("{ const s = document.querySelector('.sx-pl-speed'); s.value = '1.5'; s.dispatchEvent(new Event('change')) }");
      check("speed sets the element's real playbackRate", (await snap()).mediaRate === 1.5);
      await ev("ASKYVoice.playback.seek(1)");
      await until(async () => (await snap()).position > 1.2, 4000, "playing past 1.2 s");
      await ev("document.querySelector('.sx-pl-play').click()");
      await until(async () => (await snap()).status === "paused", 3000, "paused");
      const p1 = (await snap()).position; await wait(600); const p2 = (await snap()).position;
      check("pause keeps the position (paused mid-way, position unchanged)", p1 > 1.2 && p1 === p2, p1 + " → " + p2);
      await ev("document.querySelector('.sx-pl-close').click()");
      check("X ends playback and closes the player", (await snap()).status === "idle" && await ev("document.querySelector('#player-slot .sx-player').hidden"));
    }],

    ["owner: voice selection, preview, saved choice, unavailable voice", 5, async () => {
      await reset();
      await ev("document.querySelector('#settings-button').click()");
      check("lists the browser's voices with locale; online voice labelled", (await ev("document.querySelectorAll('#voice-select option').length")) === 4 && await ev("[...document.querySelectorAll('#voice-select option')].some(o => o.textContent.includes('Google Test Online') && o.textContent.includes('online'))"));
      await ev("{ const s = document.querySelector('#voice-select'); s.value = 'Google Test Plain'; s.dispatchEvent(new Event('change')) }");
      check("choice is saved", (await ev("JSON.parse(localStorage.getItem('asky-kw-voice-v1')).voice")) === "Google Test Plain");
      await ev("document.querySelector('#listen-preview').click()");
      await until(() => ev("__fake.utter.length && __fake.utter[__fake.utter.length - 1].text.startsWith('Hello')"), 3000, "preview");
      check("preview speaks with the chosen voice", (await ev("__fake.utter[__fake.utter.length - 1].voice")) === "Google Test Plain");
      await ev("{ ASKYVoice.stop(); const r = document.querySelector('#voice-rate'); r.value = '1.3'; r.dispatchEvent(new Event('input')) }");
      await ev("document.querySelector('#listen-preview').click()");
      await until(() => ev("__fake.utter[__fake.utter.length - 1].rate === 1.3"), 3000, "rate preview");
      check("speaking speed preference is applied", (await ev("JSON.parse(localStorage.getItem('asky-kw-voice-v1')).rate")) === 1.3);
      await ev("ASKYVoice.stop(); ASKYVoice.voices.setPrefs({ voice: 'Gone Voice' })");
      check("a saved voice that is no longer available is reported; default used", (await ev("document.querySelector('#voice-note').textContent")).includes("isn't available") && (await ev("ASKYVoice.voices.current().name")) === "Google Test Local Natural");
      await ev("ASKYVoice.voices.setPrefs({ voice: '', rate: 1, pitch: 1 }); document.querySelector('#settings-dialog').close()");
    }],

    ["owner: no implicit online voice (White probe 4dbb635e02ab4c89)", 5, async () => {
      await reset();
      const setVoices = (list) => ev(`(() => { __fake.voices = ${JSON.stringify(list)}; speechSynthesis.vl.forEach(f => f()); })()`);
      const LOCALS = [{ name: "Google Test Local Natural", lang: "en-US", localService: true, default: true }, { name: "Google Test Plain", lang: "en-US", localService: true }, { name: "Google Test Online", lang: "en-US", localService: false }];
      if ((await ev("document.querySelectorAll('.speak-btn').length")) < 1) {
        await typeInto("What's unfinished?"); await ev("document.querySelector('#send').click()");
        await until(() => ev("document.querySelectorAll('.speak-btn').length >= 1"), 10000, "an answer");
      }
      const btn = "[...document.querySelectorAll('.speak-btn')].pop()";
      await setVoices([{ name: "Google Online default", lang: "en-US", localService: false, default: true }]);
      const u0 = await ev("__fake.utter.length");
      await ev(btn + ".click()"); await wait(300);
      check("online-only voices: Listen speaks nothing, explains why, no player", (await ev("__fake.utter.length")) === u0 && (await ev("document.querySelector('#notice').textContent")).includes("online voices") &&
            await ev("document.querySelector('#player-slot .sx-player').hidden") && (await state()) !== "speaking");
      await ev("document.querySelector('#settings-button').click()");
      check("Settings explains: only online voices; won't use one unless chosen", (await ev("document.querySelector('#voice-note').textContent")).includes("only offers online voices"));
      await setVoices([]);
      await ev(btn + ".click()"); await wait(300);
      check("empty / still-loading list: nothing spoken, 'not ready yet' shown", (await ev("__fake.utter.length")) === u0 && (await ev("document.querySelector('#notice').textContent")).includes("yet"));
      await setVoices(LOCALS);
      await ev("ASKYVoice.setState('idle'); " + btn + ".click()");
      await until(() => ev("__fake.utter.length > " + u0), 3000, "spoken after voices loaded");
      check("voices arrive later (voiceschanged): the list refreshes and a local voice is used", (await ev("__fake.utter[__fake.utter.length - 1].voice")) === "Google Test Local Natural" && (await ev("document.querySelectorAll('#voice-select option').length")) === 4);
      await ev("ASKYVoice.stop(); { const s = document.querySelector('#voice-select'); s.value = 'Google Test Online'; s.dispatchEvent(new Event('change')); }");
      await ev("document.querySelector('#listen-preview').click()");
      await until(() => ev("__fake.utter[__fake.utter.length - 1].text.startsWith('Hello')"), 3000, "online preview");
      check("explicitly chosen online voice is used and disclosed", (await ev("__fake.utter[__fake.utter.length - 1].voice")) === "Google Test Online" && (await ev("document.querySelector('#voice-note').textContent")).includes("online voice you chose"));
      await ev("ASKYVoice.stop(); ASKYVoice.voices.setPrefs({ voice: '' }); document.querySelector('#settings-dialog').close(); ASKYVoice.setState('idle')");
    }],

    ["owner: complete long spoken reply", 2, async () => {
      await reset();
      const long = Array.from({ length: 120 }, (_, i) => "Long reply sentence " + i + " keeps going so the reply is much longer than before.").join(" ");
      await ev("__fake.partMs = 20; __fake.utter.length = 0; ASKYVoice.toggle({ id: 'long-reply', text: " + JSON.stringify(long) + " })");
      await until(async () => (await snap()).status === "idle" && (await ev("__fake.utter.length")) > 10, 30000, "long reply finished");
      const spoken = await ev("__fake.utter.map(u => u.text).join(' ')");
      check("every part of a reply longer than 3,500 characters is spoken, in order", spoken === long, spoken.length + " of " + long.length + " chars");
      check("reply was more than 3,500 characters", long.length > 3500 && spoken.length > 3500, long.length);
    }],

    ["owner: keyboard and clipboard input beyond 6,000 characters", 4, async () => {
      await reset();
      await ev("document.querySelector('#question').focus()");
      await send("Input.insertText", { text: "k".repeat(7000) });
      check("typed text over 6,000 characters is not cut (no maxlength)", (await ev("document.querySelector('#question').value.length")) === 7000 && !(await ev("document.querySelector('#question').hasAttribute('maxlength')")));
      await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: t.origin() }).catch(() => {});
      await ev("navigator.clipboard.writeText('p'.repeat(8000))");
      await ev("{ const i = document.querySelector('#question'); i.focus(); i.setSelectionRange(i.value.length, i.value.length) }");
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 2, commands: ["paste"] });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 2 });
      await until(() => ev("document.querySelector('#question').value.length === 15000"), 3000, "paste").catch(() => {});
      check("pasting 8,000 more characters keeps everything", (await ev("document.querySelector('#question').value.length")) === 15000, await ev("document.querySelector('#question').value.length"));
      const full = await val();
      await ev("document.querySelector('#send').click()");
      await until(async () => (await chatTexts()).includes(full), 10000, "stored");
      check("the complete 15,000-character message is stored", true);
      await open();
      const rr = await t.restored();
      check("…and is shown complete again after a reload", rr.same && await ev(`[...document.querySelectorAll('.message-row.user .bubble')].some(b => b.textContent === ${JSON.stringify(full)})`), JSON.stringify(rr));
    }],

    ["owner: application and intelligence status", 3, async () => {
      await reset();
      const rows = await ev("[...document.querySelectorAll('#conn-list li')].map(l => l.textContent)");
      check("AI reasoning is shown as not connected, in plain words", rows.length === 4 && rows.some(r => r.includes("AI reasoning") && r.includes("Not connected") && r.includes("history only")), JSON.stringify(rows));
      check("app, history and X13 systems are reported separately", rows.some(r => r.startsWith("On") && r.includes("Ask Y app")) && rows.some(r => r.startsWith("Loaded") && r.includes("Your history")) && rows.some(r => r.includes("X13 systems") && r.includes("Not connected")));
      check("header says 'history only'; spoken voice is not presented as an AI model",
            (await ev("document.querySelector('#header-status').textContent")).includes("history only") && (await ev("document.querySelector('#cap-list').textContent")).includes("not an AI model"));
    }],

    ["owner: ShanX branding and Kiro attribution", 4, async () => {
      await reset();
      const TEXT = "Ask Y · A ShanX Experience · By ShanX Services LLC · Built with Kiro";
      check("brand signature, company credit and tagline present", (await ev("document.querySelector('.brand-copy small').textContent")) === "A ShanX Experience" &&
            (await ev("document.querySelector('.rail-footer').textContent")) === "By ShanX Services LLC · Built with Kiro" && (await ev("document.body.textContent.includes('Pick up where')")));
      for (const [w, h, m] of [[1366, 900, false], [820, 1180, true], [390, 844, true]]) {
        await view(w, h, m); await wait(350);
        const r = await rect("#brand-strip");
        check(w + "px: ShanX credit visible", inView(r, w, h) && (await ev("document.querySelector('#brand-strip').textContent")) === TEXT, JSON.stringify(r));
      }
      await view(1366, 900, false); await wait(300);
    }],

    ["addendum: reusable themes", 11, async () => {
      await reset();
      await ev("localStorage.removeItem('asky-kw-theme-v1'); localStorage.removeItem('asky-kw-theme-sounds-v1')");
      await open();
      check("default with no saved preference: ShanX Classic, normal labels, approved look", (await ev("document.documentElement.dataset.theme")) === "classic" &&
            (await ev("document.querySelector('[data-theme-label=history]').textContent")) === "History" && (await ev("getComputedStyle(document.querySelector('.composer')).borderTopStyle")) === "solid");
      await ev("window.__samePage = 1");
      await typeInto("Theme draft");
      await startMic(); await ev("__fake.emit([['kept across themes', true]])");
      const before = { v: await val(), rows: await ev("document.querySelectorAll('.message-row').length") };
      await ev("document.querySelector('[data-theme-choice=kiroween]').click()");
      check("switching is immediate and in place (no reload); Kiroween labels shown", (await ev("document.documentElement.dataset.theme")) === "kiroween" && (await ev("window.__samePage")) === 1 &&
            (await ev("document.querySelector('[data-theme-label=history]').textContent")) === "Ghosts of the Past");
      check("draft, conversation and active dictation untouched by the switch", (await ev("ASKYVoice.listening")) && (await val()) === before.v && (await ev("document.querySelectorAll('.message-row').length")) === before.rows);
      await stopVia("#mic");
      await ev("__fake.partMs = 4000; ASKYVoice.toggle({ id: 'theme-audio', text: 'Audio continues across themes. Part two.' })");
      await until(async () => (await snap()).status === "playing", 3000, "playing");
      const u = await ev("__fake.utter.length");
      await ev("document.querySelector('[data-theme-choice=classic]').click(); document.querySelector('[data-theme-choice=kiroween]').click()");
      check("active audio keeps playing across theme switches", (await snap()).status === "playing" && (await snap()).itemId === "theme-audio" && (await ev("__fake.utter.length")) === u);
      await ev("ASKYVoice.stop()");
      await typeInto("");
      await open();
      check("theme choice persists after reload", (await ev("document.documentElement.dataset.theme")) === "kiroween");
      check("Kiroween on a phone: no sideways scrolling, orb visible", await (async () => { await view(390, 844, true); await wait(400);
        const ok = (await ev("document.documentElement.scrollWidth <= innerWidth")) && inView(await rect("#voice-orb"), 390, 844); await view(1366, 900, false); await wait(400); return ok; })());
      await ev("document.querySelector('[data-theme-choice=classic]').click()");
      const offInClassic = await ev("document.querySelector('#sound-toggle').disabled");
      await ev("document.querySelector('[data-theme-choice=kiroween]').click()");
      await ev("document.querySelector('#sound-toggle').click()");
      check("theme sounds: off by default, only in Kiroween, switchable and saved", offInClassic && (await ev("document.querySelector('#sound-toggle').getAttribute('aria-checked')")) === "true" && (await ev("localStorage.getItem('asky-kw-theme-sounds-v1')")) === "on");
      await ev("__fake.cueLog.length = 0");
      const inst = await ev("__fake.instances.length");
      await startMic();
      await wait(200);
      const logOn = await ev("JSON.stringify(__fake.cueLog)");
      await ev("__fake.emit([['cue test', true]])");
      await stopVia("#mic");
      await until(() => ev("__fake.cueLog.length >= 2"), 3000, "off cue").catch(() => {});
      const log = await ev("__fake.cueLog");
      check("activation cue plays before the microphone opens; none while listening; deactivation after it closed",
            log.length === 2 && log[0].at === inst && !log[0].listening && !log[1].listening, logOn + " → " + JSON.stringify(log));
      await ev("document.querySelector('#sound-toggle').click(); __fake.cueLog.length = 0");
      await startMic(); await stopVia("#mic"); await wait(400);
      check("with sounds switched off, no cues play", (await ev("__fake.cueLog.length")) === 0);
      await typeInto("");
      // Resurrection only for an applied and verified restore.
      const cp = await (await fetch(t.origin() + "/api/checkpoint")).arrayBuffer();
      const file = path.join(DL, "theme-restore-check.json"); fs.writeFileSync(file, Buffer.from(cp));
      const doc = await send("DOM.getDocument"); const node = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#resume-input" });
      await ev("document.querySelector('#resume-input').dataset.mode = 'resume'");
      await send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [file] });
      await until(() => ev("[...document.querySelectorAll('#ckpt-plan button')].some(b => b.textContent === 'Restore from this file')"), 8000, "plan");
      const noEffectBefore = !(await ev("document.querySelector('#app').classList.contains('resurrected')"));
      await ev("[...document.querySelectorAll('#ckpt-plan button')].find(b => b.textContent === 'Restore from this file').click()");
      await until(() => ev("document.querySelector('#notice').textContent.length > 0 && !document.querySelector('#notice').textContent.startsWith('Checking')"), 8000, "restored");
      const msg = await ev("document.querySelector('#notice').textContent"), cls = await ev("document.querySelector('#app').classList.contains('resurrected')");
      check("'Resurrection' only after a verified restore; restore result still stated plainly", noEffectBefore && cls && msg.includes("Resurrected") && msg.includes("restored and checked"), msg);
      await ev("document.querySelector('[data-theme-choice=classic]').click()");
      check("back to ShanX Classic restores the normal wording", (await ev("document.documentElement.dataset.theme")) === "classic" && (await ev("document.querySelector('[data-theme-label=history]').textContent")) === "History");
    }],
  ];
};
