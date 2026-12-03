"use strict";
/*
 * Deterministic voice lifecycle probe: node tools/voice_probe.cjs
 * Loads web/voice.js in a Node vm with a hand-driven fake SpeechRecognition. No browser, no
 * timers: every callback is delivered explicitly, in a chosen order, so results do not depend on
 * timing. Writes .test_tmp/voice-probe.json. Exit 0 only if every check passes.
 */
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const ROOT = path.resolve(__dirname, "..");
// The same files, in the same order, as web/index.html loads them.
const FILES = ["shanx/state.js", "shanx/recognition.js", "shanx/playback.js", "shanx/voices.js", "voice.js"];
const SRCS = FILES.map(f => [f, fs.readFileSync(path.join(ROOT, "web", f), "utf8")]);
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail: String(detail) }); console.log((ok ? "PASS " : "FAIL ") + name + (detail !== "" ? " (" + detail + ")" : "")); };

function load(extra = {}) {
  const instances = [];
  class Rec {
    constructor() { this.n = instances.length + 1; instances.push(this); this.stopped = false; this.started = false; this.throwOnStart = Rec.throwNext; Rec.throwNext = false; }
    start() { if (this.throwOnStart) throw new Error("start failed"); this.started = true; }
    stop() { this.stopped = true; }   // the probe delivers onend itself
  }
  const timers = [];
  const win = { navigator: { language: "en-US" }, addEventListener() {}, SpeechRecognition: Rec,
                setTimeout: (...a) => { timers.push(a); return 0; }, clearTimeout() {}, fetch: () => { throw new Error("voice.js must not fetch"); } };
  const store = {};
  win.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  Object.assign(win, extra);
  win.window = win;
  win.document = { querySelector: () => null };
  const ctx = vm.createContext(win);
  for (const [f, src] of SRCS) vm.runInContext(src, ctx, { filename: f });
  const V = win.ASKYVoice, states = [];
  V.onState(s => states.push(s));
  return { V, Rec, instances, states, timers, cur: () => instances[instances.length - 1] };
}
const result = (r, list) => r.onresult({ resultIndex: 0, results: list.map(([t, fin]) => Object.assign([{ transcript: t }], { isFinal: !!fin })) });
function begin() {
  const h = load(); h.ends = [];
  h.V.listen({ onText: t => { h.text = t; }, onEnd: (t, reason) => h.ends.push({ t, reason }) });
  const r = h.cur(); r.onstart(); r.onaudiostart(); result(r, [["hello world", true]]);
  return h;
}

// 1. Recovery confirmed with callbacks in the usual order (start, audio, then result).
{
  const h = begin();
  h.cur().onend();                                   // unexpected end of a healthy session
  check("A: unexpected end enters 'recovering', not 'listening'", h.V.state === "recovering" && h.V.session.recovering, h.V.state);
  check("A: exactly one replacement started", h.instances.length === 2 && h.cur().started);
  const r = h.cur(); r.onstart();
  check("A: onstart alone does not confirm recovery", h.V.session.recovering && h.V.state === "recovering", h.V.state);
  r.onaudiostart();
  check("A: start + audio confirms recovery for the current instance", !h.V.session.recovering && h.V.state === "listening" && h.V.session.currentHealthy);
  result(r, [["again", true]]);
  check("A: words before and after recovery kept once", h.text === "hello world again", h.text);
  h.cur().onerror({ error: "network" }); h.cur().onend();     // later failure of the recovered session
  check("A: later failure gets exactly one new recovery attempt", h.instances.length === 3 && h.V.state === "recovering");
  h.cur().onend();                                   // that attempt never became healthy
  check("A: failed recovery ends 'interrupted', no further attempts", h.instances.length === 3 && h.V.state === "interrupted");
  check("A: words preserved for the user", h.ends.length === 1 && h.ends[0].reason === "interrupted" && h.ends[0].t === "hello world again", JSON.stringify(h.ends));
}

