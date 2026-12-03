# ShanX reusable interface components

Built for Ask Y Phase 1 and intended for reuse in the ASKY overlay and future ShanX apps. **The ASKY overlay and other originals were not modified.** Integration is a later, separately authorised step.

All components live in `web/shanx/`. They are plain browser scripts with no build step, no packages and no network access. Each adds one object to `window.ShanX`. They are loaded in this order (see `web/index.html`):

| File | Provides | Depends on |
|---|---|---|
| `themes.js` (loaded before first paint, not deferred) | `ShanX.createThemes` | — |
| `state.js` | `ShanX.createBus`, `ShanX.voiceBus`, `ShanX.RECOGNITION_ACTIVE` | — |
| `recognition.js` | `ShanX.createRecognition`, `ShanX.createNormalizer` | state |
| `playback.js` | `ShanX.createPlayback`, `ShanX.segmentSpeech` | state |
| `voices.js` | `ShanX.createVoices` | — |
| `player.js` | `ShanX.mountPlayer` | playback |
| `orb.js` | `ShanX.mountOrb`, `ShanX.placeOrb`, `ShanX.ORB_LABELS` | state |
| `cues.js` | `ShanX.createCues` | state |
| `shanx.css` | orb, player and status-chip styles | — |
| `shanx-themes.css` | theme overlays (Kiroween) | — |

