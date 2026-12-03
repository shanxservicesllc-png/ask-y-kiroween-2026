"use strict";
/*
 * Browser acceptance sections for tools/ui_check.cjs. Each section declares how many checks it
 * makes. A section that fails part-way records its error and the remaining checks as NOT_RUN;
 * later sections still run. A check counts as passed only if it actually ran and passed.
 */
module.exports = function sections(t) {
  const { check, until, wait, ev, send, shot, view, val, state, asks, chatTexts, typeInto, pressEnter, fs, path, DL, handlers, errors } = t;
  const open = () => t.open();
  // Restoration is complete when the app says startup is done AND the page shows exactly the
  // server's user messages, in order. Bounded wait; returns the comparison for the check detail.
  const domUserTexts = () => ev("[...document.querySelectorAll('.message-row.user .bubble')].map(b => b.textContent)");
  async function restored(ms = 10000) {
    let last = null;
    try {
      await until(async () => {
        if ((await ev("document.documentElement.dataset.askyStartup")) !== "done") return false;
        const [srv, dom] = [await chatTexts(), await domUserTexts()];
        last = { server: srv.length, dom: dom.length, same: JSON.stringify(srv) === JSON.stringify(dom) };
        return last.same;
      }, ms, "conversation restored");
    } catch { /* fall through: the check reports what was seen */ }
    return last || { server: null, dom: null, same: false };
  }
  t.restored = restored;
  const ANSWER = ".message-row.assistant:not(.pending-row)";   // the "Checking…" placeholder is not an answer
  const reset = async () => {   // independent start for each section
    await ev("window.__fake.failStart = false; if (window.ASKYVoice?.listening) ASKYVoice.stopListening();");
    await until(async () => !(await ev("ASKYVoice.listening")), 3000, "dictation stopped");
    await ev("document.querySelector('#nav [data-view=ask]').click()");
    await typeInto("");
  };
  // Owner sections run before the last section, which removes speech recognition and then checks
  // that the whole run produced no page errors.
  const b = base();
  return [...b.slice(0, -1), ...require("./ui_sections_owner.cjs")(t), ...require("./ui_sections_physical.cjs")(t), b[b.length - 1]];
  function base() { return [
    ["desktop layout and existing functionality", 8, async () => {
      check("desktop: rail, conversation and details panel all visible", await ev("['#rail','#chat-scroll','#info'].every(s => document.querySelector(s).getBoundingClientRect().width > 200)"));
      const geo = await ev("['#asky-add-file','#mic','#send'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.height), Math.round(r.width)]; })");
      check("composer: + left, mic beside Send, 46px controls", geo[0][0] < geo[1][0] && geo[1][0] < geo[2][0] && geo.every(g => g[1] === 46) && geo[0][2] === 46 && geo[1][2] === 46, JSON.stringify(geo));
      check("Y orb sits in the brand position (not floating) and is separate from the microphone", await ev("(() => { const o = document.querySelector('#voice-orb'); return !!o && o !== document.querySelector('#mic') && o.closest('.orb-slot') && getComputedStyle(o).position !== 'fixed' && o.getBoundingClientRect().top < 120; })()"));
      await ev("document.querySelector('#load-demo').click()");
      await until(() => ev("document.querySelector('#next-count').textContent === '7'"), 10000, "demo load");
      check("sample history loads and 7 next actions appear", true);
      check("next actions are decisions, not repeated task text", await ev("[...document.querySelectorAll('#next-list .card-title')].every(t => !/^Please |^Run |^Write /.test(t.textContent))"));
      await ev("document.querySelector('#suggestions [data-ask]').click()");
      check("suggestion fills the box and does not send", (await val()) === "What's unfinished?" && (await asks()) === 0);
      await ev("document.querySelector('#send').click()");
      await until(() => ev(`document.querySelectorAll('${ANSWER}').length >= 1`), 10000, "answer");
      check("Send submits once and an evidence answer appears", (await asks()) === 1 && await ev(`document.querySelector('${ANSWER}').textContent.includes('Still open')`));
      await ev(`document.querySelector('${ANSWER} details.asky-technical').open = true`);
      check("answer items expand to show source", await ev(`document.querySelector('${ANSWER} .asky-technical-value').textContent.length > 20`));
      await shot("desktop-1366.png");
    }],

    ["voice (simulated recognition)", 26, async () => {
      await reset();
      const sent0 = await asks();
      await typeInto("Typed first.");
      await ev("document.querySelector('#mic').click()");
      await until(async () => (await state()) === "listening", 3000, "listening");
      check("mic shows listening state", await ev("document.querySelector('#mic').getAttribute('aria-pressed') === 'true'"));
      await ev("__fake.emit([['hello wor', false]])");
      check("interim words appear after typed text", (await val()) === "Typed first. hello wor", await val());
      await ev("__fake.emit([['hello world', true]])");
      check("interim→final replaces, no duplicate words", (await val()) === "Typed first. hello world", await val());
      await ev("__fake.emit([['hello world', true], ['this is', false]])");
      await ev("__fake.speechEnd()");
      check("pause shows 'still listening', not stopped", (await state()) === "processing_speech");
      // 21 s is longer than every limit the app used to impose (2.5 s, then optional 5/10/20 s).
      // The app now has no timeout at all; this only shows that none was reintroduced.
      await wait(21000);
      check("21 s natural pause (beyond former 20 s option): still listening, nothing sent", (await ev("ASKYVoice.listening")) && (await asks()) === sent0, await state());
      await ev("__fake.emit([['hello world', true], ['this is a test', true]])");
      const before = await ev("__fake.instances.length");
      const inst0 = await ev("ASKYVoice.session.instance");
      await ev("__fake.disconnect()");
      // Synchronise on the CURRENT instance being confirmed healthy, not on a possibly stale state.
      await until(() => ev(`(() => { const s = ASKYVoice.session; return !!s && s.instance === ${inst0} + 1 && !s.recovering && s.currentHealthy && ASKYVoice.state === 'listening'; })()`),
                  3000, "replacement instance confirmed healthy");
      check("[sync] one replacement instance, confirmed healthy before continuing", (await ev("__fake.instances.length")) === before + 1);
      check("unexpected disconnect: recovers with one new session, words kept", (await val()) === "Typed first. hello world this is a test", await val());
      await ev("__fake.emit([['and again', true]])");
      check("continued dictation adds words without loss or repeats", (await val()) === "Typed first. hello world this is a test and again", await val());
      // Failure right after a recovery: the healthy instance's delayed callbacks must not count.
      await ev("__fake.failStart = true");
      const b2 = await ev("__fake.instances.length");
      // The previous recovery must be confirmed before this failure, or the check would be meaningless.
      await until(() => ev("!!ASKYVoice.session && !ASKYVoice.session.recovering && ASKYVoice.session.currentHealthy"), 3000, "current session confirmed");
      await ev("__fake.disconnect('network')");
      await until(async () => (await state()) === "interrupted", 3000, "interrupted");
      await wait(600);   // give any wrong extra restarts time to appear before counting
      const tries = (await ev("__fake.instances.length")) - b2;
      check("failing service: exactly one recovery attempt, then interrupted", tries === 1, tries + " attempts " + await ev(`JSON.stringify(__fake.instances.slice(${b2 - 1}).map(i => i.log.join(',')))`));
      check("interrupted: words kept, mic offers to continue", (await val()) === "Typed first. hello world this is a test and again" && await ev("document.querySelector('#mic').getAttribute('aria-label') === 'Continue dictation'"));
      // Stale callback from a replaced instance must not change the current state.
      await ev("__fake.instances[" + b2 + "]?.onstart?.(); __fake.instances[" + (b2 - 1) + "]?.onresult?.({resultIndex:0, results:[Object.assign([{transcript:'STALE'}],{isFinal:true})]})");
      check("stale callbacks from replaced sessions are ignored", (await state()) === "interrupted" && !(await val()).includes("STALE"), await state());
      check("no voice event so far has sent anything", (await asks()) === sent0);
      await ev("__fake.failStart = false");
      await ev("document.querySelector('#mic').click()");
      await until(async () => (await state()) === "listening", 3000, "listening again");
      await ev("__fake.emit([['open kiro ween in the ask why app', true]])");
      check("resume dictation after interruption keeps earlier words", (await val()).startsWith("Typed first. hello world this is a test and again open Kiroween"), await val());
      check("terms fixed in context: Kiroween, Ask Y", (await val()).endsWith("open Kiroween in the Ask Y app"), await val());
      await pressEnter();
      check("Enter while dictating does not send", (await asks()) === sent0);
      await ev("document.querySelector('#mic').click()");
      await until(async () => ["review", "idle"].includes(await state()), 3000, "stopped");
      check("stop fills the composer and does not send", (await asks()) === sent0 && (await val()).endsWith("Ask Y app"));
      check("review lists term fixes with an undo", await ev("document.querySelectorAll('#voice-review .term-fix').length === 2"));
      await ev("document.querySelector('#voice-review .term-fix button').click()");
      check("user can keep the word as heard", (await val()).includes("kiro ween") && (await val()).endsWith("Ask Y app"), await val());
      await typeInto("I will ask why it failed and kero said so");
      await ev("document.querySelector('#mic').click()"); await until(async () => (await state()) === "listening", 3000, "l");
      await ev("__fake.emit([['ask why it failed', true]])");
      await ev("document.querySelector('#mic').click()"); await until(async () => (await state()) !== "listening", 3000, "s");
      check("legitimate words are not replaced", (await val()) === "I will ask why it failed and kero said so ask why it failed", await val());
      await typeInto("");
      await ev("document.querySelector('#voice-orb').click()");
      await until(async () => (await state()) === "listening", 3000, "orb listening");
      check("orb shows listening", await ev("document.querySelector('#orb-label').textContent.startsWith('Listening')"));
      await ev("__fake.emit([['what is unfinished in kw', true]])");
      await ev("document.querySelector('#voice-orb').click()");
      await until(async () => (await state()) === "review", 3000, "orb review");
      check("orb stop fills the composer, does not send", (await asks()) === sent0 && (await val()) === "what is unfinished in KW", await val());
      await ev("document.querySelector('#voice-orb').click()");
      await until(async () => (await state()) === "listening", 3000, "orb again");
      check("tapping the orb in review keeps dictating instead of sending", (await asks()) === sent0);
      await ev("__fake.emit([['please', true]])");
      await ev("document.querySelector('#voice-orb').click()");
      await until(async () => (await state()) === "review", 3000, "orb review 2");
      await wait(1500);
      check("AUTO-FILL NEVER AUTO-SEND: after all voice events, 0 voice submissions", (await asks()) === sent0 && (await val()) === "what is unfinished in KW please", await val());
      await ev("document.querySelector('#send').click()");
      await until(() => ev("document.querySelectorAll('.message-row.user .msg-state').length && [...document.querySelectorAll('.message-row.user .msg-state')].pop().textContent.includes('Received')"), 10000, "voice send");
      await until(async () => (await ev("__fake.spoken.length")) > 0, 5000, "speaking");
      check("explicit Send submits the reviewed voice text; reply is spoken", (await asks()) === sent0 + 1);
      check("original wording kept with the sent message", await ev("[...document.querySelectorAll('.message-row.user')].pop().textContent.includes('Spoken')"));
      await typeInto("Typed then Enter");
      await pressEnter();
      await until(async () => (await chatTexts()).includes("Typed then Enter"), 8000, "enter send");
      check("Enter submits typed text (owner-approved), Shift+Enter is a new line", (await asks()) === sent0 + 2 &&
            await (async () => { await typeInto("a"); await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 });
                                 await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 }); return (await asks()) === sent0 + 2; })());
    }],

    ["failed submission, lost response, duplicates", 4, async () => {
      await reset();
      await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/ask*", requestStage: "Request" }] });
      const failHandler = (m) => { if (m.method === "Fetch.requestPaused") send("Fetch.failRequest", { requestId: m.params.requestId, errorReason: "ConnectionRefused" }).catch(() => {}); };
      handlers.push(failHandler);
      try {
        await typeInto("A message that must not be lost");
        await ev("document.querySelector('#send').click()");
        await until(() => ev("!document.querySelector('#notice').hidden && document.querySelector('#notice').textContent.includes('still in the box')"), 8000, "failure notice");
        check("failed send: text stays in the box and in the saved draft", (await val()) === "A message that must not be lost" && await ev("JSON.parse(localStorage.getItem('asky-kw-draft-v2')).text === 'A message that must not be lost'"));
      } finally { handlers.splice(handlers.indexOf(failHandler), 1); await send("Fetch.disable"); }
      await until(() => ev("!document.querySelector('#send').disabled"), 8000, "send re-enabled after reconnect");
      await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/ask*", requestStage: "Response" }] });
      const dropHandler = (m) => { if (m.method === "Fetch.requestPaused") send("Fetch.failRequest", { requestId: m.params.requestId, errorReason: "ConnectionReset" }).catch(() => {}); };
      handlers.push(dropHandler);
      try {
        await ev("document.querySelector('#send').click()");
        await until(() => ev("document.querySelector('#notice').textContent.includes('confirm')"), 8000, "lost notice");
      } finally { handlers.splice(handlers.indexOf(dropHandler), 1); await send("Fetch.disable"); }
      await until(() => ev("!document.querySelector('#send').disabled"), 8000, "send re-enabled");
      check("lost response: server stored it once, text still in the box", (await chatTexts()).filter(x => x === "A message that must not be lost").length === 1 && (await val()) === "A message that must not be lost");
      await ev("document.querySelector('#send').click(); document.querySelector('#send').click(); document.querySelector('#send').click();");
      await until(() => ev("[...document.querySelectorAll('.message-row.user .msg-state')].pop()?.textContent.includes('Received')"), 8000, "retry");
      check("retry after lost response is not stored twice (and triple click sends once)", (await chatTexts()).filter(x => x === "A message that must not be lost").length === 1, (await asks()) + " fetch calls");
      check("retry reports 'received earlier'", await ev("[...document.querySelectorAll('.msg-state')].pop().textContent.includes('earlier')"));
    }],

    ["drafts across refresh, interruption and restart", 7, async () => {
      await reset();
      await typeInto("Draft that survives a refresh");
      await ev("Object.defineProperty(document, 'visibilityState', {value:'hidden', configurable:true}); document.dispatchEvent(new Event('visibilitychange'))");
      check("mobile interruption: draft saved immediately when the page is hidden", await ev("JSON.parse(localStorage.getItem('asky-kw-draft-v2')).text === 'Draft that survives a refresh'"));
      await open();
      check("browser refresh: draft restored", (await val()) === "Draft that survives a refresh");
      // Was: count >= 3 measured right after open(), before loadChat had finished (White receipt 22d09d6641a74f0f).
      const rr = await restored();
      check("browser refresh: conversation restored from Ask Y (exact ordered server text)", rr.same && rr.server >= 3, JSON.stringify(rr));
      await ev(`localStorage.setItem('asky-kw-outbox-v2', JSON.stringify({client_id:'recover-${Date.now()}', text:'Sent before closing', meta:{}, state:'sending'}))`);
      await open();
      // Was sampled right after open(), which returns once /api/status answers. The outbox check runs
      // later in startup (refresh → loadChat → recoverOutbox); until then the notice still reads
      // "Your unsent message was restored." Wait for startup to finish, then assert the same thing.
      await restored();
      check("session recovery: unconfirmed message offered back, not lost", await ev("document.documentElement.dataset.askyStartup === 'done' && document.querySelector('#question').value === 'Draft that survives a refresh' && document.querySelector('#notice').textContent.includes(\"didn't reach\")"));
      const textsBefore = await domUserTexts();
      await t.restartServer();
      await open();
      const rs = await restored();
      check("server restart: conversation and draft still there", rs.same && JSON.stringify(await domUserTexts()) === JSON.stringify(textsBefore) && (await val()) === "Draft that survives a refresh", JSON.stringify(rs));
      const long = "L".repeat(16000) + " end";
      await typeInto(long);
      await ev("document.querySelector('#send').click()");
      await until(async () => (await chatTexts()).includes(long), 10000, "long message");
      check("16,000-character message stored complete through the UI", true);
      await typeInto("x".repeat(169001));
      check("over capacity: Send disabled, limit explained, text kept", await ev("document.querySelector('#send').disabled && document.querySelector('#char-count').textContent.includes('169,000') && document.querySelector('#question').value.length === 169001"));
      await typeInto("");
    }],

    ["navigation, panels, advanced", 5, async () => {
      await reset();
      await ev("document.querySelector('#nav [data-view=work]').click()");
      check("Unfinished work view lists expandable cards", (await ev("document.querySelectorAll('#view-list > .card').length")) >= 4);
      await ev("const f=document.querySelector('#view-filter'); f.value='weekly'; f.dispatchEvent(new Event('input'))");
      check("filter narrows the list", (await ev("[...document.querySelectorAll('#view-list > .card')].filter(c=>!c.hidden).length")) === 1);
      await ev("document.querySelector('#nav [data-view=ask]').click()");
      await ev("document.querySelector('#rail-toggle').click()");
      // The grid animates for 200 ms: wait for the closed state and a settled width before judging.
      let w = null;
      try { await until(async () => (await ev("document.querySelector('#app').dataset.left")) === "closed" && (w = await ev("Math.round(document.querySelector('#rail').getBoundingClientRect().width)")) < 100 && (await wait(120), w === await ev("Math.round(document.querySelector('#rail').getBoundingClientRect().width)")), 3000, "settled rail"); }
      catch {}
      check("rail collapses to icons (settled width)", w !== null && w < 100, w + "px; grid " + await ev("getComputedStyle(document.querySelector('#app')).gridTemplateColumns"));
      await ev("document.querySelector('#rail-toggle').click()");
      await until(async () => (await ev("document.querySelector('#rail').getBoundingClientRect().width")) > 200, 3000, "rail reopened");
      await ev("document.querySelector('#toggle-info').click()");
      check("details panel collapses; conversation widens", await ev("getComputedStyle(document.querySelector('#info')).display === 'none'"));
      await ev("document.querySelector('#toggle-info').click()");
      await ev("document.querySelector('#sec-advanced').open = true; document.querySelector('#show-journal').click()");
      await until(() => ev("document.querySelector('#advanced-out').textContent.includes('chat.add')"), 5000, "journal");
      check("advanced: change log with revisions on request", true);
    }],

    ["checkpoint download, readback and verify", 4, async () => {
      await reset();
      // Don't delete anything here: Chrome may hold files in this folder open (EPERM). Note what's
      // there now and wait for a new checkpoint file instead.
      const existing = new Set(fs.readdirSync(DL));
      // Import history with one whole-number and one fractional timestamp (synthetic).
      const msg = (id, role, text, ts) => ({ id, author: { role }, create_time: ts, content: { content_type: "text", parts: [text] } });
      const conv = [{ id: "ts-conv", title: "Timestamp check", current_node: "ts-n2", mapping: {
        "ts-root": { id: "ts-root", parent: null, children: ["ts-n1"], message: null },
        "ts-n1": { id: "ts-n1", parent: "ts-root", children: ["ts-n2"], message: msg("ts-m1", "user", "Please check the clock.", 1794992400.0) },
        "ts-n2": { id: "ts-n2", parent: "ts-n1", children: [], message: msg("ts-m2", "assistant", "Done.", 1794992400.25) } } }];
      const body = JSON.stringify(conv).replace('"create_time":1794992400,', '"create_time":1794992400.0,');
      const imp = await fetch(t.origin() + "/api/import?synthetic=1", { method: "POST", headers: { "X-ASKY": "1" }, body });
      if (!imp.ok) throw new Error("timestamp import failed: " + imp.status);
      await ev("ASKYApp.refresh()");
      await ev("document.querySelector('#save-checkpoint').click()");
      await until(() => ev("document.querySelector('#ckpt-status').textContent.includes(\"hasn't been verified\")"), 8000, "created");
      check("created checkpoint is not counted as a backup", true);
      const file = await until(() => fs.readdirSync(DL).find(f => f.startsWith("ask-y-checkpoint-") && f.endsWith(".json") && !existing.has(f)), 8000, "download");
      const raw = fs.readFileSync(path.join(DL, file), "utf8");
      // The sample history has whole-number timestamps (e.g. 1794992400.0). The browser must keep the
      // server's bytes; re-serializing would print 1794992400 and break the digest.
      const integral = /"timestamp": ?1794992400\.0[,}]/.test(raw), fractional = /"timestamp": ?1794992400\.25[,}]/.test(raw);
      check("downloaded file keeps the server's exact numbers (integral floats as N.0)", integral, (raw.match(/"timestamp": ?[\d.]+/) || [""])[0]);
      const doc = await send("DOM.getDocument");
      const node = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#resume-input" });
      await ev("document.querySelector('#resume-input').dataset.mode = 'verify'");
      await send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [path.join(DL, file)] });
      await until(() => ev("document.querySelector('#ckpt-status').textContent.includes('Last verified backup') || document.querySelector('#ckpt-plan').textContent.includes(\"can't be used\")"), 8000, "verify result");
      check("downloaded file verifies (digest intact) and counts as a backup", await ev("document.querySelector('#ckpt-status').textContent.includes('Everything is covered')"),
            await ev("document.querySelector('#ckpt-plan').textContent.slice(0, 160)"));
      check("fractional timestamps were also exported unchanged", fractional);
    }],

    ["tablet layout", 3, async () => {
      await reset();
      await view(820, 1180, true); await wait(400);
      check("tablet: details panel is a closed drawer", await ev("getComputedStyle(document.querySelector('#info')).visibility === 'hidden'"));
      await ev("document.querySelector('#toggle-info').click()");
      await until(() => ev("getComputedStyle(document.querySelector('#info')).visibility === 'visible'"), 3000, "drawer open").catch(() => {});
      check("tablet: drawer opens", await ev("getComputedStyle(document.querySelector('#info')).visibility === 'visible'"));
      await wait(300); await shot("tablet-820-drawer.png");
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until(() => ev("getComputedStyle(document.querySelector('#info')).visibility === 'hidden'"), 3000, "drawer closed").catch(() => {});
      check("tablet: Escape closes the drawer", await ev("getComputedStyle(document.querySelector('#info')).visibility === 'hidden'"));
    }],

    ["phone layout", 5, async () => {
      await view(390, 844, true); await wait(400);
      await reset();
      check("phone: no horizontal scrolling", await ev("document.documentElement.scrollWidth <= window.innerWidth"));
      const mg = await ev("['#asky-add-file','#mic','#send'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.height), Math.round(r.right)]; })");
      check("phone: composer controls 46px, in order, on screen", mg[0][0] < mg[1][0] && mg[1][0] < mg[2][0] && mg.every(g => g[1] === 46) && mg[2][2] <= 390, JSON.stringify(mg));
      check("phone: conversation keeps the full width", (await ev("document.querySelector('#chat-scroll').getBoundingClientRect().width")) >= 380);
      await shot("phone-390.png");
      await ev("document.querySelector('#open-rail').click()");
      await until(() => ev("getComputedStyle(document.querySelector('#rail')).visibility === 'visible'"), 3000, "menu").catch(() => {});
      check("phone: menu opens navigation drawer", await ev("getComputedStyle(document.querySelector('#rail')).visibility === 'visible'"));
      await wait(300); await shot("phone-390-menu.png");
      await ev("document.querySelector('#backdrop').click()");
      await until(() => ev("getComputedStyle(document.querySelector('#rail')).visibility === 'hidden'"), 3000, "menu closed").catch(() => {});
      check("phone: tapping outside closes it", await ev("getComputedStyle(document.querySelector('#rail')).visibility === 'hidden'"));
    }],

    ["unsupported speech recognition and page errors", 2, async () => {
      await view(1366, 900); await wait(300);
      await reset();
      await ev("delete window.SpeechRecognition; delete window.webkitSpeechRecognition");
      await ev("document.querySelector('#mic').click()");
      check("no speech recognition: clear message, orb shows error", await ev("document.querySelector('#notice').textContent.includes(\"isn't available\") && document.querySelector('#voice-orb').dataset.state === 'error'"));
      check("no page errors during the whole run", errors.length === 0, errors.slice(0, 3).join(" | "));
    }],
  ]; }
};