// 2. Out-of-order: the replacement's result arrives BEFORE its onstart/onaudiostart (receipt a86951428bf14ad3).
{
  const h = begin();
  h.cur().onend();
  const r = h.cur();
  result(r, [["early words", true]]);                // no onstart yet
  check("B: result before onstart confirms recovery", !h.V.session.recovering && h.V.state === "listening", h.V.state + " recovering=" + h.V.session.recovering);
  check("B: early words kept, not lost or duplicated", h.text === "hello world early words", h.text);
  r.onstart(); r.onaudiostart();                     // late callbacks arrive afterwards
  check("B: late onstart/onaudiostart change nothing", h.V.state === "listening" && h.instances.length === 2 && h.text === "hello world early words");
  r.onerror({ error: "network" }); r.onend();
  check("B: next interruption still gets exactly one attempt (was zero)", h.instances.length === 3 && h.V.state === "recovering", h.instances.length + " instances");
  h.cur().onend();
  check("B: then 'interrupted', words kept", h.V.state === "interrupted" && h.ends[0]?.t === "hello world early words", JSON.stringify(h.ends));
}

// 3. Stale callbacks from a replaced instance are ignored.
{
  const h = begin();
  const old = h.cur(); old.onend();
  const r = h.cur(); r.onstart(); r.onaudiostart();
  old.onstart(); old.onaudiostart(); result(old, [["STALE", true]]); old.onerror({ error: "not-allowed" }); old.onend(); old.onspeechend?.();
  check("C: stale callbacks do not change text, state or instance count", h.text === "hello world" && h.V.state === "listening" && h.instances.length === 2, h.text + " / " + h.V.state);
  check("C: stale fatal error does not end dictation", h.V.listening && h.ends.length === 0);
  // a stale result must not confirm a still-unconfirmed replacement either
  r.onend();                                          // healthy current ends → recovery
  const r3 = h.cur(); r.onstart(); r.onaudiostart(); result(r, [["STALE2", true]]);
  check("C: stale callbacks cannot confirm the new replacement", h.V.session.recovering && h.V.state === "recovering" && !h.text.includes("STALE2"), h.V.state);
  r3.onstart(); r3.onaudiostart();
  check("C: only the current instance confirms", !h.V.session.recovering && h.V.state === "listening");
}

// 4. Recovery that never becomes healthy → interrupted; user continues explicitly.
{
  const h = begin();
  h.cur().onend();
  h.cur().onstart();                                  // started but no audio, no results
  h.cur().onend();
  check("D: unhealthy replacement → interrupted after exactly one attempt", h.instances.length === 2 && h.V.state === "interrupted");
  check("D: not listening any more; nothing restarts by itself", !h.V.listening && h.instances.length === 2);
  h.V.listen({ onText: t => { h.text2 = t; }, onEnd: () => {} });   // the user taps the microphone again
  const r = h.cur(); r.onstart(); r.onaudiostart(); result(r, [["continued", true]]);
  check("D: explicit continuation starts a new healthy session", h.instances.length === 3 && h.V.state === "listening" && h.text2 === "continued");
}

// 5. Replacement that throws on start → interrupted, no storm.
{
  const h = begin();
  h.Rec.throwNext = true;
  h.cur().onend();
  check("E: replacement start throws → interrupted, exactly one attempt", h.instances.length === 2 && h.V.state === "interrupted" && h.ends[0]?.t === "hello world");
}

// 6. Many unexpected ends of healthy sessions: one attempt per end, never more.
{
  const h = begin();
  for (let i = 0; i < 5; i++) { h.cur().onend(); const r = h.cur(); result(r, [["w" + i, true]]); }
  check("F: each healthy end gets one attempt (5 ends → 5 replacements)", h.instances.length === 6 && h.V.state === "listening", h.instances.length);
  check("F: all words kept in order", h.text === "hello world w0 w1 w2 w3 w4", h.text);
}

