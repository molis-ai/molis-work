import type { VoiceClientMessage, VoiceServerMessage, VoiceServiceChoice, VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import type { VoiceField } from "./voice-field.js";

/** How a document reaches voice input. The Workbench gives it to its own page and to no plugin frame. */
export interface VoicePort {
  settings(): Promise<VoiceSettings>;
  choose(service: VoiceServiceChoice | null): Promise<VoiceSettings>;
  /** One connection; `gone` when it ended without being closed here. */
  open(tell: (message: VoiceServerMessage) => void, gone: () => void): { send(message: VoiceClientMessage): void; close(): void };
  openModelSettings(): void;
}

/** A field that is not the shared input, maybe in a plugin's frame: how its words are written, and where it is on the screen now. */
export interface VoiceStripField extends Pick<VoiceField, "mark"> {
  /** As `VoiceField.insert`; a frame answers when its page did. */
  insert(...words: Parameters<VoiceField["insert"]>): boolean | Promise<boolean>;
  /** Null while it cannot be seen; the strip then stays where it is. */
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
