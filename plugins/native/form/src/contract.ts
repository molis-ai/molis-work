export const FORM_PLUGIN_ID = "320281a5-951e-4d88-8059-982a0578e75e";
export const FORM_PROJECT_PLUGIN_ID = "form";
export const FORM_ARTIFACT_TYPE_ID = "io.molis.work.form.questionnaire";
export const FORM_ARTIFACT_SCHEMA_VERSION = 1;

export type FormQuestionType = "text" | "singleChoice" | "multiChoice" | "dropdown" | "rating" | "date";
/** `published` is collecting responses on this computer (the name stays for stored data); `closed` stopped collecting. */
export type FormStatus = "draft" | "published" | "closed";
/**
 * Where a response came from: the author trying the form, the fill page on this computer, a returned answer file, or,
 * for a call that is not a person at the Host's own page, the kind of caller that made it (the call's audience, never its input).
 */
export type FormSubmissionSource = "preview" | "fill" | "file" | "agent" | "mcp" | "workflow" | "plugin";

export interface FormOption {
  readonly id: string;
  readonly label: string;
}

export interface FormQuestion {
  readonly id: string;
  readonly type: FormQuestionType;
  readonly title: string;
  readonly required: boolean;
  readonly order: number;
  readonly options?: readonly FormOption[];
  /** The form version whose save first held this question, and the one that last changed it; the store's, a caller's values are replaced. */
  readonly added_at_version?: number;
  readonly changed_at_version?: number;
  /** On a copy a save kept because the person and another writer both changed one question: the id of the question it copies. */
  readonly copy_of?: string;
}

/** A question without the store's stamps: what a pinned version, an answer and a fill page hold, and a comparison looks at. */
export function questionContent({ added_at_version: _added, changed_at_version: _changed, ...question }: FormQuestion): FormQuestion {
  return question;
}

/** The form with its questions' stamps left out, for a comparison. */
export function formContent<T extends { readonly questions: readonly FormQuestion[] }>(form: T): T {
  return { ...form, questions: form.questions.map(questionContent) };
}

/**
 * A pinned version as a comparison reads it: the store's merge stamps are bookkeeping, not content, so they are left out of
 * the version too (a version holds whatever its writer put there); anything else in it is compared as it is.
 */
export function pinnedFormContent(payload: unknown): unknown {
  const questions = payload && typeof payload === "object" ? (payload as { questions?: unknown }).questions : undefined;
  return Array.isArray(questions) && questions.every(question => question && typeof question === "object") ? formContent(payload as { questions: FormQuestion[] }) : payload;
}

export type FormQuestionInput = Partial<Omit<FormQuestion, "options">> & { readonly options?: readonly Partial<FormOption>[] };

export interface FormRecord {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  readonly status: FormStatus;
  readonly share_id: string | null;
  readonly questions: readonly FormQuestion[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
  readonly artifact_id: string;
  readonly artifact_version: number;
  readonly publication_pending?: { readonly version: number; readonly source_version: number };
}

export interface FormSubmissionRecord {
  readonly id: string;
  readonly form_id: string;
  readonly request_id?: string | null;
  readonly answers: Readonly<Record<string, string>>;
  readonly submitted_at: string;
  readonly form_version: number;
  /** The questions as they were when this answer was given. */
  readonly questions: readonly FormQuestion[];
  readonly source: FormSubmissionSource;
}
