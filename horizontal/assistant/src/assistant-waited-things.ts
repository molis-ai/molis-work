import type { ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { StoredWork } from "./assistant-store.js";

/** Background work of a plugin that a conversation follows (`AssistantJobs`), by the id its plugin gave it. */
export const BACKGROUND_JOB_KIND = "background_job";

/** How one thing stands as it was just looked at. */
export interface Standing {
  readonly subject: ObjectChange["subject"];
  readonly title: string;
  /** Left out: it is there. */
  readonly absent?: true;
  /** One plain word, as the register keeps it. */
  readonly state?: string;
  readonly revision?: string;
}
/**
 * What can be waited for though it is in no plugin's list of things that tell of their changes: a file of the project's folders, a background task the conversation
 * follows, another AI tool's session. What a task or a session comes to is reported to the platform's change register as it happens. Nobody reports a file, so the
 * platform looks at it while one is waited for (`ChangeWaits.lookAfter`), and reports what it finds there like everybody else.
 */
export interface WaitedThing {
  readonly kind: string;
  /** In English, as a list names its kinds: a model reads it. */
  readonly title: string;
  readonly looked_after?: true;
  /** Where it has to stand when the round that waits names nothing else; none: what is in it is judged. */
  readonly until?: readonly string[];
  /** Each time it comes to stand there is waited for, also where it stands there now. */
  readonly again?: true;
  /** Nobody reads it beside this: that it may be told to the conversation is settled by `stands`. */
  readonly unread?: true;
  /** As it stands now, by the id the round has of it; nothing where this conversation may not know. */
  stands(work: StoredWork, id: string, plugin_id?: string): Promise<Standing | undefined>;
}
