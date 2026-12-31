export const FORM_PLUGIN_ID = "320281a5-951e-4d88-8059-982a0578e75e";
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

/** An answer and a fill page keep question identities, without the store's merge stamps. */
export function questionContent({ added_at_version: _added, changed_at_version: _changed, ...question }: FormQuestion): FormQuestion {
  return question;
}

export interface FixedForm {
  readonly title: string;
  readonly description: string;
  readonly questions: readonly (Pick<FormQuestion, "title" | "type" | "required"> & { readonly options?: readonly Pick<FormOption, "label">[] })[];
}

/** Publish the questionnaire alone, with question and option order carried by the arrays. */
export function formContent({ title, description, questions }: FixedForm): FixedForm {
  return { title, description, questions: questions.map(({ title, type, required, options }) => ({
    title, type, required, ...(options ? { options: options.map(({ label }) => ({ label })) } : {}),
  })) };
}

/** A question as a save sends it; one read back from storage or a carried form also has the store's stamps and copy marker. */
export type FormQuestionInput = Partial<Pick<FormQuestion, "id" | "type" | "title" | "required" | "added_at_version" | "changed_at_version" | "copy_of">> & {
  readonly options?: readonly Partial<FormOption>[];
};

export interface FormRecord {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  /** The original workflow handoff, available to the author separately from respondent-facing content. */
  readonly source_text?: string;
  readonly status: FormStatus;
  readonly share_id: string | null;
  readonly questions: readonly FormQuestion[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
}

/** What a change of a form replaced, as `form.revert` puts it back. Responses are never part of it. */
export type FormBefore = Pick<FormRecord, "title" | "description" | "questions" | "status" | "share_id">;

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
