"use strict";
/**
 * ShanX dictation controller and speech recognition with recovery (reusable component).
 * Extracted unchanged in behaviour from Ask Y's voice.js (verified by White, receipt d8d0f2ac72cd48f3),
 * plus one addition: a "starting" state between the user's tap and the browser's onstart, so no
 * control claims "listening" before recognition has actually begun.
 *
 * Rules (regression-tested by tools/voice_probe.cjs and tools/ui_check.cjs):
 *  - The user decides when dictation ends. No silence timeout of any kind.
 *  - An unexpected end gets exactly one recovery attempt ("recovering"); it is confirmed only when
 *    the CURRENT instance is healthy (delivered a result, or started and heard audio), in either
 *    callback order. A failed attempt ends as "interrupted" with every word kept.
 *  - Callbacks from replaced instances are ignored.
 *  - The transcript is rebuilt from the full result list, so interim→final never duplicates.
 *  - AUTO-FILL, NEVER AUTO-SEND: this component only reports text. It has no way to submit.
 *
 * API: ShanX.createRecognition({ bus, beforeStart })
 *        → { listen({onText, onEnd}), stopListening(), listening, session, canListen, where }
 *      ShanX.createNormalizer(rules) → normalize(text, skipIds) → { text, changes:[{id, from, to}] }
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  const ERRORS = {
    "not-allowed": ["Microphone permission was denied. Allow the microphone for this page in your browser settings, or type instead.", true],
    "service-not-allowed": ["This browser doesn't allow its speech service here. You can type instead.", true],
    "audio-capture": ["No microphone was found. Check that one is connected, or type instead.", true],
    "network": ["The browser's speech service couldn't be reached. What you said so far is kept.", false],
    "language-not-supported": ["Voice input doesn't support this language in your browser.", true],
  };

  ShanX.createNormalizer = function (rules) {
    return function normalize(text, skip = new Set()) {
      let out = String(text || ""); const changes = [];
      for (const r of rules) {
        let n = 0;
        out = out.replace(r.rx, (m) => {
          const id = r.id + ":" + (n++);
          if (m === r.to || skip.has(id)) return m;
          changes.push({ id, from: m, to: r.to });
          return r.to;
        });
      }
      return { text: out, changes };
    };
  };

  ShanX.createRecognition = function ({ bus = ShanX.voiceBus, beforeStart } = {}) {
    const emit = (s, d) => bus.set(s, d);
    let session = null;
    function listen({ onText, onEnd } = {}) {
      const Recognition = root.SpeechRecognition || root.webkitSpeechRecognition;
      if (!Recognition) { emit("error", "Voice input isn't available in this browser. You can type instead."); onEnd?.("", "error"); return null; }
      if (session) return session.stop;
      try { beforeStart?.(); } catch {}
      const s = { kept: "", finals: "", interim: "", userStopped: false, fatal: false, failed: "", rec: null, ended: false,
                  recovering: false, recoveries: 0 };
      const full = () => [s.kept, s.finals, s.interim].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
      function finish(reason) {
        if (s.ended) return; s.ended = true; session = null;
        const text = full();
        if (reason === "interrupted") emit("interrupted", (s.failed ? s.failed + " " : "") + "Voice input stopped. Your words so far are kept; tap the microphone or the Y to continue.");
        else if (reason === "error") emit("error", s.failed);
        else emit(text ? "review" : "idle");
        onEnd?.(text, reason);   // the caller fills the composer; it never sends
      }
      function start() {
        const rec = new Recognition(); s.rec = rec;
        const health = { started: false, audio: false, results: false, error: null };  // this instance only
        s.instance = (s.instance || 0) + 1; s.health = health;
        const live = () => rec === s.rec && !s.ended;
        const healthy = () => health.results || (health.started && health.audio);
        const confirm = () => { if (!healthy() || !s.recovering) return; s.recovering = false; emit("listening"); };
        rec.lang = navigator.language || "en-US"; rec.interimResults = true; rec.continuous = true;
        rec.onstart = () => { if (!live()) return; health.started = true; if (s.recovering) confirm(); else emit("listening"); };
        rec.onaudiostart = () => { if (!live()) return; health.audio = true; confirm(); };
        rec.onspeechend = () => { if (live() && !s.userStopped && !s.recovering) emit("processing_speech"); };
        rec.onspeechstart = () => { if (!live()) return; health.audio = true; confirm(); if (bus.state === "processing_speech") emit("listening"); };
        rec.onresult = (e) => {
          if (!live()) return;
          let finals = "", interim = "";
          for (let i = 0; i < e.results.length; i++) {
            const t = (e.results[i][0]?.transcript || "").trim();
            if (!t) continue;
            if (e.results[i].isFinal) finals += (finals ? " " : "") + t; else interim += (interim ? " " : "") + t;
          }
          s.finals = finals; s.interim = interim; health.results = true; confirm();
          if (!s.recovering && bus.state !== "listening") emit("listening");
          onText?.(full(), !interim);
        };
        rec.onerror = (e) => {
          if (!live() || e.error === "aborted") return;
          if (e.error === "no-speech") { health.audio = true; return; }   // a pause: the service is healthy
          const [msg, fatal] = ERRORS[e.error] || ["Voice input stopped: " + String(e.error || "unknown problem") + ".", false];
          s.failed = msg; s.fatal = s.fatal || fatal; health.error = e.error;
        };
        rec.onend = () => {
          if (!live()) return;
          s.kept = full(); s.finals = ""; s.interim = "";
          if (s.userStopped) return finish("stopped");
          if (s.fatal) return finish("error");
          if (s.recovering) return finish("interrupted");
          s.recovering = true; s.recoveries++;
          emit("recovering");
          try { start(); } catch { finish("interrupted"); }
        };
        rec.start();
      }
      session = { stop: () => { s.userStopped = true; try { s.rec?.stop(); } catch { finish("stopped"); } },
                  info: () => ({ recoveries: s.recoveries, recovering: s.recovering, instance: s.instance,
                                 currentHealthy: !!s.health && (s.health.results || (s.health.started && s.health.audio)) }) };
      emit("starting");   // waiting for the browser: not "listening" until onstart or a result
      try { start(); } catch { s.failed = "Voice input couldn't start in this browser."; session = null; finish("error"); return null; }
      return session.stop;
    }
    return {
      listen,
      stopListening: () => session?.stop(),
      get listening() { return !!session; },
      get session() { return session?.info() || null; },
      get canListen() { return !!(root.SpeechRecognition || root.webkitSpeechRecognition); },
      where: "Speech-to-text is done by your browser's speech service. Some browsers send audio to an online service to do this. Ask Y receives only the text.",
    };
  };
})(window);
