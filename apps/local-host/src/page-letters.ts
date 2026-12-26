import { createHash } from "node:crypto";
import {
  ActionError, bindActionHandler, requireSynchronous, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionProviderRegistration, type ExactActionReference, type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import type { HostProjects } from "./project-host-ports.js";
import { commitProjectReview, projectReviewForSystemWrite } from "./project-review-commands.js";

/**
 * The letters the person sends from a card on a plugin's page (S-plugin-letter-card). Pressing Send keeps the letter as a request of the
 * platform's own, `letter-card.send`, decided like every other send (`decideProjectReview`): the person's decision is on record before the letter
 * leaves, and what becomes of it is kept here, whether or not the page is still there. Its words are kept only until it leaves.
 */
export const PAGE_LETTERS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS page_letters (
    request_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, plugin_id TEXT NOT NULL, action_json TEXT NOT NULL, input_json TEXT,
    recipients TEXT NOT NULL, subject TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pressed', 'leaving', 'sent')), pressed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS page_letters_plugin ON page_letters (project_id, plugin_id, pressed_at);`,
  forgetProject: { id: "page-letters", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM page_letters WHERE project_id = ?").run(projectId); } },
};

export const LETTERS_PROVIDER_ID = "system.letters";
/** Long enough to see that someone was already written to; the decision itself stays in the project's approvals. */
const KEPT_MS = 30 * 86_400_000;

export interface Letter { readonly account: string; readonly to: string; readonly subject: string; readonly text: string }
interface LetterCommand { readonly request_id: string; readonly action: ExactActionReference; readonly input: Letter }
interface LetterRow { readonly request_id: string; readonly project_id: string; readonly action_json: string; readonly input_json: string | null; readonly state: "pressed" | "leaving" | "sent" }
/** `checking`: it was on its way when the answer was lost, so it may have arrived. */
export interface RecentLetter { readonly state: "sending" | "checking" | "sent"; readonly to: string; readonly subject: string; readonly pressed_at: string }

/** The letters this process has in hand, with why one was not sent. What is not here and not known to be sent was cut off. */
const inHand = new Map<string, { failure?: unknown }>();
const inLetters = <T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T => withHomeDatabase<T>(home, PAGE_LETTERS_HOME_TABLES, work);
/** What is past its time goes, and so do the words of a letter that was pressed when an earlier process ended: it was never decided. */
function tidy<Writer extends { prepare(sql: string): { all(...values: string[]): unknown; run(...values: string[]): unknown } }>(writer: Writer, now: Date): Writer {
  for (const { request_id: id } of writer.prepare("SELECT request_id FROM page_letters WHERE state = 'pressed'").all() as { request_id: string }[]) if (!inHand.has(id)) writer.prepare("DELETE FROM page_letters WHERE request_id = ?").run(id);
  writer.prepare("DELETE FROM page_letters WHERE pressed_at < ?").run(new Date(now.getTime() - KEPT_MS).toISOString());
  return writer;
}
/** Bookkeeping that cannot change what is said of a letter: a failure is logged and the row stays as it was. */
const noted = (event: string, write: () => void): void => { try { write(); } catch (error) { hostLog.warn("letters", event, error); } };
const forget = (home: string, id: string) => inLetters<void>(home, ({ writer }) => { writer.prepare("DELETE FROM page_letters WHERE request_id = ?").run(id); });

/**
 * Keeps a letter the person pressed Send on, has `decide` decide it, and says what became of it: it returns once the service took the letter, and
 * throws what stopped it otherwise. One that was not decided, or did not leave, is not kept.
 */
export async function sendLetter(home: string, letter: LetterCommand & { readonly project_id: string; readonly plugin_id: string }, decide: () => Promise<unknown>): Promise<void> {
  const { request_id, project_id, plugin_id, action, input } = letter, own: { failure?: unknown } = {}, now = new Date();
  inHand.set(request_id, own);
  try {
    inLetters<void>(home, ({ writer }) => {
      tidy(writer, now);
      writer.prepare("INSERT INTO page_letters (request_id, project_id, plugin_id, action_json, input_json, recipients, subject, state, pressed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pressed', ?)")
        .run(request_id, project_id, plugin_id, canonicalJsonText(action, "null"), canonicalJsonText(input, "null"), input.to, input.subject, now.toISOString());
    });
    await decide();
    if (own.failure !== undefined) throw own.failure;
  } finally {
    inHand.delete(request_id);
    // Whatever became of the letter is said already: a row left behind is tidied away the next time.
    noted("letter_not_tidied", () => inLetters<void>(home, ({ writer }) => { writer.prepare("DELETE FROM page_letters WHERE request_id = ? AND state = 'pressed'").run(request_id); }));
  }
}

/** What the person sent from this plugin's pages in this space, newest first, for as long as it is kept. */
export function recentLetters(home: string, projectId: string, pluginId: string): RecentLetter[] {
  return inLetters<RecentLetter[]>(home, ({ writer }) => (tidy(writer, new Date()).prepare("SELECT request_id, recipients, subject, state, pressed_at FROM page_letters WHERE project_id = ? AND plugin_id = ? AND state <> 'pressed' ORDER BY pressed_at DESC, rowid DESC")
    .all(projectId, pluginId) as unknown as { request_id: string; recipients: string; subject: string; state: "leaving" | "sent"; pressed_at: string }[])
    .map(row => ({ state: row.state === "sent" ? "sent" as const : inHand.has(row.request_id) ? "sending" as const : "checking" as const, to: row.recipients, subject: row.subject, pressed_at: row.pressed_at })));
}

/** Refused before it left, in the words of whoever refused it. Anything else may have gone out. */
const notSent = (error: unknown) => error instanceof ActionError && error.recovery !== "check_result";

const LETTER_KIND = "page_letter";
const text = { type: "string" } as const, id = { type: "string", minLength: 1 } as const;
const sendInput = { type: "object", properties: {
  request_id: id,
  action: { type: "object", properties: { capability_id: id, provider_id: id }, required: ["capability_id", "provider_id"] },
  input: { type: "object", properties: { account: id, to: id, subject: text, text: id }, required: ["account", "to", "subject", "text"] },
}, required: ["request_id", "action", "input"] } as const;
const metadata = { scope: "project", audiences: ["user"], permissions: [], subject_kinds: [LETTER_KIND] } as const;
export const letterActions = {
  waiting: { capability_id: "letter-card.waiting", operation: "query", action: { ...metadata, title: "Letter waiting to be sent", description: "Read the letter the person has just pressed Send on, as the platform keeps it.",
    kind: "query", effect: "read", input_schema: TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, output_schema: { type: "object" } } } as ActionDefinition<InferActionInput<typeof TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA>, TrustedReviewOffer>,
  send: { capability_id: "letter-card.send", operation: "command", action: { ...metadata, title: "Send a letter", description: "Send the letter the person has just read and approved on the platform's card, once.",
    kind: "operation", effect: "local_write", scheduling: "concurrent", requires_trusted_decision: true, trusted_decision_request: { capability_id: "letter-card.waiting" }, trusted_send: { action: "action", input: "input" },
    input_schema: sendInput, output_schema: { type: "object", properties: { sent: { const: true } }, required: ["sent"] } } } as ActionDefinition<InferActionInput<typeof sendInput>, { sent: true }>,
};
export const LETTER_SEND = { capability_id: letterActions.send.capability_id, provider_id: LETTERS_PROVIDER_ID } as const;

const missing = () => new ActionError("actions.missing", "No such letter waits to be sent", { text_key: "workbench.agent-review.review-missing" });

export function lettersProvider(home: string, host: HostProjects, clientFor: (caller: ActionCallContext) => ActionClient, resolveProject: (projectId: string) => Promise<LocalHostProjectReference | null>): ActionProviderRegistration {
  const waiting = (projectId: string | null, requestId: string): LetterCommand => {
    const row = inLetters<LetterRow | undefined>(home, ({ writer }) => writer.prepare("SELECT * FROM page_letters WHERE request_id = ?").get(requestId) as LetterRow | undefined);
    if (!row || row.project_id !== projectId || row.state !== "pressed" || row.input_json === null) throw missing();
    return { request_id: requestId, action: JSON.parse(row.action_json) as ExactActionReference, input: JSON.parse(row.input_json) as Letter };
  };
  return {
    provider: { provider_id: LETTERS_PROVIDER_ID, title: "信", title_text: { owner: "workbench", key: "workbench.provider.letters" }, kind: "system" },
    definitions: [letterActions.waiting, letterActions.send],
    handlers: [
      bindActionHandler(letterActions.waiting, ({ request_id }, caller): TrustedReviewOffer => {
        const command = waiting(caller.project_id, request_id), { to, subject } = command.input;
        return {
          request: { summary: readWorkbenchText("workbench.letter-card.decision", undefined, textArgs({ to, subject })), requirements: [], approver: { kind: "person" }, expires_at: null,
            choices: [{ id: "send", label: { key: "workbench.letter-card.send" }, accepts: [], returns: [], availability: { available: true } }] },
          target: { subject: { kind: LETTER_KIND, id: request_id }, version: createHash("sha256").update(canonicalJsonText(command, "null")).digest("hex") },
          commands: { send: command },
        };
      }),
      bindActionHandler(letterActions.send, async (input, caller) => {
        const check = () => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.()); };
        await caller.beforeEffect();
        check();
        const bound = projectReviewForSystemWrite(caller, caller.project_id!, LETTERS_PROVIDER_ID), project = await resolveProject(caller.project_id!), own = inHand.get(input.request_id);
        if (!project || !own || canonicalJsonText(waiting(caller.project_id, input.request_id), "null") !== canonicalJsonText(input, "null")) throw missing();
        // It is marked as leaving in the decision's own transaction: no letter leaves that the platform does not know of.
        try {
          await host.withProject(project, ({ store }) => store.db.transaction(() => {
            commitProjectReview(store.db, bound.held, check);
            inLetters<void>(home, ({ writer }) => { writer.prepare("UPDATE page_letters SET state = 'leaving', input_json = NULL WHERE request_id = ?").run(input.request_id); });
          }).immediate());
        } catch (error) { forget(home, input.request_id); throw error; }
        bound.submit();
        try { await clientFor(caller).invoke(caller, input.action, input.input); }
        catch (error) {
          const refused = notSent(error);
          own.failure = refused || (error as { recovery?: unknown }).recovery === "check_result" ? error
            : new ActionError("actions.outcome_unknown", "The letter may have left", { cause: error, text_key: "common.error.outcome-unknown" });
          if (refused) noted("letter_not_forgotten", () => forget(home, input.request_id));
          throw own.failure;
        }
        // It has left, whether or not that can be written down now: then it reads as one nobody confirmed.
        noted("letter_not_marked", () => inLetters<void>(home, ({ writer }) => { writer.prepare("UPDATE page_letters SET state = 'sent' WHERE request_id = ?").run(input.request_id); }));
        return { sent: true as const };
      }),
    ],
  };
}
