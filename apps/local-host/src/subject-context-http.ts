import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUiSubjectContextKind, SUBJECT_CONTEXT_PATH, type SubjectContextAnswer, type UiSubjectContextKind } from "@molis-ai/molis-work-contracts/platform/plugin";
import { subjectContextAction, subjectContextInput, subjectContextText } from "@molis-ai/molis-work-plugin-sdk";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { pinOwnerRead, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { writeLocalJson } from "./web-http.js";

/** The longest object id the route takes, in Unicode code points; a longer one is refused, never cut (a cut id names another object). */
const ID_LIMIT = 256;
/** A plugin that is not there to answer, or no longer offers the read, gives nothing; any other failure is the page's to show. */
const ABSENT = new Set(["actions.forbidden", "actions.plugin_disabled", "actions.missing", "actions.provider_changed"]);

export interface SubjectContextPorts {
  /** The running owners of the plugins the project shows, in the order the Host lists its plugins. */
  readonly owners: () => Promise<readonly RuntimeStageOwner[]>;
  /** The person's client for exactly that owner's one read, carrying only that action's permissions (`bindLocalWebAction`). */
  readonly bind: (action: ActionDefinition, owner: RuntimeStageOwner, signal: AbortSignal) => BoundActionClient;
}

function requested(url: URL): { kind: UiSubjectContextKind; id: string } {
  const kinds = url.searchParams.getAll("kind"), ids = url.searchParams.getAll("id");
  if ([...url.searchParams.keys()].some(name => name !== "kind" && name !== "id") || kinds.length !== 1 || ids.length !== 1) {
    throw new ActionError("actions.input_invalid", "Expected a single subject kind and ID", { text_key: "common.error.invalid" });
  }
  const kind = kinds[0]!, id = ids[0]!;
  if (!isUiSubjectContextKind(kind)) throw new ActionError("actions.input_invalid", "Invalid subject kind", { text_key: "common.error.invalid" });
  if (!id.trim() || [...id].length > ID_LIMIT) throw new ActionError("actions.input_invalid", "Invalid subject ID length", { text_key: "common.error.invalid" });
  return { kind, id };
}

/** One owner's text about the object, read as the person through the owner's own declared read; null when it keeps none. */
async function ownerText(owner: RuntimeStageOwner, kind: UiSubjectContextKind, id: string, ports: SubjectContextPorts, signal: AbortSignal): Promise<string | null> {
  const action = subjectContextAction(owner.entry.manifest, kind);
  if (!action) return null;
  try {
    const { client, pinned } = await pinOwnerRead(owner, action, (declared, bound) => ports.bind(declared, bound, signal));
    const answer = await client.invoke(pinned, subjectContextInput(kind, id));
    owner.assertCurrent();
    return subjectContextText(answer);
  } catch (error) {
    if (error instanceof ActionError && ABSENT.has(error.code)) return null;
    throw error;
  }
}

/**
 * The text each plugin the project shows keeps about one object (GAS-01), from the read its Manifest declares in `ui.subject_context`,
 * called as the person in the project with only that action's permissions and with exactly the object's id. No plugin is named here, and
 * nothing is delegated: the reads keep the person's own `user` audience, so an Agent, workflow, MCP client or plugin page never gets the
 * text this way (plugin pages are refused this path by `PluginPageAuthority.bind`).
 */
export async function handleSubjectContextHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: SubjectContextPorts): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== SUBJECT_CONTEXT_PATH) return false;
  const abort = new AbortController();
  const disconnected = () => { if (!response.writableEnded) abort.abort(new ActionError("actions.cancelled", "Subject context read cancelled", { text_key: "common.error.cancelled" })); };
  request.once("aborted", disconnected); response.once("close", disconnected);
  try {
    const { kind, id } = requested(url);
    const contexts: Array<SubjectContextAnswer["contexts"][number]> = [];
    for (const owner of await ports.owners()) {
      abort.signal.throwIfAborted();
      const text = await ownerText(owner, kind, id, ports, abort.signal);
      if (text) contexts.push({ plugin_id: owner.entry.manifest.plugin_uuid, source_context: text });
    }
    abort.signal.throwIfAborted();
    const answer: SubjectContextAnswer = { contexts };
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end(JSON.stringify(answer));
  } catch (error) {
    const refusal = localizeActionErrorResponse(error);
    writeLocalJson(response, refusal.status, refusal.body);
  } finally {
    request.off("aborted", disconnected); response.off("close", disconnected);
  }
  return true;
}
