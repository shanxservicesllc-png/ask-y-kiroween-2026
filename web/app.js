"use strict";
/*
 * Ask Y integrated app. Adapted from the established Ask Y app.js and presentation-v04.js
 * (ASKY_PWA_v0.8): same composer behaviour (Enter sends, Shift+Enter new line, retry keeps your
 * text) and answer-card layout, connected to the local Ask Y server.
 * Recovered text is shown with textContent only; it is data, never code.
 *
 * Message states: draft (this browser only) → sending → received (stored by Ask Y) → answered
 * (answer shown here). "Executed" and "verified" never apply: Ask Y does not carry out work and
 * does not verify chat claims.
 * Every message carries a client id bound to its content, so a retry after a lost response is
 * never stored twice, and an edited message is always sent as a new one.
 *
 * AUTO-FILL, NEVER AUTO-SEND: voice only fills the composer. The only ways to submit are the
 * Send button and the Enter key, and both are refused while dictation is still running.
 */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const app = $("#app"), convo = $("#conversation"), welcome = $("#welcome"), scroll = $("#chat-scroll");
  const input = $("#question"), send = $("#send"), notice = $("#notice"), mic = $("#mic");
  const orb = $("#voice-orb"), orbLabel = $("#orb-label"), dialog = $("#settings-dialog");
  const H = { "X-ASKY": "1" };
  const DRAFT = "asky-kw-draft-v2", OUTBOX = "asky-kw-outbox-v2", LAYOUT = "asky-kw-layout";
  const CAPACITY = 169000, WARN_AT = 10000;
  const S = { state: null, status: null, memory: [], prefs: { detail: "standard", speak_replies: "off" },
              busy: false, online: false, view: "ask", voiceMode: null, voiceTurn: false, voice: null, requests: [], submits: 0, replySeq: 0 };
  const narrow = matchMedia("(max-width:680px)"), medium = matchMedia("(max-width:1180px)");

  // ------------------------------------------------------------------ helpers
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; }
  function chip(text, tone) { return el("span", "chip" + (tone ? " " + tone : ""), text); }
  function notify(message, type = "error", tag = "") {
    notice.hidden = !message; notice.textContent = message || "";
    notice.dataset.tag = message ? tag : "";      // "draft": about the message box (cleared with it)
    // Own class names: "info" collided with the details panel's .info (height:100dvh). See app.css.
    notice.className = "notice" + (type === "info" ? " notice-info" : type === "ok" ? " notice-ok" : "");
  }
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, "");
  async function api(path, opts = {}) {
    const t0 = performance.now(); let status = "network error";
    try {
      const r = await fetch(path, { cache: "no-store", ...opts });
      status = r.status;
      const type = r.headers.get("content-type") || "";
      const data = type.includes("json") ? await r.json().catch(() => ({})) : await r.text();
      if (!r.ok) { const err = new Error((data && data.error) || "Ask Y returned an error (" + r.status + ")."); err.status = r.status; err.retryable = !!data?.retryable; throw err; }
      setOnline(true);
      return data;
    } catch (e) {
      if (e instanceof TypeError) { setOnline(false); const t = new Error("Ask Y isn't reachable. Check that it's still running on this computer."); t.lost = true; throw t; }
      throw e;
    } finally {
      S.requests.unshift((opts.method || "GET") + " " + path.split("?")[0] + " → " + status + " (" + Math.round(performance.now() - t0) + " ms)");
      S.requests.length = Math.min(S.requests.length, 25);
      if ($("#sec-advanced").open) renderReqLog();
    }
  }
  const post = (path, body) => api(path, { method: "POST", headers: { ...H, ...(body && !(body instanceof ArrayBuffer) ? { "content-type": "application/json" } : {}) },
                                           body: body instanceof ArrayBuffer ? body : body ? JSON.stringify(body) : "" });
  function setOnline(v) {
    S.online = v;
    $("#status-dot").className = "status-dot " + (v ? "online" : "offline");
    $("#status-text").textContent = v ? "Ready" : "Not reachable";
    // App availability is not intelligence: the header always says answers come from history only.
    $("#header-status").replaceChildren(el("span", "status-dot " + (v ? "online" : "offline")), document.createTextNode(v ? " Ready · history only" : " Offline"));
    updateSend();
  }
  // Owner-facing times are local to this device; stored and exchanged values stay UTC.
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Unknown time";
  function localStamp(d) {   // for file names: 2026-12-01_16-12-05-EST (local time and zone)
    const p = (n) => String(n).padStart(2, "0");
    let zone = "";
    try { zone = (new Intl.DateTimeFormat([], { timeZoneName: "short" }).formatToParts(d).find(x => x.type === "timeZoneName")?.value || "").replace(/[^A-Za-z0-9+-]/g, ""); } catch {}
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "_" + p(d.getHours()) + "-" + p(d.getMinutes()) + "-" + p(d.getSeconds()) + (zone ? "-" + zone : "");
  }
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } },
    set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); return true; }
                catch { notify("This browser couldn't save your draft (storage is full or blocked). Keep this tab open until you send it."); return false; } },
  };

  // ------------------------------------------------------------- layout/panels
  let lastTrigger = null;
  function drawerOpen() { return (narrow.matches && app.dataset.left === "open") || (medium.matches && app.dataset.right === "open"); }
  function syncPanels() {
    const rt = $("#rail-toggle");
    rt.setAttribute("aria-expanded", String(app.dataset.left === "open"));
    rt.setAttribute("aria-label", app.dataset.left === "open" ? "Collapse navigation" : "Expand navigation");
    rt.textContent = app.dataset.left === "open" ? "«" : "»";
    $("#open-rail").setAttribute("aria-expanded", String(narrow.matches && app.dataset.left === "open"));
    $("#toggle-info").setAttribute("aria-expanded", String(app.dataset.right === "open"));
    $("#toggle-info").setAttribute("aria-label", app.dataset.right === "open" ? "Hide details panel" : "Show details panel");
    $("#backdrop").hidden = !drawerOpen();
    renderBadge();
  }
  function setPanel(side, open, trigger) {
    if (open && trigger) lastTrigger = trigger;
    if (narrow.matches && open) { app.dataset.left = side === "left" ? "open" : "closed"; app.dataset.right = side === "right" ? "open" : "closed"; }
    else app.dataset[side] = open ? "open" : "closed";
    syncPanels();
    if (!medium.matches) store.set(LAYOUT, { left: app.dataset.left, right: app.dataset.right });
    if (open && drawerOpen()) setTimeout(() => (side === "left" ? $("#nav .mode") : $("#info-close"))?.focus(), 30);
  }
  function closeDrawers() {
    if (!drawerOpen()) return false;
    if (narrow.matches) app.dataset.left = "closed";
    if (medium.matches) app.dataset.right = "closed";
    syncPanels(); lastTrigger?.focus(); return true;
  }
  function applyResponsive() {
    const saved = store.get(LAYOUT) || {};
    app.dataset.left = narrow.matches ? "closed" : (saved.left || "open");
    app.dataset.right = medium.matches ? "closed" : (saved.right || "open");
    syncPanels();
  }
  narrow.addEventListener("change", applyResponsive); medium.addEventListener("change", applyResponsive);
  $("#rail-toggle").addEventListener("click", () => setPanel("left", app.dataset.left !== "open"));
  $("#open-rail").addEventListener("click", (e) => setPanel("left", true, e.currentTarget));
  $("#toggle-info").addEventListener("click", (e) => setPanel("right", app.dataset.right !== "open", e.currentTarget));
  $("#info-close").addEventListener("click", () => { setPanel("right", false); lastTrigger?.focus(); });
  $("#backdrop").addEventListener("click", closeDrawers);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;   // an open dialog handles its own Escape
    if (window.ASKYVoice?.listening) { window.ASKYVoice.stopListening(); return; }
    if (["speaking", "paused"].includes(window.ASKYVoice?.state)) { window.ASKYVoice.stop(); return; }   // Esc = the player's X
    closeDrawers();
  });

  // ------------------------------------------------------------------- views
  const VIEWS = {
    ask: { title: "Ask Y", eyebrow: "PICK UP WHERE YOU LEFT OFF" },
    work: { title: "Unfinished work", eyebrow: "RECOVERED FROM YOUR HISTORY", intro: "Requests from your chats that aren't confirmed done. Open one to see its source and what happened next." },
    conflicts: { title: "Conflicts", eyebrow: "WHERE YOUR CHATS DISAGREE", intro: "Settings that different conversations give different values for. Ask Y doesn't pick one; you decide under Next actions." },
    memory: { title: "Memory", eyebrow: "WHAT YOU TOLD ASK Y", intro: "Things you asked Ask Y to remember. They're your statements, not checked facts. Corrections keep the original." },
    history: { title: "History", eyebrow: "SEARCH AND IMPORT", intro: "Search every imported message, or add another chat export." },
    decisions: { title: "Decisions", eyebrow: "YOUR CHOICES", intro: "Suggested next steps and what you decided. Recording a decision never carries out the work." },
  };
  function setView(view) {
    if (!VIEWS[view]) view = "ask";
    S.view = view; app.dataset.view = view;
    $$("#nav .mode").forEach(b => { const on = b.dataset.view === view; b.classList.toggle("active", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    const v = VIEWS[view], T = window.ASKYThemes;
    const title = view === "history" ? T.word("historyTitle", v.title) : v.title;
    $("#view-title").replaceChildren(document.createTextNode(title), el("span", "accent", "."));
    $("#view-eyebrow").textContent = v.eyebrow;
    scroll.hidden = view !== "ask"; $("#view-panel").hidden = view === "ask";
    if (view !== "ask") { $("#view-intro").textContent = view === "history" ? T.word("historyIntro", v.intro) : v.intro; $("#view-filter").value = ""; renderView(); }
    if (narrow.matches) closeDrawers();
  }
  $$("#nav .mode").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));
  $("#view-filter").addEventListener("input", filterView);
  function filterView() {
    const q = $("#view-filter").value.trim().toLowerCase(); let shown = 0;
    $$("#view-list > .card").forEach(c => { const hit = !q || c.textContent.toLowerCase().includes(q); c.hidden = !hit; if (hit) shown++; });
    $("#view-list > .filter-empty")?.remove();
    if (q && !shown) $("#view-list").append(el("div", "empty filter-empty", "Nothing matches \"" + q + "\"."));
  }
  const STATUS_WORDS = { OPEN_UNVERIFIED: ["Still open", ""], CLAIMED_DONE_UNVERIFIED: ["Said done, not checked", "gold"],
    STALE_CLAIM: ["Old completion claim", "gold"], CONTESTED_CLAIM: ["Disputed after marked done", "warn"],
    CLAIM_ORDER_UNKNOWN: ["Order unknown", "gray"], SUPERSEDED_CANDIDATE: ["Replaced by your correction", "gray"] };
  const KIND_WORDS = { CONFLICT: "Conflict", CONTESTED_CLAIM: "Disputed", STALE_CLAIM: "Old claim", OPEN_UNVERIFIED: "Still open",
    CLAIM_ORDER_UNKNOWN: "Order unknown", CLAIMED_DONE_UNVERIFIED: "Check result" };
  function kv(pairs) { const dl = el("dl", "kv"); for (const [k, v] of pairs) { if (v === undefined || v === null || v === "") continue; dl.append(el("dt", "", k), el("dd", "", v)); } return dl; }
  function card({ chips = [], title, sub, body = [], cls = "" }) {
    const d = el("details", "card " + cls);
    const s = el("summary"); const top = el("div", "card-top"); chips.forEach(c => top.append(c));
    if (chips.length) s.append(top);
    s.append(el("div", "card-title", title)); if (sub) s.append(el("div", "card-sub", sub));
    d.append(s); const b = el("div", "card-body"); b.append(el("div", "card-body-gap")); body.forEach(x => b.append(x)); d.append(b);
    return d;
  }
  function empty(text, actions = []) { const e = el("div", "empty", text); if (actions.length) { const r = el("div", "btn-row center"); actions.forEach(a => r.append(a)); e.append(r); } return e; }
  function actionButton(label, fn, cls = "secondary-btn") { const b = el("button", cls, label); b.type = "button"; b.addEventListener("click", fn); return b; }
  function taskCard(t) {
    const [word, tone] = STATUS_WORDS[t.status] || [t.status, "gray"];
    const chips = [chip(word, tone)];
    if (t.branch !== "ACTIVE") chips.push(chip("Abandoned branch", "gray"));
    if (t.injection_suspected) chips.push(chip("Contains instruction-like text, shown as data", "warn"));
    const body = [kv([["Asked", t.timestamp_iso ? fmtDate(t.timestamp_iso) : "Time unknown"], ["Conversation", t.title],
                      ["Done claim", t.claim ? t.claim.excerpt + " (" + (t.claim.timestamp_iso ? fmtDate(t.claim.timestamp_iso) : "time unknown") + ")" : "None found"],
                      ["Checked", "No. Ask Y never marks chat claims as verified."]])];
    t.corrections.forEach(c => body.push(kv([["Your correction", c.excerpt]])));
    body.push(el("div", "mono", "Source: " + t.source_ref));
    return card({ chips, title: t.excerpt, sub: t.title + " · " + (t.timestamp_iso ? fmtDate(t.timestamp_iso) : "date unknown"), body });
  }
  function proposalCard(p, compact) {
    const decided = p.confirmation;
    const chips = [chip(KIND_WORDS[p.kind] || p.kind, p.kind === "CONFLICT" || p.kind === "CONTESTED_CLAIM" ? "warn" : "gold")];
    if (decided) chips.push(chip(decided.decision === "CONFIRMED" ? "You confirmed" : "You declined", decided.decision === "CONFIRMED" ? "" : "gray"));
    if (p.injection_suspected) chips.push(chip("Instruction-like text, shown as data", "warn"));
    const row = el("div", "btn-row");
    if (!decided) row.append(actionButton("Confirm", (e) => decide(p, "CONFIRMED", e.currentTarget), "primary-btn"), actionButton("Decline", (e) => decide(p, "DECLINED", e.currentTarget)));
    else row.append(el("span", "info-hint", "Recorded " + fmtDate(decided.decided_utc) + ". Not carried out: Ask Y doesn't run work."));
    return card({ chips, title: p.action, sub: compact ? p.reason : null, cls: decided ? "decided" : "",
                  body: [kv([["Why", p.reason], ["Related", p.title]]), row, el("div", "mono", "Evidence: " + p.evidence_refs.join(", "))] });
  }
  async function decide(p, decision, btn) {
    btn.disabled = true; const label = btn.textContent; btn.textContent = "Recording…";
    try { await post("/api/confirm", { proposal_id: p.id, decision }); notify((decision === "CONFIRMED" ? "Confirmed" : "Declined") + ": " + p.action + ". Recorded only; nothing was carried out.", "ok"); await refresh(); }
    catch (e) { notify("Couldn't record that decision: " + e.message); btn.disabled = false; btn.textContent = label; }
  }
  function renderView() {
    const list = $("#view-list"), extra = $("#view-extra"); list.replaceChildren(); extra.replaceChildren();
    $("#view-tools").hidden = false;
    const st = S.state; const has = st && st.recovery.conversations.length;
    const noHistory = () => list.append(empty("No history yet.", [actionButton("Load sample history", loadDemo, "primary-btn"), actionButton("Import a chat export", pickImport)]));
    if (S.view === "work") {
      if (!has) return noHistory();
      const active = st.recovery.tasks.filter(t => t.branch === "ACTIVE" && t.status !== "SUPERSEDED_CANDIDATE");
      const other = st.recovery.tasks.filter(t => !active.includes(t));
      if (!st.recovery.tasks.length) list.append(empty("No unfinished requests found."));
      active.forEach(t => list.append(taskCard(t)));
      if (other.length) { list.append(el("div", "view-section-title", "REPLACED OR ON ABANDONED BRANCHES (" + other.length + ")")); other.forEach(t => list.append(taskCard(t))); }
    } else if (S.view === "conflicts") {
      if (!has) return noHistory();
      if (!st.recovery.conflicts.length) list.append(empty("Your conversations don't disagree on anything Ask Y can detect."));
      st.recovery.conflicts.forEach(c => list.append(card({ chips: [chip("Conversations disagree", "warn")], title: "\"" + c.subject + "\"",
        sub: c.claims.map(a => a.conversation_id + " says " + a.value).join(" · "),
        body: c.claims.map(a => kv([["Conversation", a.conversation_id], ["Says", a.value], ["Message", a.excerpt], ["When", a.timestamp_iso ? fmtDate(a.timestamp_iso) : "Unknown"], ["Source", a.source_ref]])).concat([el("p", "info-hint", c.note)]) })));
    } else if (S.view === "memory") {
      const form = el("form", "memory-form"); const inp = el("input"); inp.placeholder = "Something Ask Y should remember"; inp.setAttribute("aria-label", "Something Ask Y should remember");
      const add = el("button", "primary-btn", "Remember"); add.type = "submit"; form.append(inp, add);
      form.addEventListener("submit", async (e) => { e.preventDefault(); if (!inp.value.trim()) return; add.disabled = true;
        try { const m = await post("/api/memory", { action: "add", text: inp.value }); notify(m.duplicate ? "Ask Y already remembers that." : "Saved to memory.", "ok"); inp.value = ""; await refresh(); }
        catch (err) { notify("Couldn't save that: " + err.message + " Your text is still in the box."); } finally { add.disabled = false; } });
      extra.append(form);
      if (!S.memory.length) list.append(empty("Nothing remembered yet. Add something above, or say \"remember that…\" in the conversation."));
      S.memory.forEach(m => list.append(memoryCard(m)));
    } else if (S.view === "history") {
      $("#view-tools").hidden = true;
      const form = el("form", "history-form"); const inp = el("input"); inp.type = "search"; inp.placeholder = "Search all imported messages"; inp.maxLength = 200; inp.setAttribute("aria-label", "Search all imported messages");
      const go = el("button", "primary-btn", "Search"); go.type = "submit"; form.append(inp, go);
      const results = el("div", "view-list"); results.id = "search-results";
      form.addEventListener("submit", async (e) => { e.preventDefault(); if (!inp.value.trim()) return; go.disabled = true; results.replaceChildren(el("div", "empty", "Searching…"));
        try { const d = await api("/api/search?q=" + encodeURIComponent(inp.value.trim())); results.replaceChildren();
          if (!d.hits.length) results.append(empty("No messages mention \"" + inp.value.trim() + "\"."));
          d.hits.forEach(h => results.append(card({ chips: [chip({ user: "You said", assistant: "Assistant said", tool: "Pasted content" }[h.role] || h.role, "gray")].concat(h.injection_suspected ? [chip("Instruction-like text, shown as data", "warn")] : []),
            title: h.excerpt, sub: h.title + " · " + (h.timestamp_iso ? fmtDate(h.timestamp_iso) : "time unknown"),
            body: [kv([["Status", "A quote from your history, not a checked fact"], ["Source file status", h.source_status]]), el("div", "mono", "Source: " + h.source_ref)] }))); }
        catch (err) { results.replaceChildren(empty("Search failed: " + err.message)); } finally { go.disabled = false; } });
      const imp = el("div", "btn-row"); imp.append(actionButton("Import a chat export", pickImport));
      if (!has) imp.append(actionButton("Load sample history", loadDemo, "primary-btn"));
      const syn = el("label", "check"); const cb = el("input"); cb.type = "checkbox"; cb.id = "chk-syn"; syn.append(cb, document.createTextNode("The file I import contains only made-up data"));
      extra.append(form, results, imp, syn);
      if (has) { list.append(el("div", "view-section-title", "IMPORTED CONVERSATIONS (" + st.recovery.conversations.length + ")"));
        st.recovery.conversations.forEach(c => list.append(card({ chips: [chip(c.events + " messages", "gray")].concat(c.truncated ? [chip("Only the first 100 messages are analysed", "gold")] : []), title: c.title,
          body: [kv([["Requests", c.counts.directive_candidates], ["Corrections", c.counts.correction_candidates], ["Done claims", c.counts.assistant_completion_claims]]), el("div", "mono", "Conversation id: " + c.conversation_id)] }))); }
    } else if (S.view === "decisions") {
      if (!has) return noHistory();
      const open = st.proposals.filter(p => !p.confirmation), done = st.proposals.filter(p => p.confirmation);
      list.append(el("div", "view-section-title", "WAITING FOR YOU (" + open.length + ")"));
      if (!open.length) list.append(empty("No decisions waiting."));
      open.forEach(p => list.append(proposalCard(p)));
      list.append(el("div", "view-section-title", "DECIDED (" + done.length + ")"));
      done.forEach(p => list.append(proposalCard(p)));
      const ck = S.status?.continuity;
      if (ck?.history?.length) { list.append(el("div", "view-section-title", "CHECKPOINTS"));
        ck.history.forEach(h => list.append(card({ chips: [chip(h.verified_utc ? "Verified" : "Created, not verified", h.verified_utc ? "" : "gold")], title: "Revision " + h.revision + " · " + fmtDate(h.created_utc),
          sub: Object.entries(h.counts).map(([k, v]) => v + " " + k).join(" · "), body: [el("div", "mono", "Digest " + h.digest)] }))); }
    }
    filterView();
  }
  function memoryCard(m) {
    const body = [kv([["Original", m.text], ["Corrected to", m.corrected_text], ["Where it came from", m.origin], ["Added", fmtDate(m.created_utc)],
                      ["Corrected", m.corrected_utc ? fmtDate(m.corrected_utc) : ""], ["Checked", "No. This is what you said, not a verified fact."]])];
    const form = el("form", "memory-form"); const inp = el("input"); inp.value = m.corrected_text || m.text; inp.setAttribute("aria-label", "Corrected text");
    const save = el("button", "secondary-btn", "Save correction"); save.type = "submit";
    const del = actionButton("Forget", async () => { del.disabled = true; try { await post("/api/memory", { action: "forget", memory_id: m.memory_id }); notify("Forgotten. An older checkpoint won't bring it back unless you choose to.", "ok"); await refresh(); } catch (e) { notify("Couldn't forget that: " + e.message); del.disabled = false; } }, "danger-btn");
    form.addEventListener("submit", async (e) => { e.preventDefault(); save.disabled = true; try { await post("/api/memory", { action: "correct", memory_id: m.memory_id, text: inp.value }); notify("Correction saved. The original is kept.", "ok"); await refresh(); } catch (err) { notify("Couldn't save the correction: " + err.message); save.disabled = false; } });
    form.append(inp, save, del); body.push(form);
    return card({ chips: [chip(m.corrected_text ? "Corrected by you" : "You told me", m.corrected_text ? "gold" : "")], title: m.corrected_text || m.text, sub: m.origin, body });
  }

  // -------------------------------------------------------------- info panel
  let micPermission = "unknown";
  function browserCaps() {
    const V = window.ASKYVoice;
    return [{ name: "Voice input", state: !V?.canListen ? "not_connected" : micPermission === "denied" ? "denied" : "ready",
              detail: !V?.canListen ? "This browser has no speech recognition. Typing works." : micPermission === "denied" ? "Microphone permission is blocked for this page." : V.where },
            { name: "Spoken replies", state: V?.available ? "ready" : "not_connected", detail: V?.available ? voiceSummary() : "This browser can't read text aloud." }];
  }
  function voiceSummary() {
    const r = window.ASKYVoice?.voices.resolve();
    if (!r?.voice) return "No usable voice: " + (r?.reason === "online_only" ? "only online voices are offered, and Ask Y won't use one unless you choose it in Settings."
      : r?.reason === "loading" ? "the browser hasn't loaded its voices yet."
      : r?.reason === "none_allowed" ? "this browser offers no Google voices, and Ask Y uses Google voices only." : "no local voice on this device.") + " Replies are shown as text. This is speech only; it is not an AI model.";
    return "Browser voice: " + r.voice.name + (r.online ? " (online, chosen by you: reply text is sent to that service)" : " (on this device)") + ". This is speech only; it is not an AI model.";
  }
  // Four separate answers to "what is connected?" (section 11). Plain words; details live in Advanced.
  function renderConnectivity() {
    const st = S.state, n = st ? st.recovery.conversations.length : 0, c = S.status?.connectivity || {};
    const rows = [
      [S.online ? "On" : "Off", S.online ? "" : "warn", "Ask Y app", S.online ? "Running on this computer." : "Not reachable right now."],
      [n ? "Loaded" : "Empty", n ? "" : "gray", "Your history", n ? n + " conversations imported." : "Nothing imported yet."],
      [c.reasoning?.connected ? "On" : "Not connected", c.reasoning?.connected ? "" : "gray", "AI reasoning", c.reasoning?.detail || "No AI model is connected. Answers come from your history only."],
      [c.x13?.connected ? "On" : "Not connected", c.x13?.connected ? "" : "gray", "X13 systems", c.x13?.detail || "HemiSync, WQE, Infinity Sync and Commander are not connected yet."],
    ];
    const ul = $("#conn-list"); ul.replaceChildren();
    for (const [w, tone, name, detail] of rows) { const li = el("li"); li.dataset.conn = name; li.append(chip(w, tone), el("span", "", name + ": " + detail)); ul.append(li); }
    $("#header-status").replaceChildren(el("span", "status-dot " + (S.online ? "online" : "offline")), document.createTextNode(S.online ? " Ready · history only" : " Offline"));
  }
  function renderBadge() { const n = S.state ? S.state.proposals.filter(p => !p.confirmation).length : 0; $("#info-badge").hidden = !(n && app.dataset.right !== "open"); }
  function renderInfo() {
    const st = S.state; const props = st ? st.proposals.filter(p => !p.confirmation) : [];
    $("#next-count").textContent = props.length;
    const list = $("#next-list"); list.replaceChildren();
    if (!st || !st.recovery.conversations.length) list.append(el("p", "info-hint", "Load or import history to get suggestions."));
    else if (!props.length) list.append(el("p", "info-hint", "No decisions waiting."));
    props.slice(0, 5).forEach(p => list.append(proposalCard(p, true)));
    if (props.length > 5) list.append(actionButton("See all " + props.length + " in Decisions", () => setView("decisions"), "plain-button link-btn"));
    const ck = S.status?.continuity;
    let txt = "Checking…";
    if (ck) {
      const v = ck.last_verified, c = ck.last_created;
      txt = v ? "Last verified backup: revision " + v.revision + " (" + fmtDate(v.verified_utc) + "). " : "No verified backup yet. ";
      if (c && (!v || c.digest !== v.digest)) txt += "A checkpoint at revision " + c.revision + " was created but its saved file hasn't been verified. ";
      txt += ck.unverified_changes ? ck.unverified_changes + " change" + (ck.unverified_changes === 1 ? " isn't" : "s aren't") + " covered by a verified backup." : "Everything is covered.";
    }
    $("#ckpt-status").textContent = txt;
    const cc = $("#ckpt-count"); cc.hidden = !(ck && ck.unverified_changes); cc.textContent = ck ? ck.unverified_changes : "";
    renderBadge();
    renderConnectivity();
    const caps = $("#cap-list"); caps.replaceChildren();
    const words = { ready: ["Working", ""], empty: ["Empty", "gray"], not_connected: ["Not connected", "gray"], disabled: ["Turned off", "gray"], denied: ["Blocked", "warn"] };
    for (const c of browserCaps().concat(S.status?.capabilities || [])) { const [w, t] = words[c.state] || [c.state, "gray"]; const li = el("li"); li.append(chip(w, t), el("strong", "", c.name), el("small", "", c.detail)); caps.append(li); }
    const counts = { work: st ? st.recovery.tasks.filter(t => t.branch === "ACTIVE" && t.status !== "SUPERSEDED_CANDIDATE").length : 0,
                     conflicts: st ? st.recovery.conflicts.length : 0, decisions: props.length, memory: S.memory.length };
    const base = { work: ["Requests still open", " open"], conflicts: ["Where chats disagree", " found"], decisions: ["What you've decided", " waiting"], memory: ["What you told Ask Y", " remembered"] };
    for (const k of Object.keys(base)) $("#count-" + k).textContent = counts[k] ? counts[k] + base[k][1] : base[k][0];
    const prov = $("#prov-list"); prov.replaceChildren();
    (st?.provenance.records || []).forEach(r => prov.append(kv([["Source", r.origin], ["Status", r.status], ["Declared made-up", r.declared_synthetic ? "Yes" : "No"], ["SHA-256", r.captured_sha256]])));
    if (!prov.children.length) prov.append(el("p", "info-hint", "No sources imported."));
    $("#adv-revision").textContent = "State revision " + (st?.revision ?? "unknown") + " · app " + (st?.version || "unknown") + " · workspace " + (ck?.workspace_id || "unknown").slice(0, 8);
    if ($("#raw-state").open) $("#raw-json").textContent = JSON.stringify(st?.recovery || {}, null, 1);
  }
  if (navigator.permissions?.query) navigator.permissions.query({ name: "microphone" }).then(p => { micPermission = p.state; p.onchange = () => { micPermission = p.state; renderInfo(); }; renderInfo(); }).catch(() => {});
  $("#sec-advanced").addEventListener("toggle", () => { if ($("#sec-advanced").open) renderReqLog(); });
  $("#raw-state").addEventListener("toggle", () => { if ($("#raw-state").open) $("#raw-json").textContent = JSON.stringify(S.state?.recovery || {}, null, 1); });
  function renderReqLog() { const log = $("#req-log"); log.replaceChildren(); S.requests.forEach(r => log.append(el("li", "", r))); }
  $("#check-lineage").addEventListener("click", async () => {
    const out = $("#advanced-out"); out.textContent = "Checking…";
    try { const d = await api("/api/lineage"); out.textContent = d.inherited.map(i => (i.match ? "MATCH   " : "DIFFERS ") + i.name + "\n  " + i.actual).join("\n"); }
    catch (e) { out.textContent = "Check failed: " + e.message; }
  });
  $("#show-journal").addEventListener("click", async () => {
    const out = $("#advanced-out"); out.textContent = "Loading…";
    try { const d = await api("/api/journal"); out.textContent = "Revision " + d.revision + "\n" + d.journal.map(j => "#" + j.rev + " " + fmtDate(j.utc) + " " + j.op).join("\n"); }
    catch (e) { out.textContent = "Couldn't load the change log: " + e.message; }
  });

  async function refresh() {
    try {
      const [state, status, mem] = await Promise.all([api("/api/state"), api("/api/status"), api("/api/memory")]);
      S.state = state; S.status = status; S.prefs = status.prefs; S.memory = mem.memory;
      const has = state.recovery.conversations.length > 0;
      $("#status-detail").textContent = has ? state.recovery.conversations.length + " conversations imported. Answers come only from them." : "No history imported yet.";
      $("#footer-context").textContent = has ? "Answers come from your history" : "Import history to begin";
      $("#start-row").hidden = has; $("#start-note").hidden = has;
      renderInfo(); if (S.view !== "ask") renderView(); syncPrefs();
    } catch (e) { $("#status-detail").textContent = "Ask Y isn't reachable right now."; notify(e.message + " Your typed text is kept.", "info"); }
  }

  // ------------------------------------------------------------ conversation
  function updateSend() {
    const files = window.ASKYAttachments?.hasPending() === true;
    const n = input.value.length, counter = $("#char-count");
    counter.hidden = n < WARN_AT;
    counter.textContent = n > CAPACITY ? n.toLocaleString() + " characters. Ask Y stores up to " + CAPACITY.toLocaleString() + " per message; split it to send. Your text is kept."
                                       : n.toLocaleString() + " / " + CAPACITY.toLocaleString() + " characters";
    counter.classList.toggle("over", n > CAPACITY);
    send.disabled = S.busy || !S.online || (!input.value.trim() && !files) || n > CAPACITY || !!window.ASKYVoice?.listening;
    $("#draft-clear").hidden = !input.value || S.busy || !!window.ASKYVoice?.listening;   // small X: clear the box
  }
  // Grows with the text up to its CSS max-height (28dvh / 240px desktop, 24dvh / 180px phone), then scrolls inside.
  // restoreHeight: the size the box had when an unsent draft was saved; kept after a refresh until the text is edited.
  let restoreHeight = 0;
  function resizeInput() {
    const max = parseFloat(getComputedStyle(input).maxHeight) || 240;
    input.style.height = "auto";
    input.style.height = Math.min(max, Math.max(56, input.scrollHeight, input.value ? restoreHeight : 0)) + "px";
    if (window.ASKYVoice?.listening) input.scrollTop = input.scrollHeight;   // keep the newest dictated words in view
  }
  function showWelcome() { welcome.hidden = !!convo.querySelector(".message-row"); }
  function scrollDown() { scroll.scrollTop = scroll.scrollHeight; }
  function userRow(text, meta = {}, files = null, stateText = "") {
    const row = el("article", "message-row user"); const wrap = el("div", "user-wrap");
    wrap.append(el("div", "bubble", text));
    if (meta.voice_original && meta.voice_original !== text) {
      const d = el("details", "voice-note"); d.append(el("summary", "", "Spoken, then reviewed")); d.append(el("div", "", "Heard: “" + meta.voice_original + "”"));
      if (meta.voice_changes?.length) d.append(el("div", "", "Term fixes you kept: " + meta.voice_changes.join(", ")));
      wrap.append(d);
    } else if (meta.voice_original) wrap.append(el("div", "voice-note", "Spoken"));
    if (files?.length || meta.attachments?.length) window.ASKYAttachments?.renderMessage(wrap, files || meta.attachments);
    const st = el("div", "msg-state", stateText); st.setAttribute("role", "status"); wrap.append(st);
    row.append(wrap); convo.append(row); showWelcome(); scrollDown(); return row;
  }
  const setRowState = (row, text, cls = "") => { const s = row?.querySelector(".msg-state"); if (s) { s.textContent = text; s.className = "msg-state " + cls; } };
  function assistantRow(answer, plainText) {
    const row = el("article", "message-row assistant"); const avatar = el("div", "avatar", "Y"); avatar.setAttribute("aria-label", "Ask Y");
    const wrap = el("div"); const bubble = el("div", "bubble");
    if (answer) renderAnswer(bubble, answer); else bubble.textContent = plainText;
    wrap.append(bubble);
    const actions = el("div", "message-actions");
    // The whole answer is spoken (no length limit; see speechText); the written answer itself is not changed.
    const speakText = answer ? speechText(answer) : plainText;
    const playId = "reply-" + (++S.replySeq);
    const listen = el("button", "speak-btn", "🔊 Listen"); listen.type = "button"; listen.dataset.playId = playId;
    listen.setAttribute("aria-label", "Listen to this answer"); listen.setAttribute("aria-pressed", "false");
    // Same answer: play → pause → resume … Never restarts. Another answer: ends this one first.
    listen.addEventListener("click", () => window.ASKYVoice?.toggle({ id: playId, text: speakText, label: answer?.title || "Ask Y" }));
    row.dataset.playId = playId; row._speak = speakText;
    const copy = el("button", "", "Copy"); copy.type = "button";
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(answerText(answer) || plainText); copy.textContent = "Copied"; } catch { notify("Couldn't copy. Your browser blocked clipboard access."); } });
    actions.append(listen, copy); wrap.append(actions);
    row.append(avatar, wrap); convo.append(row); showWelcome(); scrollDown(); return row;
  }
  function answerText(a) { if (!a) return ""; return [a.title, a.summary, ...(a.items || []).map(i => "- " + i.text + (i.source ? " [" + i.source + "]" : "")), a.note || ""].filter(Boolean).join("\n"); }
  // What is read aloud: the whole answer (title, summary, every item, note), one line per part so the
  // voice pauses between sentences and list items. A line without closing punctuation gets a full stop
  // (speech only). Short source codes and list dashes are shown on screen, not read out.
  function speechText(a) {
    if (!a) return "";
    const line = (s) => { s = String(s || "").trim(); return !s ? "" : /[.!?…:;]["')\]]*$/.test(s) ? s : s + "."; };
    return [a.title, a.summary, ...(a.items || []).map(i => i.text), a.note].map(line).filter(Boolean).join("\n");
  }
  const BADGES = { evidence: "FROM YOUR HISTORY", info: "ABOUT ASK Y", unknown: "NO ANSWER IN YOUR HISTORY", local: "ON THIS DEVICE" };
  function renderAnswer(target, a) {
    target.replaceChildren();
    target.append(el("div", "asky-answer-badge", BADGES[a.tone] || "ASK Y"), el("h3", "asky-answer-title", a.title || ""), el("p", "asky-answer-summary", a.summary || ""));
    if (a.items?.length) {
      const list = el("div", "asky-answer-points");
      for (const it of a.items) {
        const item = el("div", "asky-answer-point"); item.append(el("span", "asky-point-icon", "✓"));
        const c = el("div", "asky-point-text"); c.append(el("span", "", it.text));
        const meta = el("div", "asky-point-meta"); if (it.label) meta.append(chip(it.label, it.label === "Still open" || it.label === "Needs your decision" ? "" : "gold"));
        if (it.injection_suspected) meta.append(chip("Instruction-like text, shown as data", "warn"));
        if (it.when) meta.append(el("small", "asky-point-source", it.when)); if (it.source) meta.append(el("small", "asky-point-source", "Source " + it.source));
        c.append(meta);
        const det = Object.entries(it.details || {});
        if (det.length || it.source_ref) { const d = el("details", "asky-technical"); d.append(el("summary", "", "Details and source")); d.append(kv(det)); if (it.source_ref) d.append(el("div", "asky-technical-value", it.source_ref)); c.append(d); }
        item.append(c); list.append(item);
      }
      target.append(list);
    }
    if (a.note) target.append(el("p", "asky-answer-note", a.note));
    if (a.actions?.length) { const r = el("div", "answer-actions");
      for (const act of a.actions) r.append(actionButton(act.label, act.type === "load_demo" ? loadDemo : act.type === "import" ? pickImport : () => setPanel("right", true), act.type === "load_demo" ? "primary-btn" : "secondary-btn"));
      target.append(r); }
  }
  function pendingRow() { const row = el("article", "message-row assistant pending-row"); row.append(el("div", "avatar", "Y"), el("div", "bubble pending", "Checking your history…")); convo.append(row); scrollDown(); return row; }

  // ---- drafts: saved as you type, flushed when the page is hidden or closed ----
  let draftTimer = null;
  function draftNow() {
    clearTimeout(draftTimer);
    const t = input.value;
    store.set(DRAFT, t.trim() ? { text: t, voice: S.voice ? { base: S.voice.base, heard: S.voice.heard, skip: [...S.voice.skip] } : null,
                                  height: Math.round(input.getBoundingClientRect().height) || 0, saved_utc: new Date().toISOString() } : null);
  }
  /** The small X in the message box: empties the box and its saved draft right away, so a refresh
   *  brings nothing back and no "restored" notice appears. Attachments keep their own Remove buttons. */
  function clearDraft() {
    if (S.busy || window.ASKYVoice?.listening) return;
    const had = input.value.trim();
    input.value = ""; S.voice = null; restoreHeight = 0; hideVoiceReview();
    const ob = store.get(OUTBOX);   // an unsent copy of the same text would otherwise be offered back after a refresh
    if (ob && ob.state !== "sending" && String(ob.text || "").trim() === had) store.set(OUTBOX, null);
    draftNow();
    if (notice.dataset.tag === "draft") notify("");
    if (["review", "interrupted"].includes(window.ASKYVoice?.state)) window.ASKYVoice.setState("idle");
    resizeInput(); updateSend(); input.focus({ preventScroll: true });
  }
  $("#draft-clear").addEventListener("click", clearDraft);
  function saveDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(draftNow, 250); }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") draftNow(); });
  window.addEventListener("pagehide", draftNow);

  /** The only submission path. Called from the Send button and the Enter key. Never from voice. */
  async function submit(source) {
    if (source !== "send-button" && source !== "enter-key" && source !== "retry-button") return;
    if (S.busy) return;                                        // one request at a time: no double send
    if (window.ASKYVoice?.listening) { notify("Stop dictation first, check the text, then press Send."); return; }
    const text = input.value.trim();
    if (text.length > CAPACITY) { updateSend(); notify("This message has " + text.length.toLocaleString() + " characters. Ask Y stores up to " + CAPACITY.toLocaleString() + " per message. Your text is kept; split it into parts."); return; }
    const files = window.ASKYAttachments?.hasPending() ? window.ASKYAttachments.take() : [];
    if (!text && !files.length) return;
    // An identical message that never got a confirmed answer keeps its id; an edited one gets a new id.
    const ob = store.get(OUTBOX);
    const meta = {};
    if (S.voice?.original) { meta.voice_original = S.voice.original; if (S.voice.suggested) meta.voice_suggested = S.voice.suggested;
      if (S.voice.changes.length) meta.voice_changes = S.voice.changes.map(c => c.from + " → " + c.to); }
    if (files.length) meta.attachments = window.ASKYAttachments.refs(files);
    const reuse = ob && ob.text === text && JSON.stringify(ob.meta) === JSON.stringify(meta);
    const entry = reuse ? ob : { client_id: newId(), text, meta, created_utc: new Date().toISOString() };
    store.set(OUTBOX, { ...entry, state: "sending" });           // survives a refresh mid-request
    S.submits++;
    const spoken = S.voiceTurn || S.prefs.speak_replies === "on";
    notify(""); hideVoiceReview(); setBusy(true);
    const row = userRow(text || "Attached " + files.length + " file" + (files.length === 1 ? "" : "s"), meta, files, "Sending…");
    if (files.length) assistantRow({ tone: "local", title: "Files attached", summary: window.ASKYAttachments.explain(text, files), items: [], speech: "Your files stay on this device. I haven't analyzed them." });
    // The draft is cleared only after Ask Y confirms it received the message.
    const pend = pendingRow();
    try {
      const d = await post("/api/ask", { client_id: entry.client_id, text, meta });
      pend.remove(); store.set(OUTBOX, null);
      if (input.value.trim() === text) { input.value = ""; resizeInput(); }
      S.voice = null; draftNow();
      setRowState(row, d.duplicate ? "Received earlier · stored once" : "Received by Ask Y · answered", "ok");
      // Owner decision: a typed or spoken question sent from any page returns to the conversation
      // when its answer arrives, so the answer is never hidden behind another view.
      const returned = S.view !== "ask";
      if (returned) setView("ask");
      const arow = assistantRow(d.answer);
      // After switching back, show the start of the answer once the conversation has laid out again.
      if (returned) requestAnimationFrame(() => requestAnimationFrame(() => arow.scrollIntoView({ block: "start" })));
      if (spoken && window.ASKYVoice?.available) window.ASKYVoice.toggle({ id: arow.dataset.playId, text: arow._speak, label: d.answer.title });
      if (d.answer.intent === "stop") window.ASKYVoice?.stop();
      refresh();
    } catch (e) {
      pend.remove();
      const conflict = e.status === 409;
      store.set(OUTBOX, conflict ? null : { ...entry, state: e.lost ? "unknown" : "failed" });
      row.remove();                                   // the message stays in the composer, not in the log
      if (!input.value.trim()) { input.value = text; resizeInput(); }
      draftNow();
      notify((e.lost ? "Ask Y couldn't confirm it received your message: " : "Ask Y couldn't answer: ") + e.message +
             " Your message is still in the box." + (conflict ? "" : " Press Send to try again; it won't be stored twice."));
      if (S.voiceTurn) window.ASKYVoice?.setState("error", "Ask Y couldn't answer. Your words are still in the message box.");
      if (e.lost) refresh();          // diagnose: is Ask Y reachable again? re-enables Send if so
    } finally { S.voiceTurn = false; setBusy(false); input.focus({ preventScroll: true }); }
  }
  function setBusy(v) {
    S.busy = v; input.readOnly = v || !!window.ASKYVoice?.listening;
    send.querySelector("span").textContent = v ? "Checking…" : "Ask Y";
    if (v) window.ASKYVoice?.setState("responding"); else if (window.ASKYVoice?.state === "responding") window.ASKYVoice.setState("idle");
    updateSend();
  }
  $("#question-form").addEventListener("submit", (e) => { e.preventDefault(); submit(e.submitter === send ? "send-button" : "enter-key"); });
  input.addEventListener("input", () => { restoreHeight = 0; resizeInput(); updateSend(); saveDraft(); if (!input.value.trim()) { S.voice = null; hideVoiceReview(); } });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit("enter-key"); } });
  // Suggestions only fill the box; the user still presses Send.
  $$("#suggestions [data-ask]").forEach(b => b.addEventListener("click", () => {
    setView("ask");
    if (input.value.trim() && input.value.trim() !== b.dataset.ask) { notify("Your draft is still in the box, so I didn't replace it."); input.focus(); return; }
    input.value = b.dataset.ask; resizeInput(); updateSend(); saveDraft(); input.focus();
  }));

  // --------------------------------------------------------------- voice input
  function hideVoiceReview() { $("#voice-review").hidden = true; }
  function showVoiceReview() {
    const v = S.voice; const box = $("#voice-review"); box.replaceChildren();
    if (!v) { box.hidden = true; return; }
    box.append(el("span", "", v.interrupted ? "Voice input stopped unexpectedly. Your words so far are below; tap the microphone to continue, or edit and press Send."
                                            : "Your words are in the box. Edit them if needed, then press Send. Nothing is sent until you do."));
    for (const c of v.changes) {
      const tag = el("span", "term-fix"); tag.append(document.createTextNode(" “" + c.from + "” → " + c.to + " "));
      tag.append(actionButton("Keep “" + c.from + "”", () => { v.skip.add(c.id); applyVoice(); }, "plain-button link-btn")); box.append(tag);
    }
    box.hidden = false;
  }
  const join = (a, b) => [a, b].filter(s => s && s.trim()).join(a && /\s$/.test(a) ? "" : " ");
  function applyVoice() {
    const v = S.voice; if (!v) return;
    const n = window.ASKYVoice.normalize(v.heard, v.skip);
    v.changes = n.changes; v.suggested = n.changes.length ? n.text : null;
    v.original = join(v.base, v.heard);
    v.filled = join(v.base, n.text);
    input.value = v.filled;
    resizeInput(); updateSend(); saveDraft(); showVoiceReview();
  }
  function startVoice(mode) {
    const V = window.ASKYVoice; if (!V) return;
    if (V.listening) { V.stopListening(); return; }
    // Continue an unedited dictation; otherwise everything in the box (typed or dictated) is kept as the base.
    const cont = S.voice && input.value === S.voice.filled;
    S.voice = cont ? S.voice : { base: input.value, heard: "", skip: new Set(), changes: [], original: "", suggested: null, filled: input.value, interrupted: false };
    const heardBefore = S.voice.heard;
    S.voiceMode = mode; input.readOnly = true; updateSend();
    const begin = () => V.listen({
      onText: (t) => { S.voice.heard = join(heardBefore, t); const n = V.normalize(S.voice.heard, S.voice.skip); input.value = join(S.voice.base, n.text); S.voice.filled = input.value; resizeInput(); saveDraft(); },
      onEnd: (t, reason) => {
        input.readOnly = S.busy;
        if (t) S.voice.heard = join(heardBefore, t);
        S.voice.interrupted = reason === "interrupted";
        if (!S.voice.heard) { input.value = S.voice.base; S.voice = null; hideVoiceReview(); resizeInput(); updateSend(); if (reason === "stopped") cue("off"); return; }
        applyVoice();                 // AUTO-FILL only. Never submit here.
        if (mode === "orb") S.voiceTurn = true;
        input.focus({ preventScroll: true });
        if (reason === "stopped") cue("off");   // microphone already closed
      },
    });
    // The cue finishes before the microphone opens (recognition then reports "starting" itself).
    if (cueAllowed()) cue("on").then(begin); else begin();
    updateSend();
  }
  // Both controls drive the SAME recognition session: either one starts it, either one stops it.
  mic.addEventListener("click", () => { if (!window.ASKYVoice?.listening) S.voiceTurn = false; startVoice("mic"); });
  function orbAction() {
    const V = window.ASKYVoice; const st = V?.state;
    if (st === "speaking" || st === "paused") { V.pauseResume(); return; }   // the orb also pauses/resumes a spoken reply
    if (st === "responding") return;
    startVoice("orb");                // start, stop or continue dictation; never sends
  }
  orb.addEventListener("click", orbAction);
  // The status indicator beside the microphone does what it says ("Speaking. Tap to pause",
  // "Listening. Tap to stop", "Tap to continue"): the same action as the orb. The player stays as it is.
  orbLabel.addEventListener("click", orbAction);
  // One orb element: in the rail brand slot on wider screens, in the header brand slot on phones.
  window.ShanX.placeOrb(orb, { wide: $("#orb-slot-wide"), narrow: $("#orb-slot-narrow") }, narrow);
  window.ShanX.mountOrb(orb, { bus: window.ShanX.voiceBus, statusEl: orbLabel });
  window.ShanX.mountPlayer($("#player-slot"), window.ASKYVoice.playback);
  window.ASKYVoice?.onState((state, detail) => {
    const active = window.ShanX.RECOGNITION_ACTIVE.has(state);
    mic.classList.toggle("listening", active);                 // shared state: lit whichever control started it
    mic.setAttribute("aria-pressed", String(active));
    mic.setAttribute("aria-label", active ? "Stop dictation" : state === "interrupted" ? "Continue dictation" : "Dictate your message");
    mic.textContent = active ? "■" : "🎙";
    input.readOnly = S.busy || active;
    if (state === "error") { if (detail) notify(detail); clearTimeout(orb._t); orb._t = setTimeout(() => { if (window.ASKYVoice.state === "error") window.ASKYVoice.setState(S.voice ? "review" : "idle"); }, 6000); }
    updateSend();
  });
  // Speaker buttons follow the real playback state of their own reply.
  window.ASKYVoice.playback.subscribe((s) => {
    $$(".speak-btn").forEach(b => {
      const mine = b.dataset.playId === s.itemId;
      const st = mine ? s.status : "idle";
      b.textContent = st === "playing" ? "⏸ Pause" : st === "paused" ? "▶ Resume" : st === "starting" ? "… Starting" : "🔊 Listen";
      b.setAttribute("aria-pressed", String(st === "playing"));
      b.dataset.status = st;
    });
    if (s.error) notify(s.error);
  });
  // Optional Kiroween sound cues, tied to real transitions and kept away from the microphone.
  const cues = window.ShanX.createCues({ bus: window.ShanX.voiceBus, isPlaybackActive: () => window.ASKYVoice.playback.snapshot().status === "playing" });
  const SOUND_KEY = "asky-kw-theme-sounds-v1";
  const soundsOn = () => { try { return localStorage.getItem(SOUND_KEY) === "on"; } catch { return false; } };
  const cueAllowed = () => window.ASKYThemes.current() === "kiroween" && soundsOn();
  async function cue(name) {
    cues.setEnabled(cueAllowed());
    if (!cues.enabled) return false;
    // wait for the cue to finish before the microphone opens, so it can't be transcribed
    return Promise.race([cues.play(name), new Promise(r => setTimeout(() => r(false), cues.durationMs + 250))]);
  }

  // ---------------------------------------------------- import / checkpoints
  function pickImport() { $("#import-input").click(); }
  $$('[data-action="import"]').forEach(b => b.addEventListener("click", pickImport));
  $$('[data-action="resume"]').forEach(b => b.addEventListener("click", () => pickCheckpoint("resume")));
  $$('[data-action="verify"]').forEach(b => b.addEventListener("click", () => pickCheckpoint("verify")));
  // Where the browser supports it (File System Access API), the checkpoint picker opens in Downloads,
  // where "Save checkpoint" hands the file, the first time, and in the last folder used after that.
  // Other browsers get the standard file chooser. Download settings are never changed.
  async function pickCheckpoint(mode) {
    const inp = $("#resume-input"); inp.dataset.mode = mode;
    if (typeof window.showOpenFilePicker === "function") {
      try {
        const [h] = await window.showOpenFilePicker({ id: "asky-checkpoint", startIn: "downloads", multiple: false,
          types: [{ description: "Ask Y checkpoint", accept: { "application/json": [".json"] } }] });
        const f = h && await h.getFile();
        if (f) await checkFile(f, mode);
        return;
      } catch (e) { if (e?.name === "AbortError") return; }   // cancelled: nothing to do. Other errors: standard chooser.
    }
    inp.click();
  }
  async function importFile(file) {
    if (file.size > 20 * 1024 * 1024) throw new Error("This file is larger than the 20 MB limit.");
    notify("Importing " + file.name + "…", "info");
    try {
      const r = await post("/api/import?synthetic=" + ($("#chk-syn")?.checked ? "1" : "0"), await file.arrayBuffer());
      notify(r.already_indexed ? file.name + " was already imported, so nothing was added." : "Imported " + r.messages + " messages from " + r.conversations + " conversations.", "ok");
      await refresh(); return r;
    } catch (e) { notify("Couldn't import " + file.name + ": " + e.message); throw e; }
  }
  $("#import-input").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importFile(f).catch(() => {}); });
  $("#resume-input").addEventListener("change", (e) => {
    const f = e.target.files[0]; const mode = e.target.dataset.mode; e.target.value = ""; if (f) checkFile(f, mode);
  });
  async function checkFile(f, mode) {
    const box = $("#ckpt-plan"); box.replaceChildren(el("p", "info-hint", "Checking “" + f.name + "”…")); box.hidden = false;
    try { const buf = await f.arrayBuffer(); const plan = await post("/api/resume?mode=preview", buf); showPlan(plan, buf, f.name, mode); }
    catch (err) { box.replaceChildren(el("p", "info-hint", "“" + f.name + "” can't be used: " + err.message + " Nothing was changed.")); notify("Checkpoint rejected: " + err.message); }
  }
  function showPlan(p, buf, name, mode) {
    const box = $("#ckpt-plan"); box.replaceChildren();
    box.append(el("p", "info-hint", "“" + name + "” is intact (its digest matches its contents)." + (p.known_checkpoint ? " It's a checkpoint made here, so that backup now counts as verified." : " It wasn't made in this workspace.")));
    box.append(kv([["Its revision", p.checkpoint_revision ?? "Unknown (older format)"], ["From workspace", String(p.checkpoint_workspace).slice(0, 8)],
                   ["Current revision", p.current_revision], ["Older than now", p.older_than_current === null ? "Can't tell (different workspace)" : p.older_than_current ? "Yes" : "No"],
                   ["Removed since", p.removed_since.chat + " conversation turns, " + p.removed_since.memory + " memories (stay removed)"],
                   ["Your newer corrections", p.kept_newer_corrections + " kept"], ["Deletions it carries", p.deletions_applied + " would apply"],
                   ["Needs your review", p.deletion_conflicts.length ? p.deletion_conflicts.length + " deleted there but changed here (kept)" : "Nothing"],
                   ["Privacy", p.redacted_on_restore ? p.redacted_on_restore + " items would be redacted, so they won't match the file exactly" : "No changes needed"]]));
    if (mode === "verify") { notify(p.known_checkpoint ? "Backup verified: the saved file is intact and matches a checkpoint made here." : "The file is intact, but it wasn't made in this workspace.", "ok"); refresh(); return; }
    let restore = null;
    if (p.removed_since.chat + p.removed_since.memory) {
      const l = el("label", "check"); restore = el("input"); restore.type = "checkbox";
      l.append(restore, document.createTextNode("Also bring back items I removed")); box.append(l);
    }
    const row = el("div", "btn-row");
    row.append(actionButton("Restore from this file", async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { const r = await post("/api/resume?mode=apply&restore_removed=" + (restore?.checked ? "1" : "0"), buf);
        const what = r.messages_added + " messages, " + r.chat_added + " conversation turns, " + r.memory_added + " memories and " + r.confirmations_added + " decisions added";
        box.replaceChildren(el("p", "info-hint", (r.verified ? "Restored and checked: the stored content matches the reconciled plan. " : "Restored, but " + r.content_mismatches.length + " items don't match what was expected. ") + what + "." +
          (r.restored_exactly_as_file ? "" : " Not identical to the file: newer corrections, removals or redactions were kept.") + " Revision " + r.revision + "."));
        notify(r.verified ? window.ASKYThemes.word("restored", "Checkpoint restored and checked.") : "Checkpoint restored with problems; see the Checkpoint panel.", r.verified ? "ok" : "error");
        if (r.verified) {   // the "Resurrection" effect only for an applied AND verified restore
          app.classList.add("resurrected"); setTimeout(() => app.classList.remove("resurrected"), 1600); cue("restore");
        }
        await loadChat(); await refresh(); }
      catch (err) { notify("Restore failed: " + err.message + " Nothing was changed."); b.disabled = false; }
    }, "primary-btn"), actionButton("Cancel", () => { box.hidden = true; }));
    box.append(row); refresh();
  }
  async function loadDemo() {
    try { const r = await post("/api/demo"); notify(r.already_indexed ? "The sample history is already loaded." : "Loaded the sample history: " + r.messages + " made-up messages. Try “What's unfinished?”", "ok"); await refresh(); }
    catch (e) { notify("Couldn't load the sample history: " + e.message); }
  }
  $("#load-demo").addEventListener("click", loadDemo);
  $("#save-checkpoint").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "Creating…";
    try {
      // Keep the server's exact bytes. Re-serializing in the browser changes numbers such as
      // 1794992400.0 to 1794992400, and then the digest no longer matches.
      const t0 = performance.now();
      const r = await fetch("/api/checkpoint?record=1", { cache: "no-store" }).catch(() => { throw new Error("Ask Y isn't reachable. Check that it's still running on this computer."); });
      S.requests.unshift("GET /api/checkpoint → " + r.status + " (" + Math.round(performance.now() - t0) + " ms)");
      const bytes = await r.arrayBuffer();
      const text = new TextDecoder().decode(bytes);
      if (!r.ok) { let m = "Ask Y returned an error (" + r.status + ")."; try { m = JSON.parse(text).error || m; } catch {} throw new Error(m); }
      const cp = JSON.parse(text);   // read only for the file name and message; never written back
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/json" }));
      // File name in local time (the file itself keeps created_utc).
      const created = new Date(cp.created_utc);
      const a = el("a"); a.href = url; a.download = "ask-y-checkpoint-r" + cp.revision + "-" + localStamp(created) + ".json"; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      notify("Checkpoint created at revision " + cp.revision + " (" + fmtDate(cp.created_utc) + ") and handed to your browser's downloads as “" + a.download + "”. It counts as a backup only after you use “Verify a saved file” on it.", "info"); await refresh();
    } catch (err) { notify("Couldn't create a checkpoint: " + err.message); } finally { b.disabled = false; b.textContent = "Save checkpoint"; }
  });
  $("#copy-handover").addEventListener("click", async () => {
    try { const text = await api("/api/handover"); await navigator.clipboard.writeText(text); notify("Handover summary copied. It points to the full checkpoint; it doesn't replace it.", "ok"); }
    catch (e) { notify("Couldn't copy the handover summary: " + e.message); }
  });

  // ---------------------------------------------------- settings / history
  function syncPrefs() {
    $$(".segmented [data-detail]").forEach(b => b.setAttribute("aria-checked", String(b.dataset.detail === S.prefs.detail)));
    $("#speak-toggle").setAttribute("aria-checked", String(S.prefs.speak_replies === "on"));
  }
  async function setPref(key, value) { try { S.prefs = await post("/api/prefs", { key, value }); syncPrefs(); refresh(); } catch (e) { notify("Couldn't save that setting: " + e.message); syncPrefs(); } }
  $$(".segmented [data-detail]").forEach(b => b.addEventListener("click", () => setPref("detail", b.dataset.detail)));
  $("#speak-toggle").addEventListener("click", () => setPref("speak_replies", S.prefs.speak_replies === "on" ? "off" : "on"));
  $("#listen-preview").addEventListener("click", () => window.ASKYVoice?.toggle({ id: "voice-preview", text: "Hello, I'm Ask Y. Let's pick up where you left off.", label: "Voice preview" }));
  // ---- voice choice (device-specific; saved in this browser) ----
  const VO = window.ASKYVoice.voices;
  function renderVoices() {
    const sel = $("#voice-select"), list = VO.list(), p = VO.prefs(), cur = VO.current();
    sel.replaceChildren();
    const auto = el("option", "", "Automatic (a Google voice on this device; never an online one)"); auto.value = ""; sel.append(auto);
    for (const v of list) {
      const o = el("option", "", v.name + " · " + v.lang + (v.natural ? " · natural" : "") + (v.local ? "" : " · online"));
      o.value = v.name; sel.append(o);
    }
    sel.value = list.some(v => v.name === p.voice) ? p.voice : "";
    const gone = VO.unavailable(), r = VO.resolve();
    const NOVOICE = { loading: "No voices are ready on this device yet, so replies won't be spoken. This list updates by itself when the browser finishes loading them.",
                      online_only: "This browser only offers online voices. Ask Y won't use one unless you choose it here, because it sends the reply text to that service.",
                      none: "No local voice is available, so replies are shown as text only.",
                      none_allowed: "This browser offers no Google voices. Ask Y lists Google voices only and won't use another voice instead, so replies are shown as text only." };
    $("#voice-note").textContent = (gone ? "“" + gone + "” isn't available on this device any more. " : "") +
      (!r.voice ? NOVOICE[r.reason] : r.online ? "“" + r.voice.name + "” is an online voice you chose: the text of each reply is sent to that service to be spoken."
                : gone ? "Using “" + r.voice.name + "” on this device instead." : "");
    $("#voice-rate").value = String(p.rate); $("#rate-out").textContent = p.rate.toFixed(2).replace(/0$/, "") + "×";
    $("#voice-pitch").value = String(p.pitch); $("#pitch-out").textContent = p.pitch.toFixed(2).replace(/0$/, "");
  }
  $("#voice-select").addEventListener("change", (e) => { VO.setPrefs({ voice: e.target.value }); renderVoices(); renderInfo(); });
  $("#voice-rate").addEventListener("input", (e) => { VO.setPrefs({ rate: Number(e.target.value) }); renderVoices(); });
  $("#voice-pitch").addEventListener("input", (e) => { VO.setPrefs({ pitch: Number(e.target.value) }); renderVoices(); });
  VO.onChange(() => { renderVoices(); renderInfo(); }); renderVoices();   // also fires on the browser's voiceschanged
  // ---- theme and theme sounds (presentation only; nothing else is touched) ----
  function syncTheme() {
    const t = window.ASKYThemes.current();
    $$("[data-theme-choice]").forEach(b => b.setAttribute("aria-checked", String(b.dataset.themeChoice === t)));
    const sw = $("#sound-toggle");
    sw.disabled = t !== "kiroween"; sw.setAttribute("aria-checked", String(t === "kiroween" && soundsOn()));
    $("#sound-hint").dataset.disabled = String(t !== "kiroween");
    if (S.view !== "ask") { const keep = $("#view-filter").value; setView(S.view); $("#view-filter").value = keep; filterView(); }
  }
  $$("[data-theme-choice]").forEach(b => b.addEventListener("click", () => { window.ASKYThemes.apply(b.dataset.themeChoice); syncTheme(); }));
  $("#sound-toggle").addEventListener("click", () => { if (window.ASKYThemes.current() !== "kiroween") return; try { localStorage.setItem(SOUND_KEY, soundsOn() ? "off" : "on"); } catch {} syncTheme(); });
  window.ASKYThemes.apply(window.ASKYThemes.current(), false);   // label elements exist now
  syncTheme();
  $("#settings-button").addEventListener("click", () => dialog.showModal());
  $("#close-settings").addEventListener("click", () => dialog.close());
  let clearArmed = false;
  $("#clear-history").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    if (!clearArmed) { clearArmed = true; b.textContent = "Press again to clear"; setTimeout(() => { clearArmed = false; b.textContent = "Clear conversation"; }, 4000); return; }
    clearArmed = false; b.textContent = "Clear conversation";
    try { await post("/api/chat/clear"); window.ASKYVoice?.stop(); window.ASKYAttachments?.clearAll(); $$(".message-row").forEach(n => n.remove()); showWelcome(); dialog.close(); notify("Conversation cleared. History, memory and decisions are unchanged.", "info"); refresh(); }
    catch (err) { notify("Couldn't clear the conversation: " + err.message); }
  });
  $("#new-chat").addEventListener("click", () => { setView("ask"); window.ASKYVoice?.stop(); $$(".message-row").forEach(n => n.remove()); showWelcome(); notify("New conversation. Earlier turns are still saved; open Settings to clear them.", "info"); input.focus(); });
  $("#voice-support").textContent = (window.ASKYVoice?.canListen ? "Voice input works in this browser. " + window.ASKYVoice.where : "Voice input isn't available in this browser.") + " " +
    (window.ASKYVoice?.available ? "Spoken replies use your browser's voices. Long replies are spoken in parts, so the player shows the part, not a time." : "Spoken replies aren't available.");

  async function loadChat() {
    try {
      const { turns } = await api("/api/chat");
      $$(".message-row").forEach(n => n.remove());
      for (const t of turns) { if (t.role === "user") userRow(t.text, t.meta, null, "Received by Ask Y"); else assistantRow(t.meta?.answer, t.text); }
      showWelcome();
    } catch {}
  }
  // RECOVER after a refresh, crash or mobile interruption: reconcile the outbox with the server.
  async function recoverOutbox() {
    const ob = store.get(OUTBOX); if (!ob) return;
    try {
      const d = await api("/api/exchange?client_id=" + encodeURIComponent(ob.client_id));
      if (d.found) { store.set(OUTBOX, null); if (input.value.trim() === ob.text.trim()) { input.value = ""; resizeInput(); draftNow(); } notify("Your last message reached Ask Y before the page closed. Its answer is in the conversation.", "ok"); return; }
      if (!input.value.trim()) { input.value = ob.text; resizeInput(); draftNow(); }
      notify("Your last message didn't reach Ask Y. It's back in the box; press Send to try again (it won't be stored twice).", "info", "draft");
    } catch { notify("Couldn't check whether your last message arrived. It's kept in the box.", "info"); }
  }

  window.ASKYApp = Object.freeze({ notify, importFile, refresh, setView, get submits() { return S.submits; } });
  // ------------------------------------------------------------------ start
  applyResponsive();
  const draft = store.get(DRAFT);
  if (draft?.text) {
    input.value = draft.text;
    if (draft.voice) { S.voice = { base: draft.voice.base, heard: draft.voice.heard, skip: new Set(draft.voice.skip || []), changes: [], original: "", suggested: null, filled: "", interrupted: false }; applyVoice(); input.value = draft.text; S.voice.filled = draft.text; }
    restoreHeight = Number(draft.height) || 0;   // the expanded size it had before the refresh
    notify("Your unsent message was restored.", "info", "draft");
  }
  resizeInput(); updateSend();
  // Measure again once the layout has settled (panel transitions, fonts), so the restored size is right.
  requestAnimationFrame(() => requestAnimationFrame(resizeInput));
  app.addEventListener("transitionend", (e) => { if (e.target === app) resizeInput(); });
  document.fonts?.ready?.then(resizeInput).catch(() => {});
  // Startup order: state → conversation → unsent message. The data attribute marks real completion,
  // so tests (and other tools) can wait for restoration instead of guessing with a sleep.
  document.documentElement.dataset.askyStartup = "running";
  (async () => { await refresh(); await loadChat(); await recoverOutbox(); updateSend(); document.documentElement.dataset.askyStartup = "done"; })();
  window.addEventListener("online", refresh);
  window.addEventListener("offline", () => { setOnline(false); notify("You're offline. Ask Y runs on this computer, so check it's still running. Your typed text is kept.", "info"); });
  window.addEventListener("beforeunload", (e) => { if (window.ASKYAttachments?.hasPending()) { e.preventDefault(); e.returnValue = ""; } });
})();