// 7. Initial session: result before onstart; user stop; no timers; never sends.
{
  const h = load(); h.ends = [];
  h.V.listen({ onText: t => { h.text = t; }, onEnd: (t, r) => h.ends.push({ t, r }) });
  result(h.cur(), [["first", false]]);
  result(h.cur(), [["first words", true]]);
  check("G: initial result before onstart is kept; interim replaced by final", h.text === "first words" && h.V.state === "listening", h.text);
  h.cur().onspeechend();
  check("G: pause shows processing_speech and keeps listening", h.V.state === "processing_speech" && h.V.listening);
  check("G: no dictation timer was scheduled", h.timers.length === 0, h.timers.length + " timers");
  h.V.stopListening(); h.cur().onend();
  check("G: user stop ends in review with the words; voice.js never submits", h.V.state === "review" && h.ends[0]?.r === "stopped" && h.ends[0]?.t === "first words");
  check("G: fatal permission error during recovery ends as error, words kept", (() => {
    const k = begin(); k.cur().onend(); k.cur().onerror({ error: "not-allowed" }); k.cur().onend();
    return k.V.state === "error" && k.instances.length === 2 && k.ends[0]?.t === "hello world"; })());
  check("G: 'starting' is shown between the tap and onstart, never 'listening' early", (() => {
    const k = load(); k.V.listen({}); const before = k.V.state; k.cur().onstart(); return before === "starting" && k.V.state === "listening"; })());
}

