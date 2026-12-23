# Molis Work Voice Helper

The process that opens the microphone when the person dictates ([horizontal/voice](../../../../horizontal/voice/README.md)), and on macOS 26 the one that turns their speech into text. It makes no decisions: the Host's voice service says when to start, stop and let go, on the person's own press.

## Shape

- A standalone `Molis Work Voice Helper.app` (bundle id `com.molis.work.voice-helper`, `LSUIElement`). The Host starts it through LaunchServices, so the microphone permission is recorded under this name whichever way the Host was started. It is separate from the Computer Helper so that no process holds the microphone together with Screen Recording and Accessibility.
- It talks to the Host over a Unix socket the Host opens, one JSON message per line (`NativeHelperConnection` in `packages/host-base`), and exits when the socket closes.
- It is built for macOS 14 or later. The recognizer (`SpeechTranscriber`) exists from macOS 26; before that the helper only records, for a service the person chose.
- A recording is in this process's memory only: 16 kHz mono samples for the recognizer, or AAC at 32 kbps for a service.

## Protocol

A request is `{"id", "op", "params"}`; a reply is `{"id", "ok": true, "result"}` or `{"id", "ok": false, "error": {"code", "message"}}`.

| op | What it does |
| --- | --- |
| `prepare` | Asks for the microphone and, with `device`, makes `language` ready: a language macOS does not have yet is downloaded by the system (`fetching_language` is said first) |
| `start` | Opens the microphone; `compressed` keeps AAC for a service |
| `stop` | Lets the microphone go and keeps the recording |
| `recognize` | The recording as text, on this computer |
| `read` | A piece of the recording as an M4A file (`offset`, `length`; base64) |
| `discard` | Lets the recording go, and stops a recognition that is under way. Requests are done in the order they came, so it ends what an earlier `start` began and never a later one |
| `open_settings` | Opens the microphone page of System Settings and exits: a running process may keep the answer it started with |

Events: `hello` (with the token of this start), `level` (ten times a second while recording: seconds, loudness, bytes), `fetching_language`, `interrupted` (no microphone can go on; what was recorded is kept). When the hardware only changes, a headset turning to its microphone or another input taking over, it goes on with the input that is there now.

## Build and signing

The helper is built with the local-host build on macOS (`native/voice/build.mjs`; an unchanged helper is not signed again) into the ignored `dist/` folder, which ships in the `files` of the local-host package. To build it alone:

```bash
pnpm --filter @molis-ai/molis-work-app-local-host run voice:build
```

`native/sign-helper.sh` signs it as it signs the Computer Helper. What the release has to carry (for `REL-1-1`, `REL-2-FINAL`, `REL-3-A` and `REL-5`):

| Item | Value |
| --- | --- |
| Bundle | `native/voice/dist/Molis Work Voice Helper.app`, executable `voice-helper`, arm64 |
| Signing | Developer ID through `MOLIS_HELPER_SIGNING_IDENTITY`, Hardened Runtime (already on), notarized with the application |
| Entitlement | `com.apple.security.device.audio-input` (`voice.entitlements`) |
| `Info.plist` | `NSMicrophoneUsageDescription`, `NSSpeechRecognitionUsageDescription`, in English, Chinese and Japanese (`InfoPlist.strings`) |
| Symbols | `voice-helper` with the other native programs |
