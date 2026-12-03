"use strict";
/*
 * Ask Y real-browser acceptance test (headless Chrome via the DevTools protocol, no packages).
 *   node tools/ui_check.cjs
 * Starts its own Ask Y server on an OS-assigned port with a fresh synthetic workspace under
 * .test_tmp, uses a throwaway Chrome profile under .test_tmp (deleted afterwards), and never
 * touches other servers. Speech recognition and speech synthesis are replaced by test doubles
 * injected before page scripts run, so voice behaviour is repeatable. Real microphone use must be
 * checked separately on a real device.
 * Writes .test_tmp/ui-results.json and screenshots to docs/screenshots/.
 */
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process");
const ROOT = path.resolve(__dirname, ".."), TMP = path.join(ROOT, ".test_tmp");
fs.mkdirSync(TMP, { recursive: true });
const RUN = fs.mkdtempSync(path.join(TMP, "ui-"));
const PROFILE = path.join(RUN, "chrome-profile"), DATA = path.join(RUN, "workspace"), DL = path.join(RUN, "downloads");
const SHOTS = path.join(ROOT, "docs", "screenshots"); fs.mkdirSync(SHOTS, { recursive: true }); fs.mkdirSync(DL, { recursive: true });
const CHROME = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"].find(p => fs.existsSync(p));
const PY = process.env.ASKY_PYTHON || "python";
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = []; let server, chrome, ws, port;
function check(name, ok, detail) { results.push({ name, ok: !!ok, status: ok ? "PASS" : "FAIL", detail: detail === undefined ? "" : String(detail) }); console.log((ok ? "PASS " : "FAIL ") + name + (detail !== undefined ? " (" + detail + ")" : "")); }
async function until(fn, ms = 10000, label = "condition") { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await wait(80); } throw new Error("Timed out waiting for " + label + (last ? ": " + last.message : "")); }

