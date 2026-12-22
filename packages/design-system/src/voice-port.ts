import type { VoiceClientMessage, VoiceServerMessage, VoiceServiceChoice, VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";

/** How a document reaches voice input. The Workbench gives it to its own page and to no plugin frame. */
export interface VoicePort {
  settings(): Promise<VoiceSettings>;
  choose(service: VoiceServiceChoice | null): Promise<VoiceSettings>;
  /** One connection; `gone` when it ended without being closed here. */
  open(tell: (message: VoiceServerMessage) => void, gone: () => void): { send(message: VoiceClientMessage): void; close(): void };
  openModelSettings(): void;
}

/** A field that is not the shared input: where it is on the screen now, and how its words are read and written. */
export interface VoiceStripField {
  /** Changes whenever the words do, by anyone. */
  draft(): string;
  /** `here` puts the words at the caret as it is now, otherwise where it was when the dictation began. */
  insert(text: string, here: boolean): void;
  /** Null while it cannot be seen. */
  place(): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null;
  /** The dictation is over, whichever way. */
  done(): void;
}

/** The strip as the field's side holds it. `settle` puts it beside the field again after that moved. */
export interface VoiceStrip { close(): void; settle(): void }

declare global {
  interface Window {
    /** The strip over a field, once its program is in; null where voice input is not reached from this document. */
    molisVoiceStrip?: (field: VoiceStripField) => Promise<VoiceStrip | null>;
  }
}
