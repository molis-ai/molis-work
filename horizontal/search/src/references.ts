import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { retainActionAuthority, type ActionCallContext, type ActionClient, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  SEARCH_PROVIDER_ID,
  searchActions,
  type SearchQueryRequest,
  type SearchQueryResponse,
  type SearchReferenceCandidate,
  type SearchReferencesRequest,
  type SearchReferencesResponse,
} from "@molis-ai/molis-work-contracts/services/search";

const DEFAULT_LIMIT = 8;

export interface ReferenceAccess {
  client: ActionClient;
  caller: ActionCallContext;
}

/**
 * One object as its owner has it now, read with the caller's own authority through the owner's subject reader; null when it
 * is gone, the caller may not read it, or no single reader offers its kind. Nothing else counts: an index entry, a title the
 * page or the model gave, or a reference the person picked earlier is not proof the object is still there for them.
 */
async function ownerRead(access: ReferenceAccess, subject: ActionSubject): Promise<{ label: string; revision: string } | null> {
  const nested = retainActionAuthority(access.caller, { ...searchActions.references, provider_id: SEARCH_PROVIDER_ID });
  try {
    const { context } = await resolveActionSubject(access.client, nested, subject, undefined, undefined, "header");
    return { label: context.title || subject.id, revision: context.revision };
  } catch {
    access.caller.signal?.throwIfAborted();
    return null;
  }
}

/**
 * Objects of the asked kinds a person may pick (specs/ai-interaction-experience H3): the caller's search finds them, only in
 * the caller's own project or the person's Home-scoped content, and each is read again from its owner before it is offered.
 * The context bar's landing targets read their candidates through the same pair (this and `confirmReferences`).
 */
export async function findReferenceCandidates(search: { query(access: ReferenceAccess, input: SearchQueryRequest): Promise<SearchQueryResponse> },
  access: ReferenceAccess, input: SearchReferencesRequest): Promise<SearchReferencesResponse> {
  const kinds = [...new Set(input.kinds)];
  const seen = new Set<string>();
  const candidates: SearchReferenceCandidate[] = [];
  let cursor: string | null = null;
  let status: SearchReferencesResponse["status"];
  do {
    const found: SearchQueryResponse = await search.query(access, { query: input.query, kinds, scope: "project", limit: input.limit ?? DEFAULT_LIMIT, cursor });
    status = found.status;
    cursor = found.next_cursor;
    const hits = found.hits.filter(hit => {
      const key = `${hit.subject.kind}\u0000${hit.subject.id}`;
      // A reference may name a local object or Home-level content that every partition can cite.
      if (seen.has(key) || !kinds.includes(hit.subject.kind) || (hit.project_id !== null && hit.project_id !== access.caller.project_id)) return false;
      seen.add(key);
      return true;
    });
    const read = await Promise.all(hits.map(hit => ownerRead(access, hit.subject)));
    hits.forEach((hit, index) => {
      const now = read[index];
      if (now) candidates.push({ kind: hit.subject.kind, id: hit.subject.id, label: now.label, revision: now.revision, plugin_title: hit.plugin_title, snippet: hit.snippet });
    });
  } while (cursor && (input.limit === undefined || candidates.length < input.limit));
  return { status, candidates: input.limit === undefined ? candidates : candidates.slice(0, input.limit) };
}

/**
 * Each picked object as its owner has it now for the caller (its label and revision), in the order given; null when it is
 * not of an allowed kind, is gone, or the caller may not read it. A landing the Assistant is told about is named from this.
 */
export async function readReferences(access: ReferenceAccess, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<({ label: string; revision: string } | null)[]> {
  return Promise.all(picked.map(subject => !kinds || kinds.includes(subject.kind) ? ownerRead(access, subject) : null));
}

/**
 * Whether each picked object is still one the caller may use, in the order given: of an allowed kind, and read from its owner
 * just now. The Host asks this right before a reference answer goes on to the run; a `false` keeps the answer back.
 */
export async function confirmReferences(access: ReferenceAccess, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<boolean[]> {
  return (await readReferences(access, picked, kinds)).map(read => read !== null);
}
