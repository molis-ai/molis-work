# @molis-ai/molis-work-service-voice

Voice input the Host offers (`120-2`): the person speaks and the words go into the input they are in. This package holds one dictation from its first sound to its words, chooses between this computer and the transcription service the person agreed to, and keeps the recording, in memory only, until its words arrived or the person let go of it.

## Integration and boundaries

`VoiceInput` is made by the Host's assembly (`installVoiceInput` in `apps/local-host/src/voice/voice-http.ts`), which hands it:
- the connection to the native helper (`VoiceHelperConnection`), whose program is in `apps/local-host/native/voice` and is the only process that opens the microphone;
- the person's choice (`VoiceChoice`), read each time: `"device"`, a `VoiceTranscriptionService`, or `"unavailable"` when a service was chosen and cannot be used.

A page has one connection per dictation (`VOICE_SOCKET_PATH`, contract `services/voice`). `open` gives it a `VoiceDictation` to start, finish, retry and cancel, and tells it how it is going. The page keeps track of the destination field. The socket offers the same public selection as the settings page. The page checks it against the user's choice, then the Host checks the provider, model and origin again before starting the microphone. If they change, a new press is required. Permission checks still apply before sending a recording or using the result.

Adding another way to turn speech into text is another `VoiceTranscriptionService`, or another answer of the helper. The pages and plugins that take dictation do not change.

What stays with the Host: the socket and the settings route, the choice as a grant of the permission service and the sending through the Agent Host (`voice-transcription.ts`), the directory entry `voice.status.read`, and the native helper.

## Development requirements

- Owns: the dictation and its states (`VoiceInput`), the one-at-a-time rule, the recording's lifetime, the helper connection (`VoiceHelperConnection`), the voice error codes (`voiceErrors`).
- Does not own: sockets, HTTP, settings and grants (`apps/local-host/src/voice/`); model addresses, keys and requests (`horizontal/agent-host`); what the person sees (`packages/design-system`: `voice-parts.ts`, `browser/voice.ts`); the connection to a native helper as such (`NativeHelperConnection` in `packages/host-base`).
- Public entry: `@molis-ai/molis-work-service-voice` (`src/index.ts`), exported through `dist`; contract `@molis-ai/molis-work-contracts/services/voice`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - A recording is never written to disk (decision 68) and is discarded once its words arrived, the person let go, or the page went away.
  - Only a page connection of the person starts one; there is no action that does ([S-voice-input](../../docs/system/security-invariants/S-voice-input.md)).
  - A chosen service that cannot be used is said. This computer never stands in for it, nor it for this computer.
  - There is no limit on length of our own. A service's largest request is said a minute ahead, and what was said until then is transcribed.
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/voice-input.test.ts tests/security-invariants-voice-input.test.ts tests/voice-composer.e2e.test.ts`.
- Related handbooks: [Local Host](../../docs/platform/LOCAL-HOST.md), [Plugin development](../../docs/platform/PLUGIN-DEVELOPMENT.md).
