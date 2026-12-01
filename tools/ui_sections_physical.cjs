"use strict";
/*
 * Browser acceptance for Owner X's physical Phase 1 acceptance corrections (Dec 1 review of the
 * vfix4 snapshot, manifest C30E51E9…9A58). Appended by tools/ui_sections.cjs before its last section.
 * Same rules: declared counts; failures, errors and NOT_RUN are reported per section.
 * Speech and recognition are test doubles; real microphone, speakers and voices stay owner-tested.
 */
module.exports = function physical(t) {
  const { check, until, wait, ev, send, view, val, state, asks, typeInto, fs, path, DL } = t;
  const open = () => t.open();
  const snap = () => ev("ASKYVoice.playback.snapshot()");
  const ANSWER = ".message-row.assistant:not(.pending-row)";
  async function reset() {
    await ev("window.__fake.failStart = false; window.__fake.holdStart = false; window.__fake.partMs = 400; ASKYVoice.stop(); ASKYVoice.playback.setRate(1); if (ASKYVoice.listening) ASKYVoice.stopListening();");
    await until(async () => !(await ev("ASKYVoice.listening")), 3000, "dictation stopped");
    await ev("document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.querySelector('#nav [data-view=ask]').click(); ASKYVoice.setState('idle')");
    await typeInto("");
  }
  const rect = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, vis: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }; })()`);
  const flushDraft = () => ev("window.dispatchEvent(new Event('pagehide'))");   // what the browser does before a refresh
  const noticeText = () => ev("document.querySelector('#notice').hidden ? '' : document.querySelector('#notice').textContent");
  async function newDownload(existing) {
    return until(() => fs.readdirSync(DL).find(f => f.startsWith("ask-y-checkpoint-") && f.endsWith(".json") && !existing.has(f)), 8000, "download");
  }

  return [
    ["physical: wide composer, clear X, cleared draft stays cleared, restored size", 9, async () => {
      await view(1366, 900, false); await wait(300); await reset();
      const ws = await rect("#workspace"), comp = await rect("#question-form"), h0 = (await rect("#question")).h;
      check("composer spans the central area (within 60px of the workspace width)", comp.w >= ws.w - 60, Math.round(comp.w) + " of " + Math.round(ws.w));
      check("clear X hidden while the box is empty", (await rect("#draft-clear")).vis === false);
      await typeInto("Clear me please");
      await ev(`localStorage.setItem('asky-kw-outbox-v2', JSON.stringify({client_id:'clear-${Date.now()}', text:'Clear me please', meta:{}, state:'failed'}))`);
      const x = await rect("#draft-clear");
      check("clear X appears with text, small, inside the composer", x.vis && x.w <= 32 && x.h <= 32 && x.right <= comp.right && x.y >= comp.y, JSON.stringify(x));
      await ev("document.querySelector('#draft-clear').click()");
      check("X empties the box and removes the saved draft and its unsent copy at once", (await val()) === "" && await ev("localStorage.getItem('asky-kw-draft-v2') === null && localStorage.getItem('asky-kw-outbox-v2') === null"));
      await open(); await t.restored();
      const n1 = await noticeText();
      check("after a refresh the box stays empty, with no 'restored' notice", (await val()) === "" && !/restored|didn't reach|back in the box/i.test(n1), JSON.stringify(n1));
      await typeInto("Deleted by hand"); await flushDraft(); await typeInto(""); await flushDraft();
      await open(); await t.restored();
      const n2 = await noticeText();
      check("deleting the text by hand also stays empty after a refresh, no false notice", (await val()) === "" && !/restored/i.test(n2), JSON.stringify(n2));
      // An expanded multi-line draft keeps its size across a refresh.
      await typeInto(Array.from({ length: 7 }, (_, i) => "Draft line " + (i + 1) + " that the owner dictated").join("\n"));
      await wait(100);
      const h1 = (await rect("#question")).h;
      await flushDraft();
      await open(); await t.restored(); await wait(200);
      const h2 = (await rect("#question")).h;
      check("restored unsent draft comes back at its expanded size", h1 > 120 && Math.abs(h2 - h1) <= 2 && (await val()).startsWith("Draft line 1"), Math.round(h1) + "px → " + Math.round(h2) + "px");
      check("…with the restore notice (a real restore, so the notice is true)", (await noticeText()).includes("unsent message was restored"));
      await ev("document.querySelector('#draft-clear').click()");
      check("clearing shrinks the box back to its empty size and removes the restore notice", Math.abs((await rect("#question")).h - h0) <= 1 && !(await noticeText()).includes("restored"), Math.round((await rect("#question")).h) + " vs " + Math.round(h0));
    }],

    ["physical: voice indicator responds, draggable part slider, natural pauses", 7, async () => {
      await reset();
      await ev("__fake.partMs = 4000; ASKYVoice.toggle({ id: 'label-test', text: 'Label part one.\\nLabel part two.' })");
      await until(async () => (await snap()).status === "playing", 3000, "playing");
      const lbl = await ev("document.querySelector('#orb-label').textContent");
      await ev("document.querySelector('#orb-label').click()");
      const pausedOk = (await snap()).status === "paused" && (await state()) === "paused";
      await ev("document.querySelector('#orb-label').click()");
      check("'Speaking. Tap to pause' indicator itself pauses, then resumes", lbl.startsWith("Speaking") && pausedOk && (await snap()).status === "playing" && await ev("!document.querySelector('#player-slot .sx-player').hidden"), lbl);
      await ev("ASKYVoice.stop()");
      const sent = await asks();
      await ev("document.querySelector('#mic').click()"); await until(async () => (await state()) === "listening", 3000, "listening");
      await ev("__fake.emit([['tap the label to stop', true]])");
      const l2 = await ev("document.querySelector('#orb-label').textContent");
      await ev("document.querySelector('#orb-label').click()");
      await until(async () => !(await ev("ASKYVoice.listening")), 3000, "stopped");
      check("'Listening. Tap to stop' indicator stops dictation; words kept, nothing sent", l2.startsWith("Listening") && (await val()) === "tap the label to stop" && (await asks()) === sent, l2);
      await typeInto(""); await ev("ASKYVoice.setState('idle')");
      // Drag the part slider: the label previews the target; release seeks there (no time is invented).
      const text = "Slider one.\nSlider two.\nSlider three.\nSlider four.\nSlider five.";
      await ev("__fake.partMs = 6000; ASKYVoice.toggle({ id: 'slider-test', text: " + JSON.stringify(text) + " })");
      await until(async () => (await snap()).status === "playing", 3000, "playing");
      const u0 = await ev("__fake.utter.length");
      await ev("{ const r = document.querySelector('.sx-pl-range'); r.value = '3'; r.dispatchEvent(new Event('input')); }");
      check("while dragging, the player shows the target part and does not restart speech", (await ev("document.querySelector('.sx-pl-time').textContent")) === "Part 4 of 5" && (await ev("__fake.utter.length")) === u0 && !(await ev("document.querySelector('.sx-pl-range').disabled")));
      await ev("{ const r = document.querySelector('.sx-pl-range'); r.dispatchEvent(new Event('change')); }");
      await until(async () => (await ev("__fake.utter.length")) > u0, 3000, "seek");
      check("releasing the slider plays from that intermediate part", (await snap()).part === 3 && (await ev("__fake.utter[__fake.utter.length - 1].text")) === "Slider four." && (await ev("document.querySelector('.sx-pl-time').textContent")) === "Part 4 of 5");
      check("speech player shows parts only, never a fake time", !/\d:\d\d/.test(await ev("document.querySelector('.sx-pl-time').textContent")) && (await snap()).duration === null);
      await ev("ASKYVoice.stop()");
      // A real answer is read as separate lines, each ending in punctuation, without source codes.
      if (!(await ev(`document.querySelectorAll('${ANSWER} .speak-btn').length`))) {
        await typeInto("What's unfinished?"); await ev("document.querySelector('#send').click()");
        await until(() => ev(`document.querySelectorAll('${ANSWER} .speak-btn').length >= 1`), 10000, "answer");
      }
      const btn = `[...document.querySelectorAll('${ANSWER}')].find(r => r.textContent.includes('unfinished')) || [...document.querySelectorAll('${ANSWER}')].pop()`;
      await ev("__fake.partMs = 20; __fake.utter.length = 0; (" + btn + ").querySelector('.speak-btn').click()");
      await until(async () => (await ev("__fake.utter.length")) >= 3 && (await snap()).status === "idle", 10000, "answer spoken");
      const spoken = await ev("__fake.utter.map(u => u.text)");
      const written = await ev("(" + btn + ").querySelector('.asky-answer-title').textContent");
      check("answer is spoken line by line with sentence pauses: title first, every part ends in punctuation", spoken[0] === written + "." && spoken.every(s => /[.!?…:;]["')\]]*$/.test(s)), JSON.stringify(spoken.slice(0, 4)));
      check("source codes and list dashes are shown, not read aloud; item text is read", spoken.every(s => !/^- |\[[^\]]+\]$/.test(s)) && spoken.length >= 4, spoken.length + " parts");
    }],

    ["physical: answers return to the conversation from any page", 3, async () => {
      await reset();
      await ev("document.querySelector('#nav [data-view=work]').click()");
      const n0 = await ev(`document.querySelectorAll('${ANSWER}').length`);
      await typeInto("What should I do next?");
      await ev("document.querySelector('#send').click()");
      await until(async () => (await ev(`document.querySelectorAll('${ANSWER}').length`)) > n0, 10000, "answer");
      const inView = async () => { const a = await rect(`${ANSWER}:last-of-type`), c = await rect("#chat-scroll"); return a && a.vis && a.y >= c.y - 2 && a.y < c.bottom - 20 ? { a, c } : null; };
      const seen = await until(inView, 3000, "answer start in view").catch(() => null);
      check("typed question from Unfinished work: back in the conversation, start of the answer in view", (await ev("document.querySelector('#app').dataset.view")) === "ask" && !(await ev("document.querySelector('#chat-scroll').hidden")) && !!seen,
            JSON.stringify(seen || await rect(`${ANSWER}:last-of-type`)));
      await ev("document.querySelector('#nav [data-view=memory]').click()");
      await ev("document.querySelector('#voice-orb').click()"); await until(async () => (await state()) === "listening", 3000, "orb listening");
      await ev("__fake.emit([['any conflicting information', true]])");
      await ev("document.querySelector('#voice-orb').click()"); await until(async () => !(await ev("ASKYVoice.listening")), 3000, "stopped");
      const stillMemory = (await ev("document.querySelector('#app').dataset.view")) === "memory";
      const n1 = await ev(`document.querySelectorAll('${ANSWER}').length`), u1 = await ev("__fake.utter.length");
      await ev("document.querySelector('#send').click()");
      await until(async () => (await ev(`document.querySelectorAll('${ANSWER}').length`)) > n1, 10000, "spoken answer");
      await until(async () => (await ev("__fake.utter.length")) > u1, 3000, "read aloud");
      check("spoken question from Memory (stopped by hand, sent by hand): back in the conversation and read aloud", stillMemory && (await ev("document.querySelector('#app').dataset.view")) === "ask");
      await ev("ASKYVoice.stop()");
      await ev("document.querySelector('#nav [data-view=decisions]').click()");
      await typeInto("x".repeat(169001));
      check("nothing is sent without Send: an over-long draft on another page stays put", (await ev("document.querySelector('#send').disabled")) && (await ev("document.querySelector('#app').dataset.view")) === "decisions");
      await typeInto("");
    }],

    ["physical: local times, checkpoint picker, restore notice", 6, async () => {
      await reset();
      const existing = new Set(fs.readdirSync(DL));
      await ev("document.querySelector('#save-checkpoint').click()");
      const file = await newDownload(existing);
      const cp = JSON.parse(fs.readFileSync(path.join(DL, file), "utf8"));
      const exp = await ev(`(() => { const d = new Date(${JSON.stringify(cp.created_utc)}); const p = n => String(n).padStart(2, '0');
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds()); })()`);
      check("checkpoint file name uses local date and time (file content keeps UTC)", file.startsWith("ask-y-checkpoint-r" + cp.revision + "-" + exp) && /Z$|\+00:00$/.test(cp.created_utc) && !file.includes(cp.created_utc.slice(0, 13)), file + " · " + cp.created_utc);
      await ev("document.querySelector('#sec-advanced').open = true; document.querySelector('#show-journal').click()");
      await until(() => ev("document.querySelector('#advanced-out').textContent.includes('#')"), 5000, "journal");
      check("change log shows local times, not raw UTC stamps", !/\d{4}-\d\d-\d\dT\d\d:\d\d/.test(await ev("document.querySelector('#advanced-out').textContent")));
      // Picker: where supported, it opens in Downloads first and then remembers the folder (id).
      const body = fs.readFileSync(path.join(DL, file), "utf8");
      await ev(`(() => { window.__pick = []; const f = new File([${JSON.stringify(body)}], ${JSON.stringify(file)}, { type: 'application/json' });
        window.showOpenFilePicker = async (o) => { window.__pick.push(o); return [{ getFile: async () => f }]; }; })()`);
      await ev("document.querySelector('[data-action=verify]').click()");
      await until(() => ev("document.querySelector('#ckpt-plan').textContent.includes('intact')"), 8000, "verified via picker");
      const opts = await ev("window.__pick[0]");
      check("verify uses the browser's picker starting in Downloads, remembered per id; file verified", opts && opts.id === "asky-checkpoint" && opts.startIn === "downloads" && (await ev("document.querySelector('#ckpt-status').textContent")).includes("Last verified backup"), JSON.stringify(opts));
      await ev("window.showOpenFilePicker = async () => { throw new DOMException('cancelled', 'AbortError'); }; window.__clicks = 0; window.__origClick = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.id === 'resume-input') window.__clicks++; else window.__origClick.call(this); }");
      await ev("document.querySelector('[data-action=resume]').click()"); await wait(200);
      const cancelled = await ev("window.__clicks") === 0;
      await ev("delete window.showOpenFilePicker; document.querySelector('[data-action=resume]').click()"); await wait(200);
      check("cancelling the picker does nothing; without the picker API the standard chooser opens", cancelled && (await ev("window.__clicks")) === 1 && (await ev("document.querySelector('#resume-input').dataset.mode")) === "resume");
      await ev("HTMLInputElement.prototype.click = window.__origClick");
      // Restore in ShanX Classic: the final success notice is stated and stays after the reload of the conversation.
      await ev("document.querySelector('[data-theme-choice=classic]').click()");
      const doc = await send("DOM.getDocument"); const node = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#resume-input" });
      await ev("document.querySelector('#resume-input').dataset.mode = 'resume'");
      await send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [path.join(DL, file)] });
      await until(() => ev("[...document.querySelectorAll('#ckpt-plan button')].some(b => b.textContent === 'Restore from this file')"), 8000, "plan");
      await ev("[...document.querySelectorAll('#ckpt-plan button')].find(b => b.textContent === 'Restore from this file').click()");
      await until(async () => /restored/i.test(await noticeText()), 8000, "restore notice");
      await wait(1500);
      const msg = await noticeText();
      check("restore success notice is shown and still there after the conversation reloads", msg.startsWith("Checkpoint restored and checked") && (await ev("document.querySelector('#ckpt-plan').textContent")).includes("Restored and checked"), msg);
      const ans = await ev(`[...document.querySelectorAll('${ANSWER} .asky-point-source')].map(s => s.textContent).filter(s => /^\\d{4}-\\d\\d-\\d\\d$/.test(s))`);
      check("answer dates are plain local dates (no UTC time stamps shown)", !(await ev(`[...document.querySelectorAll('${ANSWER}')].some(r => /\\d{4}-\\d\\d-\\d\\dT\\d\\d:/.test(r.textContent))`)), ans.slice(0, 3).join(", "));
    }],

    ["physical: full image preview without cropping; removal kept", 5, async () => {
      await reset();
      await ev(`(async () => { const c = document.createElement('canvas'); c.width = 1200; c.height = 300; const g = c.getContext('2d');
        g.fillStyle = '#2a6'; g.fillRect(0, 0, 1200, 300); g.fillStyle = '#fd4'; g.fillRect(0, 0, 60, 300); g.fillRect(1140, 0, 60, 300);
        const b = await new Promise(r => c.toBlob(r, 'image/png')); await ASKYAttachments.add([new File([b], 'wide-synthetic.png', { type: 'image/png' })]); })()`);
      await until(() => ev("!!document.querySelector('#asky-attachment-tray .asky-image-open img')"), 3000, "thumbnail");
      check("thumbnail shows the whole image (contain, not cropped)", (await ev("getComputedStyle(document.querySelector('#asky-attachment-tray .asky-image-open img')).objectFit")) === "contain");
      await ev("document.querySelector('#asky-attachment-tray .asky-image-open').click()");
      await until(() => ev("document.querySelector('#asky-image-viewer')?.open && document.querySelector('.asky-viewer-img').complete && document.querySelector('.asky-viewer-img').naturalWidth > 0"), 3000, "viewer");
      const im = await rect(".asky-viewer-img");
      check("full image opens in a viewer: whole picture, aspect kept, inside the window", Math.abs(im.w / im.h - 4) < 0.05 && im.x >= 0 && im.y >= 0 && im.right <= 1366 && im.bottom <= 900, JSON.stringify(im));
      check("viewer is labelled and has a focused Close button", (await ev("document.querySelector('#asky-viewer-name').textContent")) === "wide-synthetic.png" && (await ev("document.activeElement.classList.contains('asky-viewer-close')")));
      await ev("document.querySelector('.asky-viewer-close').click()");
      check("Close returns to the composer; the attachment is still there", !(await ev("document.querySelector('#asky-image-viewer').open")) && (await ev("ASKYAttachments.stats().pending")) === 1);
      await ev("document.querySelector('#asky-attachment-tray .asky-file-remove').click()");
      check("Remove still removes it", (await ev("ASKYAttachments.stats().pending")) === 0 && await ev("document.querySelector('#asky-attachment-tray').hidden"));
    }],
  ];
};