function startServer(fixedPort) {
  return new Promise((resolve, reject) => {
    const code = "import sys;from asky.server import serve;s=serve(sys.argv[1],int(sys.argv[2]),'2026-11-25');print(s.server_address[1],flush=True);s.serve_forever()";
    const p = cp.spawn(PY, ["-B", "-c", code, DATA, String(fixedPort || 0)], { cwd: ROOT, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", b => { out += b; const m = out.match(/^(\d+)\r?\n/); if (m) resolve({ proc: p, port: Number(m[1]) }); });
    p.stderr.on("data", b => { err += b; });
    p.on("exit", c => reject(new Error("server exited " + c + ": " + err.slice(-400))));
  });
}
function stopProc(p) { return new Promise(r => { if (!p || p.exitCode !== null) return r(); p.once("exit", r); p.kill(); setTimeout(r, 3000); }); }

// Injected before any page script: voice test doubles and a submission counter.
const DOUBLES = `(() => {
  const F = window.__fake = { instances: [], failStart: false, spoken: [] };
  class FakeRecognition {
    constructor() { this.continuous = false; this.interimResults = false; this.lang = ""; F.instances.push(this); this.alive = false;
      this.log = ["new@" + Math.round(performance.now())]; }
    start() { this.log.push(F.failStart ? "start-fail" : "start-ok");
      if (F.failStart) { setTimeout(() => { this.log.push("end"); this.onend && this.onend(); }, 5); return; }
      this.alive = true; setTimeout(() => { this.onstart && this.onstart(); this.onaudiostart && this.onaudiostart(); }, 5); }
    stop() { if (!this.alive) return; this.alive = false; setTimeout(() => this.onend && this.onend(), 5); }
    abort() { this.stop(); }
  }
  F.current = () => F.instances.filter(r => r.alive).pop();
  F.emit = (list) => { const r = F.current(); if (!r) throw new Error("no live recognition");
    const results = list.map(([t, fin]) => { const alt = { transcript: t, confidence: 0.9 }; const x = [alt]; x.isFinal = !!fin; return x; });
    r.onresult && r.onresult({ resultIndex: 0, results }); };
  F.speechEnd = () => { const r = F.current(); r && r.onspeechend && r.onspeechend(); };
  F.disconnect = (err) => { const r = F.current(); if (!r) return; if (err) r.onerror && r.onerror({ error: err }); r.alive = false; r.onend && r.onend(); };
  window.SpeechRecognition = FakeRecognition; window.webkitSpeechRecognition = FakeRecognition;
  class FakeUtterance { constructor(t) { this.text = t; } }
  // Behaves like a real engine: onstart shortly after speak(), onend after a while unless paused
  // or cancelled. F.partMs sets how long each part "plays".
  F.partMs = 400; F.utter = []; F.voices = [{ name: "Google Test Local Natural", lang: "en-US", localService: true, default: true },
    { name: "Google Test Plain", lang: "en-US", localService: true }, { name: "Google Test Online", lang: "en-US", localService: false }];
  const synth = { speaking: false, paused: false, cur: null, vl: [],
    getVoices: () => F.voices, addEventListener(t, f) { if (t === "voiceschanged") this.vl.push(f); },
    cancel() { const u = this.cur; this.cur = null; this.speaking = false; this.paused = false; if (u) { u.cancelled = true; u.onerror && u.onerror({ error: "canceled" }); } },
    pause() { this.paused = true; }, resume() { this.paused = false; },
    speak(u) { this.cur = u; this.speaking = true; F.spoken.push(u.text); F.utter.push({ text: u.text, voice: u.voice && u.voice.name, rate: u.rate, pitch: u.pitch });
      setTimeout(() => { if (this.cur === u) u.onstart && u.onstart(); }, 15);
      let left = F.partMs; const tick = () => { if (this.cur !== u) return; if (!this.paused) left -= 20; if (left <= 0) { this.cur = null; this.speaking = false; u.onend && u.onend(); } else setTimeout(tick, 20); };
      setTimeout(tick, 20); } };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = FakeUtterance;
  // Counts sound cues and when they happen relative to recognition starts.
  F.cueLog = [];
  class FakeCtx { constructor() { this.currentTime = 0; this.destination = {}; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { const o = { type: "", frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {},
      // one cue = a sawtooth tone plus a square "wobble"; log the tone only, so one entry per cue
      start() { if (o.type === "sawtooth") F.cueLog.push({ at: F.instances.length, listening: !!(window.ASKYVoice && ASKYVoice.listening) }); }, stop() { setTimeout(() => o.onended && o.onended(), 30); } }; return o; } }
  window.AudioContext = FakeCtx;
  const origStart = FakeRecognition.prototype.start;
  FakeRecognition.prototype.start = function () { if (F.holdStart) { this.log.push("held"); F.held = this; this.alive = true; return; } return origStart.call(this); };
  F.release = () => { const r = F.held; F.held = null; r && r.onstart && r.onstart(); r && r.onaudiostart && r.onaudiostart(); };
  const of = window.fetch; window.__asks = 0;
  window.fetch = function (u, o) { if (String(u).startsWith("/api/ask") && o && o.method === "POST") window.__asks++; return of.apply(this, arguments); };
})();`;

(async () => {
  try {
    if (!CHROME) throw new Error("Chrome or Edge not found");
    ({ proc: server, port } = await startServer());
    let origin = "http://127.0.0.1:" + port;
    chrome = cp.spawn(CHROME, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync",
      "--disable-extensions", "--autoplay-policy=no-user-gesture-required", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + PROFILE, "--window-size=1366,900", "about:blank"], { windowsHide: true, stdio: "ignore" });
    const dp = await until(() => { const p = path.join(PROFILE, "DevToolsActivePort"); return fs.existsSync(p) && Number(fs.readFileSync(p, "utf8").split(/\r?\n/)[0]); }, 15000, "Chrome");
    const target = await until(async () => (await (await fetch("http://127.0.0.1:" + dp + "/json/list")).json()).find(x => x.type === "page"), 10000, "page");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, fail) => { ws.addEventListener("open", ok, { once: true }); ws.addEventListener("error", fail, { once: true }); });
    let id = 0; const pending = new Map(), errors = [], handlers = [];
    ws.addEventListener("message", e => { const m = JSON.parse(e.data);
      if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method) handlers.forEach(h => h(m));
      if (m.id && pending.has(m.id)) { const [ok, fail] = pending.get(m.id); pending.delete(m.id); m.error ? fail(new Error(m.error.message)) : ok(m.result); } });
    const send = (method, params = {}) => new Promise((ok, fail) => { const n = ++id; pending.set(n, [ok, fail]); ws.send(JSON.stringify({ id: n, method, params })); setTimeout(() => { if (pending.delete(n)) fail(new Error("CDP timeout " + method)); }, 20000).unref(); });
    const ev = async (expression) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
    const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, "base64")); };
    const view = (w, h, mobile) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: !!mobile });
    const val = () => ev("document.querySelector('#question').value");
    const state = () => ev("document.querySelector('#voice-orb').dataset.state");
    const asks = () => ev("window.__asks");
    const chatTexts = async () => (await (await fetch(origin + "/api/chat")).json()).turns.filter(t => t.role === "user").map(t => t.text);
    const typeInto = (t) => ev(`(() => { const i = document.querySelector('#question'); i.focus(); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    const pressEnter = () => send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }).then(() => send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }));
    async function open(url) { await send("Page.navigate", { url }); await until(() => ev("document.readyState === 'complete' && !!window.ASKYApp"), 10000, "app load"); await until(() => ev("document.querySelector('#status-text').textContent === 'Ready'"), 10000, "server ready"); }

    await send("Runtime.enable"); await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: DOUBLES });
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL }).catch(() => send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: DL }));
    await view(1366, 900);
    await open(origin + "/");

    const t = { check, until, wait, ev, send, shot, view, val, state, asks, chatTexts, typeInto, pressEnter, fs, path, DL, handlers, errors,
                origin: () => origin, open: () => open(origin + "/"),
                restartServer: async () => { await stopProc(server); server = null; ({ proc: server } = await startServer(port)); } };
    // ASKY_UI_SECTIONS selects another section file (for diagnostics); acceptance uses the default.
    const sectionFile = process.env.ASKY_UI_SECTIONS ? path.resolve(ROOT, process.env.ASKY_UI_SECTIONS) : "./ui_sections.cjs";
    for (const [name, expected, fn] of require(sectionFile)(t)) {
      const startAt = results.length;
      console.log("== " + name);
      try { await fn(); }
      catch (e) { results.push({ name: "[" + name + "] section error", ok: false, status: "ERROR", detail: e.message }); console.log("ERROR in section: " + e.message); }
      const ran = results.slice(startAt).filter(r => r.status !== "ERROR").length;
      for (let k = ran; k < expected; k++) results.push({ name: "[" + name + "] check " + (k + 1) + " of " + expected, ok: false, status: "NOT_RUN", detail: "section stopped before this check" });
      if (ran > expected) results.push({ name: "[" + name + "] declared " + expected + " checks but ran " + ran, ok: false, status: "ERROR", detail: "update the section's declared count" });
    }
  } catch (e) {
    results.push({ name: "test setup", ok: false, status: "ERROR", detail: e.message }); console.log("SETUP ERROR " + e.message);
  } finally {
    for (const r of results) r.status = r.status || (r.ok ? "PASS" : "FAIL");
    const passed = results.filter(r => r.status === "PASS").length;
    const by = s => results.filter(r => r.status === s).length;
    fs.writeFileSync(path.join(TMP, "ui-results.json"), JSON.stringify({ utc: new Date().toISOString(), passed, total: results.length, failed: by("FAIL"), errors: by("ERROR"), not_run: by("NOT_RUN"), results }, null, 1));
    console.log("FAIL " + by("FAIL") + ", ERROR " + by("ERROR") + ", NOT_RUN " + by("NOT_RUN"));
    console.log(passed + "/" + results.length + " browser checks passed");
    try { ws && ws.close(); } catch {}
    if (chrome) { chrome.kill(); await wait(1500); }
    await stopProc(server);
    for (let i = 0; i < 5; i++) { try { fs.rmSync(RUN, { recursive: true, force: true }); break; } catch { await wait(1000); } }
    console.log(fs.existsSync(RUN) ? "WARNING: temporary browser profile could not be removed: " + RUN : "temporary browser profile removed");
    // 166 declared checks (64 earlier + 67 owner corrections and themes + 5 no-implicit-online-voice
    // + 30 physical-acceptance corrections); diagnostics files declare their own.
    process.exitCode = passed === results.length && results.length >= (process.env.ASKY_UI_SECTIONS ? 1 : 166) ? 0 : 1;
  }
})();
