"use strict";
/**
 * Ask Y local attachments. Adapted from the established Ask Y v0.6 module (attachments-v06.js,
 * ASKY_PWA_v0.8). Files stay in this browser tab: they are not uploaded, not stored, and not
 * interpreted by any model. Text files are read literally. Added here: a status line per file,
 * and an explicit "Import as chat history" path for chat exports (.json/.zip), which is the only
 * case where a file is sent to the local Ask Y server, and only when the user presses that button.
 */
(function (root) {
  const $ = id => document.getElementById(id);
  const trigger = $("asky-add-file"), chooser = $("asky-file-input"), tray = $("asky-attachment-tray"), query = $("question");
  const MAX_FILES = 8, MAX_MEDIA_BYTES = 250 * 1024 * 1024, MAX_TEXT_BYTES = 2 * 1024 * 1024, MAX_IMPORT_BYTES = 20 * 1024 * 1024;
  const records = new Map();
  let pending = [], nextId = 0, sessionGeneration = 0;
  const allowedText = new Set(["txt", "md", "csv", "json", "log", "text"]);
  const extension = name => String(name || "").split(".").pop().toLowerCase();
  function kindOf(file) {
    const type = String(file?.type || "").toLowerCase(), ext = extension(file?.name);
    if (type.startsWith("image/") && ["png", "jpeg", "jpg", "gif", "webp", "bmp", "avif"].includes(ext)) return "image";
    if (type.startsWith("video/") && ["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
    if (type.startsWith("audio/") && ["mp3", "wav", "ogg", "m4a", "aac", "flac"].includes(ext)) return "audio";
    if (ext === "pdf" && (type === "application/pdf" || !type)) return "pdf";
    if (ext === "zip") return "archive";
    if (allowedText.has(ext) && (type.startsWith("text/") || type === "application/json" || type === "application/octet-stream" || !type)) return "text";
    return null;
  }
  const sizeText = b => b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(1) + " MB";
  const tell = (m, type) => root.ASKYApp?.notify(m, type);
  const refreshSend = () => query?.dispatchEvent(new Event("input", { bubbles: true }));
  function make(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = String(text); return el; }
  const STATUS = {
    selected: "Selected · stays on this device",
    read: "Text read on this device · not analyzed",
    preview: "Preview only · contents not analyzed",
    importing: "Sending to Ask Y on this computer…",
    imported: "Imported as chat history",
    failed: "Import failed",
  };
  function media(record, compact) {
    const frame = make("div", "asky-file-preview" + (compact ? " compact" : ""));
    if (record.kind === "image") {   // the thumbnail opens the whole image, uncropped
      const open = make("button", "asky-image-open"); open.type = "button"; open.title = "View the full image";
      open.setAttribute("aria-label", "View the full image: " + record.name);
      const img = make("img"); img.src = record.url; img.alt = "Selected image: " + record.name; img.loading = "lazy";
      open.append(img); open.addEventListener("click", () => viewImage(record)); frame.append(open);
    }
    else if (record.kind === "video") { const v = make("video"); v.src = record.url; v.controls = true; v.preload = "metadata"; v.setAttribute("playsinline", ""); v.setAttribute("aria-label", "Selected video: " + record.name); frame.append(v); }
    else if (record.kind === "audio") { const a = make("audio"); a.src = record.url; a.controls = true; a.setAttribute("aria-label", "Selected audio: " + record.name); frame.append(a); }
    else if (record.kind === "pdf") { const l = make("a", "asky-file-open", "View PDF"); l.href = record.url; l.target = "_blank"; l.rel = "noopener noreferrer"; frame.append(l); }
    else if (record.kind === "archive") { frame.append(make("span", "asky-file-glyph", "ZIP")); }
    else { const d = make("details", "asky-file-excerpt"); d.append(make("summary", "", "View text")); d.append(make("pre", "", record.text?.slice(0, 1100) || "This text file is empty.")); frame.append(d); }
    return frame;
  }
  // Full-image viewer: a modal dialog showing the whole picture scaled to fit (object-fit: contain),
  // with its name and a Close button. Escape, Close or a click outside the picture closes it.
  let viewer = null, viewing = null;
  function viewImage(record) {
    if (!record.url) return;
    if (!viewer) {
      viewer = make("dialog", "asky-image-viewer"); viewer.id = "asky-image-viewer"; viewer.setAttribute("aria-labelledby", "asky-viewer-name");
      const top = make("div", "asky-viewer-top"); const name = make("strong", "asky-viewer-name"); name.id = "asky-viewer-name";
      const close = make("button", "asky-viewer-close", "✕"); close.type = "button"; close.setAttribute("aria-label", "Close the image"); close.title = "Close";
      close.addEventListener("click", () => viewer.close());
      top.append(name, close);
      viewer.append(top, make("img", "asky-viewer-img"));
      viewer.addEventListener("click", (e) => { if (e.target === viewer) viewer.close(); });
      viewer.addEventListener("close", () => { viewing = null; });
      document.body.append(viewer);
    }
    viewing = record.id;
    viewer.querySelector(".asky-viewer-name").textContent = record.name;
    const img = viewer.querySelector(".asky-viewer-img"); img.src = record.url; img.alt = "Full image: " + record.name;
    if (!viewer.open) viewer.showModal();
    viewer.querySelector(".asky-viewer-close").focus();
  }
  function itemCard(record, pendingItem) {
    const card = make("div", "asky-attachment-card");
    card.dataset.status = record.status;
    card.append(media(record, pendingItem));
    const info = make("div", "asky-file-info");
    info.append(make("strong", "", record.name));
    info.append(make("small", "", record.kind.toUpperCase() + " · " + sizeText(record.size)));
    const st = make("small", "asky-file-status", STATUS[record.status] + (record.error ? ": " + record.error : ""));
    st.setAttribute("role", "status");
    info.append(st);
    card.append(info);
    const row = make("div", "asky-file-actions");
    if (record.importable && record.status !== "imported") {
      const imp = make("button", "asky-file-import", "Import as chat history");
      imp.type = "button"; imp.disabled = record.status === "importing";
      imp.addEventListener("click", () => importRecord(record));
      row.append(imp);
    }
    if (pendingItem) {
      const rm = make("button", "asky-file-remove", "Remove");
      rm.type = "button"; rm.setAttribute("aria-label", "Remove " + record.name);
      rm.addEventListener("click", () => drop(record.id));
      row.append(rm);
    }
    if (row.children.length) card.append(row);
    record.cards.add(card);
    return card;
  }
  function rerenderCards(record) {
    for (const old of [...record.cards]) { if (!old.isConnected) { record.cards.delete(old); continue; } const fresh = itemCard(record, pending.includes(record)); record.cards.delete(old); old.replaceWith(fresh); }
  }
  async function importRecord(record) {
    if (!root.ASKYApp) return;
    if (record.size > MAX_IMPORT_BYTES) { record.status = "failed"; record.error = "larger than the 20 MB import limit"; rerenderCards(record); return; }
    record.status = "importing"; record.error = ""; rerenderCards(record);
    try { await root.ASKYApp.importFile(record.file); record.status = "imported"; }
    catch (e) { record.status = "failed"; record.error = e?.message || "unknown problem"; }
    rerenderCards(record);
  }
  function renderPending() {
    if (!tray) return;
    tray.replaceChildren();
    if (!pending.length) { tray.hidden = true; return; }
    tray.hidden = false;
    tray.append(make("div", "asky-attachment-label", "Attached to this message · files stay on this device until you close the page"));
    const list = make("div", "asky-attachment-list");
    for (const r of pending) list.append(itemCard(r, true));
    tray.append(list);
  }
  function revoke(r) { if (viewing === r.id && viewer?.open) viewer.close(); if (r.url) try { URL.revokeObjectURL(r.url); } catch {} records.delete(r.id); }
  function drop(id) {
    const i = pending.findIndex(x => x.id === id); if (i < 0) return false;
    const [r] = pending.splice(i, 1); revoke(r); renderPending(); refreshSend(); return true;
  }
  async function add(files) {
    const generation = sessionGeneration;
    for (const file of [...files]) {
      if (generation !== sessionGeneration) break;
      if (records.size >= MAX_FILES) { tell("You can attach up to eight files per conversation."); break; }
      const kind = kindOf(file);
      if (!kind) { tell("\"" + String(file.name).slice(0, 80) + "\" isn't supported. Choose a photo, video, audio, PDF, text file or chat export."); continue; }
      if (!Number.isFinite(file.size) || file.size <= 0) { tell("\"" + String(file.name).slice(0, 80) + "\" is empty."); continue; }
      if (file.size > MAX_MEDIA_BYTES) { tell("\"" + String(file.name).slice(0, 80) + "\" is over the 250 MB preview limit."); continue; }
      if (kind === "text" && file.size > MAX_TEXT_BYTES) { tell("Text files must be 2 MB or smaller to read here."); continue; }
      let url = "";
      try {
        if (kind !== "text" && kind !== "archive") url = URL.createObjectURL(file);
        const ext = extension(file.name);
        const r = { id: ++nextId, name: String(file.name || "Unnamed file").slice(0, 160), kind, size: file.size, url, text: "",
                    file, importable: ext === "json" || ext === "zip", status: "selected", error: "", cards: new Set() };
        if (kind === "text") r.text = (await file.text()).slice(0, MAX_TEXT_BYTES);
        if (generation !== sessionGeneration) { if (url) URL.revokeObjectURL(url); break; }
        records.set(r.id, r); pending.push(r);
      } catch { if (url) URL.revokeObjectURL(url); tell("That file couldn't be opened on this device."); }
    }
    renderPending(); refreshSend();
    if (chooser) chooser.value = "";
  }
  function take() {
    const out = pending; pending = [];
    for (const r of out) if (r.status === "selected") r.status = r.kind === "text" ? "read" : r.kind === "archive" ? "selected" : "preview";
    renderPending(); refreshSend(); return out;
  }
  const hasPending = () => pending.length > 0;
  function clearAll() { sessionGeneration++; pending = []; for (const r of records.values()) revoke(r); records.clear(); renderPending(); refreshSend(); }
  function renderMessage(parent, items) {
    if (!Array.isArray(items) || !items.length) return;
    const wrap = make("section", "asky-message-files"); wrap.setAttribute("aria-label", "Files attached to this message");
    for (const r of items) wrap.append(r.cards ? itemCard(r, false) : refCard(r));
    parent.append(wrap);
  }
  /** A file from an earlier session: only its reference survives, never its contents. */
  function refCard(ref) {
    const card = make("div", "asky-attachment-card ref");
    const info = make("div", "asky-file-info");
    info.append(make("strong", "", ref.name));
    info.append(make("small", "", String(ref.kind || "file").toUpperCase() + " · " + sizeText(ref.size || 0)));
    info.append(make("small", "asky-file-status", "From an earlier session · file not kept, reference only"));
    card.append(info); return card;
  }
  const refs = items => items.map(r => ({ name: r.name, kind: r.kind, size: r.size, status: r.status }));
  function explain(question, items) {
    const parts = [items.length + " file" + (items.length === 1 ? "" : "s") + " attached: " + items.map(i => i.name).join(", ") + ".",
                   "They stay in this browser tab. Nothing was uploaded or analyzed."];
    const texts = items.filter(i => i.kind === "text" && i.text);
    if (texts.length) {
      const words = [...new Set(String(question || "").toLowerCase().match(/[a-z0-9]{4,}/g) || [])]
        .filter(w => !["what", "with", "about", "this", "that", "from", "file", "text", "please", "summarize", "show", "find", "does", "have"].includes(w)).slice(0, 8);
      const excerpts = [];
      for (const f of texts) {
        const lines = f.text.split(/\r?\n/).map((t, i) => ({ line: i + 1, text: t.trim() })).filter(l => l.text.length > 2);
        const hit = words.length ? lines.filter(l => words.some(w => l.text.toLowerCase().includes(w))) : [];
        for (const l of (hit.length ? hit : lines).slice(0, 3)) excerpts.push(f.name + " · line " + l.line + ": " + l.text.slice(0, 220));
      }
      parts.push(excerpts.length ? "Lines copied word for word from your file (not a summary, not checked):\n" + excerpts.slice(0, 6).join("\n") : "I found no readable lines in the text file.");
    }
    if (items.some(i => i.kind !== "text" && i.kind !== "archive")) parts.push("Photos, video, audio and PDFs can be previewed above. Ask Y can't read their contents yet.");
    if (items.some(i => i.importable)) parts.push("To add a chat export to your history, press \"Import as chat history\" on its card.");
    return parts.join("\n\n");
  }
  trigger?.addEventListener("click", () => chooser?.click());
  chooser?.addEventListener("change", () => { void add(chooser.files || []); });
  root.addEventListener("pagehide", clearAll);
  root.ASKYAttachments = Object.freeze({ add, drop, take, hasPending, clearAll, renderMessage, explain, kindOf, refs,
    stats: () => ({ pending: pending.length, total: records.size }) });
  renderPending();
})(window);
