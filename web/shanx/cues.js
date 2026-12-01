"use strict";
/**
 * ShanX sound cues (reusable, optional). Short "electrical" activation/deactivation sounds,
 * synthesised on the fly with the Web Audio API: no audio files, no downloads, no licences needed.
 * Off unless enabled; quiet (peak gain 0.05) when enabled.
 *
 * Separation rules, so a cue is never transcribed or heard over a spoken reply:
 *  - play() refuses while recognition is active or opening, or while a spoken reply is playing.
 *  - The application plays "on" BEFORE starting recognition and waits for it to finish
 *    (ShanX cues report their length); "off" is played only after recognition has fully ended.
 *  - If Web Audio is unavailable, cues are silently skipped (never faked).
 *
 * API: ShanX.createCues({ bus, isPlaybackActive, enabled }) → {
 *   play(name) → Promise<boolean played>, setEnabled(bool), enabled, durationMs }
 * names: "on", "off", "restore"
 */
(function (root) {
  const ShanX = root.ShanX = root.ShanX || {};
  const SHAPES = { on: [220, 880, 0.14], off: [880, 220, 0.14], restore: [330, 990, 0.32] };
  ShanX.createCues = function ({ bus = ShanX.voiceBus, isPlaybackActive = () => false, enabled = false } = {}) {
    let on = !!enabled, ctx = null;
    const Ctx = root.AudioContext || root.webkitAudioContext;
    const durationMs = 180;
    function play(name) {
      const shape = SHAPES[name];
      if (!on || !shape || !Ctx) return Promise.resolve(false);
      if (ShanX.RECOGNITION_ACTIVE.has(bus.state) || isPlaybackActive()) return Promise.resolve(false);
      try {
        ctx = ctx || new Ctx();
        const [f0, f1, len] = shape, t = ctx.currentTime;
        const osc = ctx.createOscillator(), gain = ctx.createGain(), buzz = ctx.createOscillator(), bgain = ctx.createGain();
        osc.type = "sawtooth"; osc.frequency.setValueAtTime(f0, t); osc.frequency.exponentialRampToValueAtTime(f1, t + len);
        buzz.type = "square"; buzz.frequency.setValueAtTime(60, t); bgain.gain.setValueAtTime(18, t);
        buzz.connect(bgain); bgain.connect(osc.frequency);                 // a little 60 Hz "electric" wobble
        gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(0.05, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + len);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(t); buzz.start(t); osc.stop(t + len + 0.02); buzz.stop(t + len + 0.02);
        return new Promise(r => { osc.onended = () => r(true); });
      } catch { return Promise.resolve(false); }
    }
    return { play, setEnabled: (v) => { on = !!v; }, get enabled() { return on; }, durationMs };
  };
})(window);