// ------------------------------------------------------------------ playback (speech)
const LOCAL = { name: "Google Probe Local", lang: "en-US", localService: true, default: true };
function speechWorld(voiceList = [LOCAL]) {
  const made = [];
  const vl = [];
  const synth = { paused: false, speaking: false, spoken: [], cancels: 0, list: voiceList,
    speak(u) { this.spoken.push(u); this.speaking = true; }, cancel() { this.cancels++; this.speaking = false; },
    pause() { this.paused = true; }, resume() { this.paused = false; }, getVoices() { return this.list; },
    addEventListener(t, f) { if (t === "voiceschanged") vl.push(f); }, fireVoicesChanged() { vl.forEach(f => f()); } };
  class Utter { constructor(t) { this.text = t; made.push(this); } }
  const h = load({ speechSynthesis: synth, SpeechSynthesisUtterance: Utter });
  return { ...h, synth, made, P: h.V.playback, last: () => synth.spoken[synth.spoken.length - 1] };
}
{
  const w = speechWorld();
  w.V.toggle({ id: "a", text: "First sentence. Second sentence." });
  check("P1: first click starts; status 'starting' until the engine reports onstart", w.P.snapshot().status === "starting" && w.V.state !== "speaking");
  w.last().onstart();
  check("P1: onstart → playing, orb 'speaking'", w.P.snapshot().status === "playing" && w.V.state === "speaking");
  w.V.toggle({ id: "a", text: "First sentence. Second sentence." });
  check("P1: second click pauses (no restart, no new utterance)", w.P.snapshot().status === "paused" && w.synth.paused && w.made.length === 1 && w.V.state === "paused");
  w.V.toggle({ id: "a", text: "First sentence. Second sentence." });
  check("P1: third click resumes from the same place", w.P.snapshot().status === "playing" && !w.synth.paused && w.made.length === 1 && w.P.snapshot().part === 0);
  w.V.toggle({ id: "a", text: "x" }); w.V.toggle({ id: "a", text: "x" });
  check("P1: further clicks alternate pause/resume, still one utterance", w.P.snapshot().status === "playing" && w.made.length === 1);
  w.last().onend();
  check("P1: parts play in order", w.made.length === 2 && w.last().text === "Second sentence.", w.last().text);
  w.last().onstart(); w.last().onend();
  check("P1: end of reply → idle, player cleared", w.P.snapshot().status === "idle" && w.P.snapshot().itemId === null && w.V.state === "idle");
}
{
  const w = speechWorld();
  const long = Array.from({ length: 160 }, (_, i) => "Sentence number " + i + " says something useful, and then continues a little longer.").join(" ");
  const parts = w.P.segment(long);
  check("P2: reply longer than 3,500 characters is kept whole", long.length > 8000 && parts.join(" ") === long.replace(/\s+/g, " ").trim(), long.length + " chars, " + parts.length + " parts");
  check("P2: every part is at most 220 characters", parts.every(p => p.length <= 220));
  const huge = "word".repeat(600);   // a single 2,400-character token with no spaces
  check("P2: even unbroken text is split without loss", w.P.segment(huge).join("") === huge);
  w.V.toggle({ id: "long", text: long });
  let spokenText = [];
  for (let i = 0; i < parts.length; i++) { const u = w.last(); spokenText.push(u.text); u.onstart(); u.onend(); }
  check("P2: all parts spoken, in order, then idle", spokenText.join(" ") === parts.join(" ") && w.P.snapshot().status === "idle", spokenText.length + " spoken");
}
{
  const w = speechWorld();
  w.V.toggle({ id: "a", text: "Alpha one. Alpha two." }); const ua = w.last(); ua.onstart();
  w.V.toggle({ id: "b", text: "Bravo one. Bravo two." }); const ub = w.last();
  check("P3: choosing another reply ends the first and starts the new one", w.P.snapshot().itemId === "b" && w.synth.cancels >= 1);
  ua.onend(); ua.onstart(); ua.onerror?.({ error: "synthesis-failed" });
  check("P3: stale callbacks from the first reply change nothing", w.P.snapshot().itemId === "b" && w.made.length === 2 && w.P.snapshot().status === "starting");
  ub.onstart();
  check("P3: only one session plays", w.P.snapshot().status === "playing" && w.P.snapshot().itemId === "b");
  w.V.playback.stop();
  const n = w.made.length; ub.onend(); ub.onstart();
  check("P4: X stops and dismisses; late callbacks can't restart it", w.P.snapshot().status === "idle" && w.made.length === n && w.V.state === "idle");
}
{
  const w = speechWorld();
  w.V.toggle({ id: "s", text: "One. Two. Three. Four." }); w.last().onstart();
  const old = w.last();
  w.P.skip(1);
  check("P5: skip forward moves to the next part", w.P.snapshot().part === 1 && w.last().text === "Two.");
  old.onend();
  check("P5: the cancelled part's onend is ignored", w.P.snapshot().part === 1 && w.made.length === 2);
  w.P.seek(3);
  check("P5: seek by part", w.P.snapshot().part === 3 && w.last().text === "Four.");
  w.P.skip(-1);
  check("P5: skip back", w.P.snapshot().part === 2 && w.last().text === "Three.");
  w.last().onstart(); w.P.setRate(1.5);
  check("P5: speed change restarts the current part at the new speed", w.last().rate === 1.5 && w.P.snapshot().rate === 1.5 && w.P.snapshot().part === 2);
  check("P5: speech timeline is 'parts' (no fabricated times)", w.P.snapshot().timeline === "parts" && w.P.snapshot().duration === null);
  w.P.pause(); w.P.skip(1);
  check("P5: seeking while paused stays paused and remembers the part", w.P.snapshot().status === "paused" && w.P.snapshot().part === 3);
  const before = w.made.length; w.P.resume();
  check("P5: resume after a paused seek speaks the new part", w.made.length === before + 1 && w.last().text === "Four.");
}
{
  const w = speechWorld();
  w.V.setState("listening");
  w.V.toggle({ id: "q", text: "Hi." }); w.last().onstart();
  check("P6: playback never overwrites an active listening state", w.V.state === "listening");
  w.V.setState("idle"); w.P.stop();
  w.V.toggle({ id: "q2", text: "Hi there." }); w.last().onstart();
  w.V.listen({});
  check("P6: starting dictation stops playback first", w.P.snapshot().status === "idle" && w.V.state === "starting");
}
// ------------------------------------------------------------------ playback (real media timeline)
{
  const els = [];
  class FakeAudio {
    constructor() { this.ls = {}; this.currentTime = 0; this.duration = NaN; this.paused = true; this.playbackRate = 1; this.ended = false;
      this.seekable = { length: 0, end: () => this.duration }; els.push(this); }
    addEventListener(t, f) { (this.ls[t] = this.ls[t] || []).push(f); }
    fire(t) { (this.ls[t] || []).forEach(f => f({})); }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; this.fire("pause"); }
    removeAttribute() { this.src = ""; } load() {}
  }
  const h = load({ Audio: FakeAudio, speechSynthesis: { cancel() {}, getVoices: () => [], speak() {} }, SpeechSynthesisUtterance: class {} });
  const P = h.V.playback;
  P.play({ id: "m", audioUrl: "blob:test" }); const a = els[0];
  check("M1: real audio: not 'speaking' until the element fires 'playing'", P.snapshot().status === "starting" && h.V.state !== "speaking");
  a.duration = 12; a.seekable.length = 1; a.fire("loadedmetadata"); a.fire("playing");
  check("M1: duration and timeline come from the element", P.snapshot().duration === 12 && P.snapshot().timeline === "time" && P.snapshot().seekable && h.V.state === "speaking");
  P.seek(5);
  check("M2: seek sets the element's currentTime", a.currentTime === 5 && P.snapshot().position === 5);
  P.skip(1);
  check("M2: forward 10 s (clamped to duration)", a.currentTime === 12);
  P.skip(-1);
  check("M2: back 10 s", a.currentTime === 2);
  P.setRate(1.75);
  check("M3: speed sets playbackRate", a.playbackRate === 1.75 && P.snapshot().rate === 1.75);
  P.toggle({ id: "m", audioUrl: "blob:test" });
  check("M4: pause keeps the position", P.snapshot().status === "paused" && a.currentTime === 2 && h.V.state === "paused");
  P.toggle({ id: "m", audioUrl: "blob:test" }); a.fire("playing");
  check("M4: resume continues from the same position", P.snapshot().status === "playing" && a.currentTime === 2);
  P.stop();
  a.fire("playing"); a.fire("ended"); a.fire("timeupdate");
  check("M5: X stops; late media events are ignored", P.snapshot().status === "idle" && a.src === "" && h.V.state === "idle");
  P.play({ id: "m2", audioUrl: "blob:test2" }); const b = els[1];
  check("M5: unknown duration is reported as unknown, not guessed", P.snapshot().duration === null);
  b.fire("error");
  check("M6: media error ends the session with a message", P.snapshot().status === "idle" && h.V.state === "error");
}
// ------------------------------------------------------------------ voices
{
  const list = [{ name: "Google Online Aria (Natural)", lang: "en-US", localService: false }, { name: "Google Plain Zira", lang: "en-US", localService: true },
                { name: "Google Local Jenny Natural", lang: "en-US", localService: true }, { name: "Google Hortense", lang: "fr-FR", localService: true }];
  const w = speechWorld(list); const VO = w.V.voices;
  check("V1: lists every browser voice with locale, local/online and natural flags", VO.list().length === 4 && VO.list()[0].local === false && VO.list()[2].natural);
  check("V1: default prefers a local natural voice in the page language; never an online one", VO.current().name === "Google Local Jenny Natural");
  VO.setPrefs({ voice: "Google Plain Zira", rate: 1.25, pitch: 0.9 });
  check("V2: saved choice is used and persisted", VO.current().name === "Google Plain Zira" && VO.prefs().rate === 1.25 && VO.prefs().pitch === 0.9);
  w.V.toggle({ id: "v", text: "Hello." });
  check("V2: utterance uses the chosen voice, speed and pitch", w.last().voice.name === "Google Plain Zira" && w.last().rate === 1.25 && w.last().pitch === 0.9);
  VO.setPrefs({ voice: "Removed Voice" });
  check("V3: a saved voice that disappeared is reported and the default is used", VO.unavailable() === "Removed Voice" && VO.current().name === "Google Local Jenny Natural");
  VO.setPrefs({ rate: 99, pitch: -4 });
  check("V3: out-of-range preferences are clamped", VO.prefs().rate === 2 && VO.prefs().pitch === 0.5);
}

