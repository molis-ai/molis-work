# Voice input (dictation lifetime and helper connection)

**In plain words:** manages one dictation at a time from microphone start to transcribed words — on-device or through the person's chosen transcription service — while holding the audio recording in memory only until it finishes or is cancelled.

**Authoritative package description:** [`horizontal/voice/README.md`](../../horizontal/voice/README.md) (package name `@molis-ai/molis-work-service-voice`).

## Provides

- **Single-microphone dictation state machine (`VoiceInput`)**: enforces one active dictation per Home, checks availability against the person's explicit route (`"device"`, chosen `VoiceTranscriptionService`, or `"unavailable"` — never silently substituting one for the other), streams status/levels to the owning page (`VoiceDictation`), supports retry while a failed take is still kept, and discards the recording in memory on completion, cancellation or disconnect (decision 68).
- **Native helper connection and errors (`VoiceHelperConnection`, `voiceErrors`)**: connects to the macOS voice helper (`apps/local-host/native/voice`, the only process that opens the microphone) over `NativeHelperConnection` (`packages/host-base`) and maps helper/platform refusals to structured `voice.*` error codes.

## Does not own

The `/voice` WebSocket, `/api/voice/settings` route and `voice.status.read` directory entry (`apps/local-host/src/voice/voice-http.ts`), the person's transcription-service grant and Agent Host dispatch (`apps/local-host/src/voice/voice-transcription.ts`), the native Swift helper (`apps/local-host/native/voice`), or the workbench voice strip UI (`packages/design-system/src/browser/voice.ts`, `apps/workbench/src/browser/plugin-frame/voice.ts`).

## Current source and requirements

`horizontal/voice` + Host wiring in `apps/local-host/src/voice/`. See [Call chains §11.8](../system/CALL-CHAINS.md#118-chain-g-voice-input-horizontalvoice) and [S-voice-input](../system/security-invariants/S-voice-input.md).
