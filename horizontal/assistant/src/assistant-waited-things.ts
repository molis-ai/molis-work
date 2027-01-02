import type { ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { StoredWork } from "./assistant-store.js";

/** Background work of a plugin that a conversation follows (`AssistantJobs`), by the id its plugin gave it. */
export const BACKGROUND_JOB_KIND = "background_job";
/** The one word there is for where a thing stands that only comes to be, such as a file. */
export const PRESENT = "present";
/** Where it stands cannot be told for the moment, though it is there. */
export const UNKNOWN = "unknown";

/** How one thing stands as it was just looked at. */
export interface Standing {
  readonly subject: ObjectChange["subject"];
  readonly title: string;
  /** Left out: it is there. */
  readonly absent?: true;
  /** One plain word, as the register keeps it. */
  readonly state?: string;
  readonly revision?: string;
  /** When it last changed or came to where it is, where that is known. */
  readonly changed_at?: string;
  /** What is in it as its digest: what this conversation wrote there itself is no news to it (`AgentTurnChanges`). */
  digest?(): Promise<string | undefined>;
}
/**
 * What can be waited for though it is in no plugin's list of things that tell of their changes: a file of the project's folders, a background task the conversation
 * follows, another AI tool's session. The platform looks at it once a minute while one is waited for (`ChangeWaits.lookAfter`), and tells the change register what
 * became of it like everybody else. Looking opens no project and starts no plugin.
 */
export interface WaitedThing {
  readonly kind: string;
  /** What it can come to, each of which ends the wait, whatever the round names. None: what is waited for is that it is there, or what it says. */
  readonly ends?: readonly string[];
  /** It comes there again and again, and `state` says so while it is on its way: waited for is the next time. Its `revision` is a count that only grows, and where it stands there now it has to be more. */
  readonly again?: string;
  /** Where the person sees it, as no plugin reads it to them (`AssistantWaitedObject.opens`). */
  readonly opens?: "file" | "session";
  /** Nobody reads it beside this: that it may be told to the conversation is settled by `stands`. */
  readonly unread?: true;
  /**
   * As it stands now; nothing where that cannot be told just now. Throws `forbidden` or `not_found` where this conversation may not know of it, or may no longer.
   * `asked`: a round begins to wait, and may name it as it has it, such as a path in the folder it works in (`folder`). Otherwise `id` is the one it was told by.
   * `to_read`: what is in it is waited for, so that it has to be readable and not only there.
   */
  stands(work: StoredWork, id: string, of?: { readonly plugin_id?: string; readonly asked?: { readonly folder?: string }; readonly to_read?: boolean }): Promise<Standing | undefined>;
}
