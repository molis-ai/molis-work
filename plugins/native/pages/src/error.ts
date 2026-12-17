import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Pages' own error codes, every one `pages.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Pages keeps no status table of its own. Every status is the one Pages' own route answered before.
 */
export const pagesErrors = defineErrorCodes("pages", {
  invalid: "invalid",
  not_found: "not_found",
  /** The document (or folder) changed since the caller read it. */
  conflict: "conflict",
  /** The request cannot proceed in this state: a generation still running, an import whose files or choice changed. */
  unavailable: "conflict",
  /** A Markdown text converts to a body over what one Pages document holds; nothing is cut and no body is returned. */
  body_too_large: "invalid",
  /** A Pages file reader cannot read this version of a 成果. */
  unsupported: "invalid",
});

export const generationErrors = {
  changed: () => pagesErrors.invalid("Generation inputs changed on replay", { key: "pages.error.generation-changed" }),
  busy: () => pagesErrors.unavailable("Document generation is still in progress", { key: "pages.error.generation-busy" }),
  superseded: () => pagesErrors.unavailable("Another attempt took over document generation", { key: "pages.error.generation-superseded" }),
};

/** Only reasons owned by Pages can be displayed again in the reader's current language. */
export const generationWords = {
  empty: "pages.generate.empty-result",
  missing: "pages.generate.missing-model",
  interrupted: "pages.generate.interrupted",
  too_large: "pages.error.body-too-large",
  failed: "pages.editor.could-not-write",
} as const;
export type GenerationFailure = keyof typeof generationWords;