// ------------------------------------------------------------------ no implicit (possibly online) default voice
// White probe 4dbb635e02ab4c89: with an online-only inventory, playback still called speak() with no voice.
{
  const everyUtteranceHasVoice = (w) => w.synth.spoken.every(u => u.voice && typeof u.voice.name === "string");
  // N1 explicit local voice
  const a = speechWorld([LOCAL, { name: "Google Probe Online", lang: "en-US", localService: false, default: false }]);
  a.V.toggle({ id: "n1", text: "Local one. Local two." }); a.last().onstart(); a.last().onend(); a.last().onstart(); a.last().onend();
  check("N1: automatic voice is the local one, on every part", a.synth.spoken.length === 2 && a.synth.spoken.every(u => u.voice.name === "Google Probe Local") && a.P.snapshot().status === "idle");
  // N2 online-only inventory (White's case)
  const b = speechWorld([{ name: "Google Online default", lang: "en-US", localService: false, default: true }]);
  const okB = b.V.toggle({ id: "n2", text: "Synthetic voice privacy probe." });
  check("N2: online-only list: no automatic voice, speak() never called", b.V.voices.current() === null && b.synth.spoken.length === 0 && okB === false);
  check("N2: plain explanation shown; no player, no 'speaking'", b.V.state === "error" && /online voices/.test(b.V.detail) && b.P.snapshot().itemId === null);
  // N3 empty inventory, then voices arrive later (asynchronous loading)
  const c = speechWorld([]);
  let changes = 0; c.V.voices.onChange(() => changes++);
  c.V.toggle({ id: "n3", text: "Hello." });
  check("N3: empty list (still loading): nothing spoken, 'not ready yet' message", c.synth.spoken.length === 0 && /yet/.test(c.V.detail) && c.V.voices.resolve().reason === "loading");
  c.synth.list = [LOCAL]; c.synth.fireVoicesChanged();
  c.V.setState("idle"); c.V.toggle({ id: "n3b", text: "Hello again." });
  check("N3: after voiceschanged the list refreshes and the local voice is used", changes >= 1 && c.synth.spoken.length === 1 && c.last().voice.name === "Google Probe Local");
  // N4 a voice reported without localService:true is not treated as local
  const d = speechWorld([{ name: "Google Unknown origin", lang: "en-US", default: true }]);
  d.V.toggle({ id: "n4", text: "Hello." });
  check("N4: voice with unknown locality is not used automatically", d.synth.spoken.length === 0 && d.V.voices.list()[0].local === false);
  // N5 disappearing voice: saved local voice removed → another local; then all local voices removed → silence
  const e = speechWorld([LOCAL, { name: "Google Saved Local", lang: "en-US", localService: true }, { name: "Google Probe Online", lang: "en-US", localService: false }]);
  e.V.voices.setPrefs({ voice: "Google Saved Local" });
  e.V.toggle({ id: "n5", text: "One." }); const used1 = e.last().voice.name; e.last().onstart(); e.last().onend();
  e.synth.list = e.synth.list.filter(v => v.name !== "Google Saved Local"); e.synth.fireVoicesChanged();
  e.V.toggle({ id: "n5b", text: "Two." }); const used2 = e.last().voice.name; e.last().onstart(); e.last().onend();
  e.synth.list = e.synth.list.filter(v => v.localService === false); e.synth.fireVoicesChanged();
  const before = e.synth.spoken.length; e.V.toggle({ id: "n5c", text: "Three." });
  check("N5: saved voice used; when it disappears another LOCAL voice is used; never the online one", used1 === "Google Saved Local" && used2 === "Google Probe Local" && e.synth.spoken.length === before && e.V.voices.unavailable() === "Google Saved Local");
  // N6 explicit online choice is respected and disclosed
  const f = speechWorld([LOCAL, { name: "Google Probe Online", lang: "en-US", localService: false }]);
  f.V.voices.setPrefs({ voice: "Google Probe Online" });
  f.V.toggle({ id: "n6", text: "Chosen online." }); f.last().onstart();
  check("N6: explicitly chosen online voice is used and marked online", f.last().voice.name === "Google Probe Online" && f.P.snapshot().voice.online === true && f.P.snapshot().voice.explicit === true);
  // N7 voice disappears in the middle of a reply → remaining parts are not handed to the default voice
  const g = speechWorld([LOCAL]);
  g.V.toggle({ id: "n7", text: "Part one. Part two. Part three." }); const first = g.last(); first.onstart();
  g.synth.list = []; first.onend();
  check("N7: voice gone mid-reply: stops with a message, no voiceless utterance", g.synth.spoken.length === 1 && g.P.snapshot().status === "idle" && g.V.state === "error");
  // N8 stale callbacks after a refused or ended session change nothing
  first.onstart(); first.onend(); first.onerror?.({ error: "synthesis-failed" });
  check("N8: stale callbacks from the ended session change nothing", g.synth.spoken.length === 1 && g.P.snapshot().itemId === null);
  check("N9: across all these cases, every utterance carried an explicit voice", [a, c, e, f, g].every(everyUtteranceHasVoice));
  // N10 White's exact scenario, reproduced
  const h = speechWorld([{ name: "Google Online default", lang: "en-US", localService: false, default: true }]);
  h.P.play({ id: "test-only", text: "Synthetic voice privacy probe." });
  check("N10: White probe 4dbb635e02ab4c89 scenario: no implicit browser-default speech", h.synth.spoken.length === 0);
}

