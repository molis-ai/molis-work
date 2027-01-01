import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentPluginReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { redactSecrets, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostErrors, hostLog } from "@molis-ai/molis-work-host-base";
import { askInQueue } from "@molis-ai/molis-work-service-agent-host";
import type { SessionAsksPort, SessionFileChange } from "@molis-ai/molis-work-service-sessions";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { localizedToolName } from "./sessions-tool-name.js";

/** No installation asks here: the Host runs the tool for the person. */
const INSTALL_ID = "system";
// R8: a file as it is now, read for the comparison on the card. A longer one is shown without it.
const COMPARED_MAX_BYTES = 1024 * 1024;

type Put = Parameters<SessionAsksPort["put"]>[0];
const word = (key: `workbench.${string}`, args?: Parameters<typeof textArgs>[0]): OwnedTextRef => ({ owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) });

/**
 * What a tool run from here on one of the person's sessions asks before it goes on (S-sessions-control-person ④): a card in the space's
 * approvals like every other, with a notice while it waits and a record once it is decided. A yes is for this once and gives nothing else.
 */
export function createHostSessionAsksPort(agents: () => AgentHostComposition | undefined): SessionAsksPort {
  return {
    async put(input, signal, asked) {
      const { ask, session, space } = input, service = agents();
      try {
        await service?.ready;
        if (!service) throw hostErrors.agent_runtime_unavailable("No approvals to ask in", { key: "common.error.unavailable" });
      } catch (error) { hostLog.warn("sessions", "question_not_asked", error, { session_key: session.session_key }); throw error; }
      return (await askInQueue(service.agentHost.reviews, {
        owner: { project_id: space, plugin_id: EXTERNAL_SESSION_SURFACE, install_id: INSTALL_ID }, signal, assertCurrent: () => signal.throwIfAborted(), tell: (_review, asking) => { if (asking) asked(); },
        by: { operation: { operation_id: ask.ask_id, kind: "external-session", session_id: session.session_key } },
      }, { about: "session", document: await card(input), target: ask.tool })).yes;
    },
  };
}

async function card({ ask, session }: Put): Promise<AgentPluginReviewDocument> {
  const { wants, reason, rest, tool: name } = ask, folder = ask.directory ?? session.directory_path;
  const tool = localizedToolName(session.entry_id, externalTool(session.entry_id)?.display_name ?? session.entry_id);
  const field = (label: `workbench.${string}`, value: string | null | undefined): PluginReviewField[] => value ? [{ label_text: word(label), value }] : [];
  const more = [...field("workbench.sessions.control.ask-reason", reason), ...field("workbench.assistant-review.field.directory", folder), ...field("workbench.sessions.control.ask-rest", rest)];
  const says = { action_text: word("workbench.sessions.control.ask-from", { title: redactSecrets(session.title ?? tool) }), boundary_text: word("workbench.sessions.control.ask-once") };
  switch (wants.kind) {
    case "command": return { kind: "operation", title_text: word("workbench.sessions.control.ask-command", { tool }), ...says, fields: [...field("workbench.assistant-review.field.command", wants.command), ...more] };
    case "other": return { kind: "operation", title_text: word("workbench.sessions.control.ask-other", { tool, name }), ...says, fields: [...field("workbench.assistant-review.field.arguments", wants.detail), ...more] };
    case "files": {
      const title_text = word("workbench.sessions.control.ask-file", { tool }), files = await Promise.all(wants.changes.map(change => compared(change, folder)));
      if (wants.everywhere) more.push({ label_text: word("workbench.assistant-review.field.effect"), value_text: word("workbench.sessions.control.ask-everywhere") });
      const known = files.filter((file): file is Compared => file.before !== undefined);
      // Without what is there now there is nothing to compare with: the whole text is shown, and the card says why.
      if (known.length < files.length) return { kind: "operation", title_text, ...says, fields: [...files.flatMap(({ path: at, after }) => [...field("workbench.sessions.control.ask-path", at),
        ...(after ? field("workbench.assistant-review.field.content", after) : [{ label_text: word("workbench.assistant-review.field.content"), value_text: word(after === "" ? "workbench.agent-review.empty-file" : "workbench.agent-review.delete-file") }])]),
        { label_text: word("workbench.assistant-review.field.warning"), value_text: word("workbench.sessions.control.ask-uncompared") }, ...more] };
      const parts = wants.changes.some(({ before, after }) => typeof before === "string" && after !== null);
      const mode = (text: string | null) => text === null ? null : "100644" as const;
      return { kind: "file-changes", title_text, ...says, fields: more,
        ...(parts ? { before_label_text: word("workbench.sessions.control.ask-part-now"), after_label_text: word("workbench.sessions.control.ask-part-then") } : {}),
        files: known.map(({ path: at, before, after }) => ({ path: at, before_text: before, after_text: after, before_mode: mode(before), after_mode: mode(after) })) };
    }
  }
}

type Compared = SessionFileChange & { readonly before: string | null };

/** The file named from the session's folder, and with what is there now when the tool did not say. */
async function compared(change: SessionFileChange, folder: string | null): Promise<SessionFileChange> {
  const within = (file: string) => {
    const at = folder === null ? "" : path.relative(folder, path.resolve(folder, file));
    return at !== "" && at !== ".." && !at.startsWith(".." + path.sep) && !path.isAbsolute(at) ? at : undefined;
  };
  const at = within(change.path), name = at ?? change.path, named = { ...change, path: change.moved_to === undefined ? name : `${name} → ${within(change.moved_to) ?? change.moved_to}` };
  if (change.before !== undefined || at === undefined) return named;
  const before = await textNow(folder!, at);
  return before === undefined ? named : { ...named, before };
}

/** An ordinary text file inside the folder as it is, null when there is none, undefined when that cannot be said, or when it is where keys are kept (its real place decides). */
async function textNow(folder: string, at: string): Promise<string | null | undefined> {
  try {
    const root = await realpath(folder), file = await realpath(path.join(root, at)).catch(error => { if (errorCode(error) === "ENOENT") return null; throw error; });
    if (isCredentialPath(file ?? path.join(root, at))) return undefined;
    if (file === null) return null;
    const found = await stat(file);
    if (!file.startsWith(root + path.sep) || !found.isFile() || found.size > COMPARED_MAX_BYTES) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));
  } catch { return undefined; }
}