App-specific adapters stay outside `shanx/`. In Ask Y these are `web/voice.js` (project-term rules, storage keys, the `window.ASKYVoice` facade) and `web/asky-themes.js` (Ask Y's theme words).

## Shared operational state: `state.js`
`ShanX.voiceBus` holds one state and one optional detail message for the whole page: `idle, starting, listening, processing_speech, recovering, interrupted, review, responding, speaking, paused, error`. Every control renders from it, so the orb, microphone, player and speaker buttons can't disagree. Playback never overwrites an active recognition state.

## Dictation controller and recognition recovery: `recognition.js`
```js
const rec = ShanX.createRecognition({ bus: ShanX.voiceBus, beforeStart: () => playback.stop() });
rec.listen({ onText: (fullText, finalOnly) => …, onEnd: (fullText, reason) => … });  // reason: stopped | interrupted | error
rec.stopListening(); rec.listening; rec.session; rec.canListen; rec.where
```
- There is no silence timeout; the user ends dictation.
- An unexpected end gets exactly one recovery attempt. It counts as confirmed only when the current instance delivers a result, or starts and hears audio, in either callback order.
- Callbacks from replaced instances are ignored.
- The transcript is rebuilt from the full result list, so words never duplicate.
- The component only reports text. **It cannot submit anything** (AUTO-FILL, NEVER AUTO-SEND).

`ShanX.createNormalizer(rules)` suggests context-limited term fixes and returns each change, so the app can offer an undo.

## Audio playback controller: `playback.js`
```js
const pb = ShanX.createPlayback({ bus, voices });
pb.toggle({ id, text })        // same id: play → pause → resume …; another id: ends the old one first
pb.play({ id, audioUrl })      // real audio through an HTMLAudioElement
pb.pause(); pb.resume(); pb.stop(); pb.seek(v); pb.skip(±1); pb.setRate(0.5–2); pb.snapshot(); pb.subscribe(fn)
```
- Only one session plays at a time. Every callback is checked against its own session (and, for speech, its own utterance), so late callbacks can't restart or alter anything.
- **Real audio (`audioUrl`)**: position, duration, seeking and speed come from the media element (`currentTime`, `duration`, `seekable`, `playbackRate`). `timeline: "time"`.
- **Browser voice (`text`)**: the text is split into ordered parts of up to 220 characters, with no length limit and nothing cut. Each line is its own part (titles, list items), then each sentence, so the voice pauses at line breaks and sentence punctuation. SpeechSynthesis has no time timeline, so position is reported as part N of M (`timeline: "parts"`), seeking moves between parts, and no times are shown. Speed and pitch apply from the start of the current part.
- "speaking" is published only after the engine reports that playback actually started.

## Compact audio player: `player.js`
`ShanX.mountPlayer(container, playback)` renders play/pause, back/forward, a seek bar, elapsed/total time (real audio) or "Part N of M" (browser voice), speed (1× default), and **X = stop and close**. Ask Y puts it in a fixed header slot, so it never moves the conversation or covers the composer. The seek bar can be dragged: while dragging it shows the target ("Part 4 of 5", or the real time for audio), and it seeks when released, so speech is not restarted for every step of the drag.

The voice status chip (`.sx-voice-status`) may be a `<button>`; Ask Y wires it to the orb's action, so "Speaking. Tap to pause" and "Listening. Tap to stop" do what they say.

## Voice selection and preferences: `voices.js`
`ShanX.createVoices({ storageKey, allow? })` lists only voices the browser reports, with name, locale, local or online, and "natural" (Natural, Neural, Premium or Enhanced in the name).
- Optional `allow(voice) → boolean` limits the list, the automatic choice and the saved choice to the voices it accepts. A rejected voice is never used, not even as a fallback. Ask Y passes a filter for names starting with "Google" (Owner X, Phase 2), so Microsoft and other voices are not offered. Most desktop Google voices are online, so they speak only after the user chooses one.
- A voice is local only if the browser says `localService === true`. Online voices send the text to their service. They are labelled and never chosen automatically.
- `resolve()` returns `{ voice, explicit, online }` or `{ voice: null, reason: "loading" | "online_only" | "none" | "none_allowed" }`. `none_allowed` means the browser offers voices but `allow` accepts none of them. **The playback component never speaks without a resolved voice.** An utterance with no voice would let the browser pick its default, which may be online (White probe 4dbb635e02ab4c89).
- A saved voice that disappears is reported by `unavailable()`, and the automatic local choice is used instead.
- Speed (0.5–2) and pitch (0.5–1.5) are saved per device.
- `onChange` also fires on the browser's `voiceschanged`.

## Interactive Y orb: `orb.js`
`ShanX.mountOrb(button, { bus, statusEl })` renders the bus state into `data-state`, `aria-label` and a compact status element.

`ShanX.placeOrb(button, { wide, narrow }, mediaQuery)` moves the **same** element between layout slots. There's never a second copy, a duplicate id or a second recognition session.

Visual states map one-to-one to bus states:

| State | Look |
|---|---|
| idle | green and gold |
| listening | electric blue with slow lightning |
| processing_speech | dimmer blue |
| recovering | rotating blue/amber ring |
| review | gold ring |
| responding | rotating gold/green ring |
| speaking | gold glow, not amplitude-synced because no amplitude data exists |
| paused | dotted, desaturated |
| interrupted | amber |
| error | red |

No animation flashes more than three times a second. Under `prefers-reduced-motion`, all animation is removed and the states stay distinct by colour, border and label.

## Themes: `themes.js`, `shanx-themes.css`
```js
const themes = ShanX.createThemes({ storageKey, fallback: "classic", themes: { classic: { label, words: {} }, kiroween: { label, words: { history: "Ghosts of the Past" } } } });
themes.apply("kiroween"); themes.current(); themes.word(key, normal);
```
- Themes are presentation only: `<html data-theme>`, CSS variables and scoped CSS, plus optional wording for elements marked `data-theme-label`. There are no extra pages, components, data stores or engines.
- Switching takes effect immediately and is reversible. It doesn't touch drafts, conversation, audio or recognition.
- A missing or invalid saved theme falls back to Classic.
- Classic has no overrides at all; a test enforces this.
- The Kiroween artwork (inline SVG ghost, CSS stitches) is original to this project, with no remote assets.

## Sound cues: `cues.js`
`ShanX.createCues({ bus, isPlaybackActive })`: short electric clicks synthesised with Web Audio. No audio files are used, so there are no asset licences. Peak gain is 0.05.
- Off unless enabled.
- Refused while recognition is opening or active, or while a reply is playing.
- The app plays "on" and waits for it to finish before opening the microphone, and plays "off" only after the microphone has closed.
- Without Web Audio, no cue plays.

## Integrating into another ShanX app
1. Copy `web/shanx/` unchanged.
2. Load the files in the order above.
3. Write a small adapter like `web/voice.js` with your term rules and storage keys.
4. Give the orb, player and status chip a fixed place in your layout.
5. Run `tools/voice_probe.cjs` against your copy; it loads the same files.

Known limits:
- Pause and resume on browser voices depend on the browser. Android Chrome has been reported to treat pause as cancel; this has not been tested here.
- Real-device microphone and audio behaviour still needs physical acceptance.
