# Spoken replies: seekable audio and natural voices (options for Owner X's decision)

## What Phase 1 ships
- **Browser voice (default, offline-capable).** SpeechSynthesis can speak, pause, resume and cancel. It has **no seekable time timeline**: there's no `currentTime`, no duration and no seeking. Ask Y therefore splits a reply into ordered parts and shows "Part N of M". Seeking moves between parts. No times are shown, because any time would be invented.
- **Real-audio player path (implemented, tested with a real WAV).** `ShanX.createPlayback().play({ audioUrl })` plays genuine audio through an HTML media element, with real elapsed time, duration, seek bar, ±10 s and playback speed. It's ready for any engine that produces audio. **No speech engine that produces audio files is connected yet**, so in normal use replies are spoken by the browser voice.
- **Voice choice.** Settings lists the voices your browser and OS provide, with preview, speed, pitch and a saved choice. The automatic choice uses only voices the browser marks local, preferring your language and Natural or Neural names. If there is none, nothing is spoken and Ask Y says why. It never lets the browser choose its own default, which may be an online voice (fixed after White probe 4dbb635e02ab4c89).

## Why the voice can sound robotic
The browser can only use voices installed on the device, or online voices offered by the browser vendor. On Windows, the classic local voices (for example David and Zira) are older and sound mechanical. Browsers that offer "Natural" online voices send the text to that vendor's service. Ask Y labels such voices and never picks one automatically, because that would send your text off the device.

## Options for genuinely natural, seekable audio (decision needed)
| Option | Natural sound | Seekable timeline | Offline | Cost | Licensing to check | What it needs |
|---|---|---|---|---|---|---|
| A. Keep browser voices (current) | Depends on device; local voices often robotic | No (part-based) | Yes | None | None | Nothing |
| B. Pick a browser "Natural" online voice in Settings | Usually good | No (part-based) | **No**: text goes to the browser vendor | None to Ask Y | Vendor terms | Owner decision on sending reply text off the device |
| C. Local neural TTS engine (e.g. Piper) behind the existing audio path | Good to very good, depends on voice model | **Yes** (real WAV/OGG) | Yes | None | Engine: MIT. **Each voice model has its own licence** (some CC-BY, some non-commercial); must be checked per voice before any commercial redistribution | A new local program and voice files, plus a small local endpoint that returns audio. This adds a dependency and a subprocess, which the current engineering rules forbid in `asky/`, so it needs an explicit exception |
| D. Cloud TTS provider | Very good | Yes | No | Usually paid | Provider terms | Excluded by the current rules (no paid APIs, no external transmission) unless Owner X decides otherwise |

**Recommendation:** C (local neural TTS), added behind the existing `audioUrl` path as an optional provider, with A as the fallback. It keeps replies on the device, gives a real seekable timeline and stays provider-interchangeable.

**Owner X needs to decide:**
1. Whether to allow a local TTS program as a new dependency.
2. Which voice models, after a licence check of each.
3. Whether that program runs as a separate local helper or under an exception to the `asky/` no-subprocess rule.

## Browser and platform behaviour (not yet verified on devices)
- Windows Chrome and Edge: pause and resume of browser voices are expected to work. Long single utterances can stop by themselves after about 15 seconds; speaking in parts avoids this.
- Android Chrome: pause has been reported to behave like cancel. Resume would then restart the current part. **Untested here.**
- Safari and iOS: voices and pause behaviour differ by version. **Untested here.**
- All of this needs the owner's physical listening and device acceptance. Automated tests use a simulated speech engine and a generated WAV; they can't judge how natural a voice sounds.
