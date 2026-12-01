"use strict";
/**
 * ShanX compact audio player (reusable component).
 * Renders inside a container you provide (Ask Y uses a slot in the header, so it never moves the
 * conversation or covers the composer). Shows only what the playback controller really knows:
 *   timeline "time"  (real audio): elapsed / total in m:ss, seek bar in seconds, ±10 s skip.
 *   timeline "parts" (browser voice): "Part 3 of 12", seek bar by part, previous/next part.
 *                    No times are shown, because the browser voice has no time timeline.
 * Controls: play/pause (resume continues from the paused position), skip back/forward, seek bar,
 * speed (1× default), and X = stop and close. Closing ends the session; late callbacks cannot
 * restart it (enforced by the playback controller).
 *
 * API: ShanX.mountPlayer(container, playback, { labels }) → unmount
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  const fmt = (s) => { if (!Number.isFinite(s)) return "--:--"; s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  ShanX.mountPlayer = function (container, playback, opts = {}) {
    const L = { play: "Play", pause: "Pause", back: "Back", fwd: "Forward", close: "Stop and close player", speed: "Playback speed",
                seek: "Playback position", ...(opts.labels || {}) };
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
    const btn = (cls, text, label) => { const b = el("button", "sx-pl-btn " + cls, text); b.type = "button"; b.setAttribute("aria-label", label); b.title = label; return b; };
    const bar = el("div", "sx-player"); bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Spoken reply player"); bar.hidden = true;
    const playBtn = btn("sx-pl-play", "▶", L.play), back = btn("sx-pl-back", "⟲", L.back), fwd = btn("sx-pl-fwd", "⟳", L.fwd);
    const range = el("input", "sx-pl-range"); range.type = "range"; range.min = "0"; range.step = "any"; range.setAttribute("aria-label", L.seek);
    const time = el("span", "sx-pl-time", ""); time.setAttribute("aria-live", "off");
    const speed = el("select", "sx-pl-speed"); speed.setAttribute("aria-label", L.speed);
    for (const r of [0.75, 1, 1.25, 1.5, 1.75, 2]) { const o = el("option", "", r + "×"); o.value = String(r); speed.append(o); }
    speed.value = "1";
    const close = btn("sx-pl-close", "✕", L.close);
    const meta = el("span", "sx-pl-meta", "");
    bar.append(playBtn, back, range, fwd, time, speed, close);
    container.append(bar);
    let dragging = false;
    playBtn.addEventListener("click", () => { const s = playback.snapshot(); if (s.status === "playing") playback.pause(); else if (s.status === "paused") playback.resume(); });
    back.addEventListener("click", () => playback.skip(-1));
    fwd.addEventListener("click", () => playback.skip(1));
    // Dragging shows where playback will go (the part, or the real time for audio files) and seeks
    // when the slider is released (change). Speech is never restarted for every pixel of the drag.
    const preview = () => {
      const s = playback.snapshot(), v = Number(range.value);
      time.textContent = s.timeline === "time" ? fmt(v) + " / " + fmt(s.duration ?? NaN) : "Part " + (Math.round(v) + 1) + " of " + s.parts;
    };
    range.addEventListener("input", () => { dragging = true; preview(); });
    range.addEventListener("change", () => { dragging = false; playback.seek(Number(range.value)); });
    const release = () => { if (dragging) { dragging = false; render(playback.snapshot()); } };   // released without a change
    range.addEventListener("pointerup", () => setTimeout(release, 300));   // after the change event
    range.addEventListener("blur", release);
    speed.addEventListener("change", () => playback.setRate(Number(speed.value)));
    close.addEventListener("click", () => playback.stop());
    function render(s) {
      bar.hidden = !s.itemId;
      bar.dataset.status = s.status; bar.dataset.timeline = s.timeline || "";
      if (!s.itemId) return;
      const playing = s.status === "playing";
      playBtn.textContent = playing ? "⏸" : "▶";
      playBtn.setAttribute("aria-label", playing ? L.pause : s.status === "paused" ? "Resume" : L.play);
      playBtn.disabled = s.status === "starting";
      speed.value = String(s.rate);
      if (s.timeline === "time") {
        range.max = String(s.duration ?? 0); range.step = "0.1"; range.disabled = !s.seekable;
        if (!dragging) { range.value = String(s.position); time.textContent = fmt(s.position) + " / " + fmt(s.duration ?? NaN); } else preview();
        back.setAttribute("aria-label", "Back 10 seconds"); fwd.setAttribute("aria-label", "Forward 10 seconds");
        bar.title = "";
      } else {
        range.max = String(Math.max(0, s.parts - 1)); range.step = "1"; range.disabled = s.parts < 2;
        if (!dragging) { range.value = String(s.part); time.textContent = "Part " + (s.part + 1) + " of " + s.parts; } else preview();
        back.setAttribute("aria-label", "Previous part"); fwd.setAttribute("aria-label", "Next part");
        bar.title = "Browser voice: position is shown by part. This voice has no time timeline, so no times are shown.";
      }
    }
    const off = playback.subscribe(render);
    render(playback.snapshot());
    return () => { off(); bar.remove(); meta.remove(); };
  };
})(window);