// ------------------------------------------------------------------ Google voices only (Owner X, Phase 2)
{
  const MS_LOCAL = { name: "Microsoft Zira - English (United States)", lang: "en-US", localService: true, default: true };
  const MS_NATURAL = { name: "Microsoft Aria Online (Natural) - English (United States)", lang: "en-US", localService: false };
  const G_ONLINE = { name: "Google US English", lang: "en-US", localService: false };
  const a = speechWorld([MS_LOCAL, MS_NATURAL, G_ONLINE]);
  check("G1: only Google voices are listed; Microsoft voices are not", a.V.voiceFamily === "Google" && a.V.voices.list().length === 1 && a.V.voices.list()[0].name === "Google US English");
  a.V.toggle({ id: "g1", text: "Hello." });
  check("G2: a local Microsoft default is never used as a fallback; online Google is not used unchosen", a.synth.spoken.length === 0 && a.V.voices.current() === null && a.V.voices.resolve().reason === "online_only");
  a.V.voices.setPrefs({ voice: MS_LOCAL.name }); a.V.setState("idle"); a.V.toggle({ id: "g2", text: "Hello." });
  check("G3: a saved Microsoft voice is reported unavailable and not spoken with", a.synth.spoken.length === 0 && a.V.voices.unavailable() === MS_LOCAL.name);
  a.V.voices.setPrefs({ voice: G_ONLINE.name }); a.V.setState("idle"); a.V.toggle({ id: "g3", text: "Hello." });
  check("G3: an explicitly chosen Google voice is used", a.synth.spoken.length === 1 && a.last().voice.name === "Google US English");
  const b = speechWorld([MS_LOCAL, MS_NATURAL]);
  b.V.toggle({ id: "g4", text: "Hello." });
  check("G4: no Google voice offered: reason none_allowed, nothing spoken, plain message", b.synth.spoken.length === 0 && b.V.voices.resolve().reason === "none_allowed" && b.V.state === "error" && /allowed/.test(b.V.detail));
}

