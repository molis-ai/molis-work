import { objectSchema as object, nullableSchema as nullable, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";


const id = { type: "string", minLength: 1 } as const;
/** The caller's own name for one reviewed operation, which makes asking twice the same review. */
const operationId = { type: "string", pattern: "^[a-zA-Z0-9-]{8,80}$" } as const;
const path = { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 255 } } as const;
const text = { type: "string" } as const, boolean = { type: "boolean" } as const;
const limited = <const N extends number>(max: N) => ({ type: "string", maxLength: max } as const);

/** The project folder the page shows (page state); none names the project's output. */
export const named = object({ workspace_id: id }, []);
const paging = { workspace_id: id, cursor: nullable(text), page_size: { type: "integer", minimum: 1 } } as const;
export const stateInput = object(paging, []);
export const resultsInput = object({ ...paging, review_id: id }, []);
export type GitResultsInput = InferActionInput<typeof resultsInput>;
export const operationsInput = object({ ...paging, operation_id: id }, []);
export type GitOperationsInput = InferActionInput<typeof operationsInput>;
export const selectDiffInput = object({ workspace_id: id, path, side: { enum: ["index", "worktree"] } });
/**
 * Files to stage or unstage under one review, or every change on that side when none is named. A file the caller inspected carries that
 * revision and is refused once it moved; the card shows every file either way.
 */
export const indexInput = object({ workspace_id: id, action: { enum: ["stage", "unstage"] }, operation_id: id,
  files: { type: "array", minItems: 1, items: object({ path, revision: id }, ["path"]) } }, ["workspace_id", "action", "operation_id"]);
export type GitIndexInput = InferActionInput<typeof indexInput>;
export const conflictInput = object({ path: { ...limited(1000), minLength: 1 }, workspace_id: id }, ["path"]);
export const saveResultInput = object({ workspace_id: id, review_id: id });

/** One Git operation a person asks for; each goes through a person's review and runs only as reviewed. */
const operation = { oneOf: [
  object({ action: { const: "commit" }, message: text }),
  object({ action: { const: "branch-create" }, name: limited(200), checkout: boolean }),
  object({ action: { const: "branch-switch" }, name: limited(200) }),
  object({ action: { const: "push" }, remote: limited(200), set_upstream: boolean }),
  object({ action: { const: "pr-create" }, base: limited(200), title: text, body: text, draft: boolean }),
  // Merge a local branch into the current one; conflicts stop it for resolving, file by file.
  object({ action: { const: "merge" }, branch: limited(200) }),
  // Fetch and merge the current branch's upstream (never rebase); conflicts stop it the same way.
  object({ action: { const: "pull" } }),
  // Write one conflicted file as resolved (no markers left) and stage it.
  object({ action: { const: "resolve" }, path: limited(1000), content: text }),
  object({ action: { const: "merge-abort" } }),
] } as const;
export type GitOperation = InferActionInput<typeof operation>;
export const operationInput = object({ workspace_id: id, revision: id, operation_id: operationId, operation });
export type GitOperationInput = InferActionInput<typeof operationInput>;

const strict = { type: "object" } as const;
/**
 * A repository read, scoped by a folder of the project the call names, never by a path. `summary` is branch, upstream, remotes and what is
 * staged; `pr-support` whether a pull request can be opened from here (GitHub CLI installed and signed in); `conflict` the current text of a
 * file a merge or pull left conflicted, with its markers.
 */
export const gitQueryInput = { type: "object", oneOf: [
  { ...strict, properties: { workspace_id: id, kind: { enum: ["status", "summary", "pr-support"] } }, required: ["workspace_id", "kind"] },
  { ...strict, properties: { workspace_id: id, kind: { const: "diff" }, path, side: { enum: ["index", "worktree"] } }, required: ["workspace_id", "kind", "path", "side"] },
  { ...strict, properties: { workspace_id: id, kind: { const: "conflict" }, path: { type: "string", minLength: 1, maxLength: 1000 } }, required: ["workspace_id", "kind", "path"] },
] } as const;
export const reconcileInput = { ...strict, properties: { review_id: id, operation_id: id, workspace_id: id }, required: ["review_id", "operation_id", "workspace_id"] } as const;
export const writersListInput = { ...strict, properties: { workspace_id: id }, required: ["workspace_id"] } as const;
export const writersRemoveInput = { ...strict, properties: { workspace_id: id, worktree_id: id, operation_id: operationId }, required: ["workspace_id", "worktree_id", "operation_id"] } as const;
export const writersPrepareInput = { ...strict, properties: { workspace_id: id, operation_id: operationId }, required: ["workspace_id", "operation_id"] } as const;
/** Whose result, in which run of which session (`WriterIntegrationSource`); the child only for a parallel-writers round. */
const sourceProperties = { session_id: id, run_id: id, subagent_id: id } as const;
export const integrationReadInput = { ...strict, properties: sourceProperties, required: ["session_id", "run_id"] } as const;
/** The files a person chose, each at the revision they saw; `resolution` is their finished three-way merge. */
const integrationChoiceInput = { ...strict, properties: { path, revision: id, resolution: { type: "string" } }, required: ["path", "revision"] } as const;
export const integrationPrepareInput = { ...strict, properties: { ...sourceProperties, operation_id: operationId, files: { type: "array", minItems: 1, items: integrationChoiceInput } },
  required: ["session_id", "run_id", "operation_id", "files"] } as const;
export const integrationResultsInput = { ...strict, properties: { workspace_id: id }, required: [] } as const;

type Query = InferActionInput<typeof gitQueryInput>;
export type WorkspaceGitQuery = { [K in Query["kind"]]: Query & { kind: K } }[Query["kind"]];
export type WriterPrepareInput = InferActionInput<typeof writersPrepareInput>;
export type WriterRemoveInput = InferActionInput<typeof writersRemoveInput>;
/**
 * Where the result to bring back is: a child of a parallel-writers round (`subagent_id`), or, without one, a round that ran in one of the
 * writers' worktrees of the output. The platform resolves the run's frozen place and checks it belongs to the calling installation; the
 * caller never names a directory, and Coding never names a worktree.
 */
export type WriterIntegrationSource = InferActionInput<typeof integrationReadInput>;
export type IntegrationPrepareInput = InferActionInput<typeof integrationPrepareInput>;
