import { defineErrorCodes } from "../platform/actions.js";
import type { PromptClass, PromptDefinition, PromptKind, PromptReplyLanguage } from "../platform/model-prompts.js";
import type { AgentPromptLayer } from "../platform/plugin-agent.js";
import type { AgentDefinitionSource } from "./agent-definitions.js";
import type { ReplicaDatabase } from "../platform/plugin-data-specs.js";

/** One owner's prompts, registered together: a platform module's, or one Plugin installation's. */
export interface PromptOwnerRegistration {
  /** `system:<module>` or the Plugin's `plugin_uuid`. */
  owner_id: string;
  source: AgentDefinitionSource;
  prompts: readonly PromptDefinition[];
}

/** Why the person's edit of a prompt is not sent to their other devices: it holds what reads as a path or a secret, or is past the size one copy may have. */
export type PromptSyncBlock = "path" | "secret" | "too_large";

/** An editable prompt as settings show it. `title`, `purpose` and `used_by` are in the reader's language; `body` is as it is sent. */
export interface PromptView {
  /** `<owner_id>/<prompt_id>`. */
  key: string;
  owner_id: string;
  source: AgentDefinitionSource;
  prompt_id: string;
  kind: PromptKind;
  class: PromptClass;
  reply_language: PromptReplyLanguage;
  layer?: AgentPromptLayer;
  title: string;
  purpose: string;
  used_by: string[];
  default_hash: string;
  default_body: string;
  /** What runs now: the person's version when there is one, otherwise the default. */
  effective: "default" | "user";
  body: string;
  user?: { revision: number; base_hash: string; updated_at: string };
  /** The shipped default changed after the person's edit; their version still runs until they choose. */
  default_updated: boolean;
  /** Set when the saved edit stays on this device only; it is kept and runs here as written. */
  sync_blocked?: PromptSyncBlock;
  last_used?: { at: string; hash: string; user_revision: number | null; caller: string };
}

/** What a model call used: the registered prompt, and whether it was the person's version. */
export interface PromptUseRecord {
  /** Shared by every clause actually sent in this logical call, including transport retries. */
  call_id: string;
  key: string;
  hash: string;
  user_revision: number | null;
  caller: string;
  at: string;
}

/** The person's own edits of prompts, never a package and never installed. Also the `prompt_overrides` part of a kit pack file. */
export interface PromptOverridesFile {
  format: "molis.prompt-overrides";
  format_version: 1;
  exported_at: string;
  /** Every edited prompt, however many, each `body` whole. `title` is a reminder only; `base_hash` is the default it was written against. */
  overrides: Array<{ owner_id: string; prompt_id: string; title: string; base_hash: string; body: string }>;
}

/**
 * The texts a person wrote for the model themselves (class `user-owned`: a Character's instructions). There is no shipped default behind one, so there is
 * nothing to compare or restore: the module that owns the record says which text is whose.
 */
export interface OwnPromptTextStore {
  /** The text as it was written; empty when nothing was ever written under this id. */
  read(promptId: string): string;
  write(promptId: string, body: string): void;
  remove(promptId: string): void;
}

/**
 * One owner's own texts, read and written on the module's connection, so each is part of the transaction of the record it belongs to. The Host
 * hands a module this; `horizontal/prompts` keeps the texts.
 */
export type OpenOwnPromptTexts = (db: ReplicaDatabase, ownerId: string) => OwnPromptTextStore;

/** A prompt body's hash as it is recorded: lower-case hex SHA-256. */
export const PROMPT_HASH_PATTERN = "^[0-9a-f]{64}$";

export const promptErrors = /* @__PURE__ */ defineErrorCodes("prompts", {
  /** No prompt is registered under this owner and id, so there is nothing to send, show or save. */
  not_found: "not_found",
  /** A declaration or a body that cannot be used. */
  invalid: "invalid",
  /** An instruction prompt's `role_id` is not a role its owner declares: the owner's registration is refused (`details`: owner, prompt, role). */
  instruction_role_unknown: "invalid",
  /** An `internal` prompt cannot be saved, reset, imported, or overwritten through sync. */
  internal: "forbidden",
  /** The Home's permission service does not let this caller change the prompt (`asset:edit:prompt:<key>`). */
  edit_not_allowed: "forbidden",
  /** A prompt overrides preview is unknown, already used, or another person's or another project's. */
  overrides_preview_unknown: "not_found",
  /** A confirmation names a preview row that cannot be applied: the prompt is gone, or the row changes nothing. */
  overrides_row_not_applicable: "conflict",
});