// ------------------------------------------------------------------ pauses and seeking (owner corrections 4 and 7)
{
  const w = speechWorld();
  const text = "3 unfinished requests\nNone of these are confirmed done.\nFix the login page.\nWrite the weekly report\nCheck backups, then rotate logs.";
  const parts = w.P.segment(text);
  check("S1: every line is its own part (title and list items are not run together)", parts.length === 5 && parts[0] === "3 unfinished requests" && parts[3] === "Write the weekly report", JSON.stringify(parts));
  check("S1: punctuation inside a line is kept; nothing is lost", parts[4] === "Check backups, then rotate logs." && parts.join(" ") === text.replace(/\s+/g, " ").trim());
  check("S2: sentences within one line are still separate parts", w.P.segment("One. Two? Three!").length === 3);
  w.V.toggle({ id: "seek", text }); w.last().onstart();
  w.P.seek(2);
  check("S3: seeking lands on an intermediate part and speaks it", w.P.snapshot().part === 2 && w.last().text === "Fix the login page.");
  check("S3: speech seeking is by part only; no time is invented", w.P.snapshot().timeline === "parts" && w.P.snapshot().duration === null && w.P.snapshot().seekable === true);
}

const passed = results.filter(r => r.ok).length;
fs.mkdirSync(path.join(ROOT, ".test_tmp"), { recursive: true });
fs.writeFileSync(path.join(ROOT, ".test_tmp", "voice-probe.json"), JSON.stringify({ utc: new Date().toISOString(), passed, total: results.length, results }, null, 1));
console.log(passed + "/" + results.length + " voice probe checks passed");
process.exitCode = passed === results.length ? 0 : 1;
