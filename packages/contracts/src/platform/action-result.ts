/**
 * Shared platform presentation keys an action result view may name for its summary (Decision 97):
 * resolved in the viewer's language when the result is shown, instead of freezing registration locale.
 */
export const ACTION_RESULT_SUMMARY_KEYS = ["common.presentation.done"] as const;
export type ActionResultSummaryKey = (typeof ACTION_RESULT_SUMMARY_KEYS)[number];
export interface ActionResultSummaryRef {
  readonly owner: "workbench";
  readonly key: ActionResultSummaryKey;
}
const RESULT_SUMMARY_KEYS: ReadonlySet<string> = new Set(ACTION_RESULT_SUMMARY_KEYS);

/** Provider-owned presentation of a successful return, separate from the business output contract. */
export interface ActionResultView {
  readonly summary: string;
  /** Optional shared platform presentation key resolved in the viewer's current locale at display time. */
  readonly summary_text?: ActionResultSummaryRef;
  /** JSON Pointers into the original output. Only scalar values become visible text. */
  readonly title_pointer?: string;
  readonly text_pointer?: string;
  /**
   * The JSON Pointer to the model's `truncated` flag in the output (`PluginModelResult.truncated`): where the result is shown, the
   * platform adds its one sentence that the answer stopped at the model's output limit, so a cut-short structured answer is not read as
   * a format error (104-1b).
   */
  readonly truncated_pointer?: string;
  /** A same-origin product destination. Placeholders are {project_id} or {/output/pointer}. */
  readonly link?: {
    readonly label: string;
    readonly href_template: string;
    /** Used when the trusted call has no project. Only output pointers are available here. */
    readonly home_href_template?: string;
  };
  /**
   * A connection the person still has to finish (specs/assistant-service-connections/spec.md §13.5 C5): the JSON Pointer to the
   * authorization's id in the output. Where the result is shown, the platform draws its connection card for that authorization,
   * chosen by this declaration and never by the action's id; `link` stays the way there for a place that draws no card. The card
   * reads and cancels the authorization only as whoever prepared it (the same person, project and runtime session, the Host's
   * `requireConnectorInitiator`): an id from anyone else's request draws no card and cancels nothing, and an expired one falls back to `link`.
   */
  readonly pending_connection?: { readonly authorization_pointer: string };
}

/** The provider-selected snapshot saved with the original execution, never regenerated from a newer provider. */
export interface ActionResultPresentation {
  readonly summary: string;
  readonly summary_text?: ActionResultSummaryRef;
  readonly title?: string;
  readonly text?: string;
  /** Only `true` at `truncated_pointer` sets it. */
  readonly truncated?: true;
  readonly link?: { readonly label: string; readonly href: string };
  /** The authorization the card reads its state from and cancels; only a string of letters, digits and `-`, at most 100 characters. */
  readonly pending_connection?: { readonly authorization_id: string };
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const nonemptyText = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const pointer = (value: unknown): value is string => typeof value === "string" && (value === "" || value.startsWith("/")) && !/~(?![01])/u.test(value);
const internal = (value: string): boolean => /^\/(?!\/)/u.test(value) && !/[\\\u0000-\u0020\u007f]/u.test(value);
const TOKEN = /\{([^{}]+)\}/gu;

/** Accepts only an exact platform-owned shared summary key from `ACTION_RESULT_SUMMARY_KEYS`. */
export function validActionResultSummaryRef(value: unknown): value is ActionResultSummaryRef {
  if (!object(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 2 && value.owner === "workbench" && typeof value.key === "string" && RESULT_SUMMARY_KEYS.has(value.key);
}

function validTemplate(value: unknown, allowProject: boolean): boolean {
  if (!nonemptyText(value) || !internal(value)) return false;
  return [...value.matchAll(TOKEN)].every(([, token]) => (allowProject && token === "project_id") || pointer(token))
    && !/[{}]/u.test(value.replace(TOKEN, "value"));
}

export function validActionResultView(value: unknown): value is ActionResultView {
  if (!object(value) || !nonemptyText(value.summary)
    || (value.summary_text !== undefined && !validActionResultSummaryRef(value.summary_text))
    || (value.title_pointer !== undefined && !pointer(value.title_pointer))
    || (value.text_pointer !== undefined && !pointer(value.text_pointer))
    || (value.truncated_pointer !== undefined && !pointer(value.truncated_pointer))
    || (value.pending_connection !== undefined && !(object(value.pending_connection) && pointer(value.pending_connection.authorization_pointer)
      && value.pending_connection.authorization_pointer !== ""))) return false;
  if (value.link === undefined) return true;
  return object(value.link) && nonemptyText(value.link.label) && validTemplate(value.link.href_template, true)
    && (value.link.home_href_template === undefined || validTemplate(value.link.home_href_template, false));
}

function valueAt(result: unknown, path: string): unknown {
  let value = result;
  for (const part of path === "" ? [] : path.slice(1).split("/")) {
    const key = part.replace(/~1/gu, "/").replace(/~0/gu, "~");
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function scalarAt(result: unknown, path: string): string | undefined {
  const value = valueAt(result, path);
  return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ? String(value) : undefined;
}

function presentLink(link: NonNullable<ActionResultView["link"]>, result: unknown, projectId?: string): ActionResultPresentation["link"] {
  const template = projectId === undefined ? link.home_href_template ?? link.href_template : link.href_template;
  let complete = true;
  const href = template.replace(TOKEN, (_match, token: string) => {
    const value = token === "project_id" ? projectId : scalarAt(result, token);
    if (!value || value === "." || value === "..") { complete = false; return ""; }
    // A malformed surrogate in provider text must not invalidate its successful operation.
    try { return encodeURIComponent(value); } catch { complete = false; return ""; }
  });
  if (complete && internal(href)) return { label: link.label, href };
}

/** Rendering cannot fail an already completed business call or expose unselected output fields. */
export function presentActionResult(view: ActionResultView | undefined, result: unknown, projectId?: string): ActionResultPresentation | undefined {
  if (!view) return undefined;
  const title = view.title_pointer === undefined ? undefined : scalarAt(result, view.title_pointer);
  const text = view.text_pointer === undefined ? undefined : scalarAt(result, view.text_pointer);
  const link = view.link && presentLink(view.link, result, projectId);
  return { summary: view.summary, ...(validActionResultSummaryRef(view.summary_text) ? { summary_text: view.summary_text } : {}),
    ...(title ? { title } : {}),
    ...(text ? { text } : {}), ...(view.truncated_pointer !== undefined && valueAt(result, view.truncated_pointer) === true ? { truncated: true as const } : {}),
    ...(link ? { link } : {}),
    ...pendingConnection(view, result) };
}

function pendingConnection(view: ActionResultView, result: unknown): Pick<ActionResultPresentation, "pending_connection"> {
  // Only a string: a boolean or a number at the pointer is not an authorization id, even though `scalarAt` would print it.
  const id = view.pending_connection && valueAt(result, view.pending_connection.authorization_pointer);
  return typeof id === "string" && /^[A-Za-z0-9-]{1,100}$/u.test(id) ? { pending_connection: { authorization_id: id } } : {};
}
