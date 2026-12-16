import {
  ActionError, actionErrorFromAvailability, findSubjectReader, subjectContext, type ActionCallContext, type ActionClient, type ActionReference,
  type ActionSubject, type ActionSubjectContext, type ActionView, type SubjectReaderOwnerFilter,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCaller, pageCursor } from "./page-cursor.js";

/** Preserve the entire text by default. Only the issuer sees the UTF-16 position; the requested size counts Unicode code points. */
export function subjectContextPage(input: Parameters<typeof subjectContext>[0], request: PageRequest, caller: ActionCallContext | string): ActionSubjectContext {
  const result = subjectContext(input);
  if (request.page_size === undefined && request.cursor == null) return result;
  const cursor = pageCursor(["integer", "integer"], typeof caller === "string" ? caller : pageCaller(caller), ["subject", input.subject.kind, input.subject.id, input.revision]);
  const position = cursor.decode(request.cursor);
  const start = position?.[0] ?? 0;
  const size = pageSize(request.page_size, position?.[1] ?? Number.MAX_SAFE_INTEGER);
  let end = start;
  for (let n = 0; end < input.content.length && n < size; n++) end += input.content.codePointAt(end)! > 0xffff ? 2 : 1;
  const more = end < input.content.length;
  return { ...result, content: input.content.slice(start, end), truncated: more || result.truncated, next_cursor: more ? cursor.encode(end, size) : null };
}

/**
 * Protocol discovery confers no authority; invocation keeps the original caller and exact provider. A caller that already discovered
 * its directory in this request passes it, so the reader is found without discovering again.
 * Header reads request the smallest text page for the title and revision and never follow its cursor.
 */
export async function resolveActionSubject(client: ActionClient, caller: ActionCallContext, subject: ActionSubject, directory?: readonly ActionView[], owner?: SubjectReaderOwnerFilter, mode: "full" | "header" = "full"): Promise<{ context: ActionSubjectContext; reader: ActionReference }> {
  const lookup = findSubjectReader(directory ?? await client.discover(caller), subject.kind, owner);
  if (lookup.found === "ambiguous") {
    throw new ActionError("actions.subject_ambiguous", "Multiple subject readers are available", {
      text_key: "workbench.subject.error.reader-ambiguous",
      details: {
        candidates: lookup.views.map(view => ({
          ...(view.provider.plugin_id ? { plugin_uuid: view.provider.plugin_id } : {}),
          provider_id: view.provider.provider_id,
          name: view.provider.title,
          ...(view.provider.summary ? { summary: view.provider.summary } : {}),
        })),
      },
    });
  }
  if (lookup.found !== "one") {
    const state = lookup.found === "unavailable" ? lookup.view.availability : undefined;
    if (state && !state.available) throw actionErrorFromAvailability(state);
    throw new ActionError("actions.subject_unavailable", "No reader for this subject", { text_key: "workbench.subject.error.unavailable" });
  }
  const selected = lookup.view;
  const reader = { capability_id: selected.capability_id, provider_id: selected.provider.provider_id };
  return { context: await readSubjectContext(client, caller, subject, reader, mode), reader };
}

/** Read the selected owner's current text, invoking its ordinary action with the original authority on every page. */
export async function readSubjectContext(client: Pick<ActionClient, "invoke">, caller: ActionCallContext, subject: ActionSubject, reader: ActionReference, mode: "full" | "header" = "full"): Promise<ActionSubjectContext> {
  const read = async (cursor?: string) => {
    caller.signal?.throwIfAborted();
    const page = await client.invoke(caller, reader, { subject_id: subject.id, ...(mode === "header" ? { page_size: 1 } : {}), ...(cursor !== undefined ? { cursor } : {}) }) as ActionSubjectContext;
    if (page.subject.kind !== subject.kind || page.subject.id !== subject.id) throw new ActionError("actions.subject_mismatch", "Subject does not match the selection", { text_key: "workbench.subject.error.mismatch" });
    return page;
  };
  const first = await read();
  if (mode === "header" || first.next_cursor == null) return first;
  const parts = [first.content], seen = new Set<string>();
  let page = first;
  while (page.next_cursor != null) {
    const token = page.next_cursor;
    if (typeof token !== "string" || !token || seen.has(token)) throw new ActionError("actions.output_invalid", "Invalid next_cursor", { text_key: "common.error.internal" });
    seen.add(token);
    page = await read(token);
    if (page.revision !== first.revision) throw new ActionError("actions.subject_changed", "Subject content changed during read", { text_key: "workbench.subject.error.changed" });
    parts.push(page.content);
  }
  // The last page tells what the owner left out; the first page's count does not carry over.
  const { omitted: _first, ...head } = first;
  return { ...head, content: parts.join(""), truncated: page.truncated, next_cursor: null, ...(page.omitted !== undefined ? { omitted: page.omitted } : {}) };
}
