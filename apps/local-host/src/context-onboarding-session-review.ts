import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { EXTERNAL_SESSION_KEY_PATTERN, type ExternalSessionHistoryAuthorizeInput } from "@molis-ai/molis-work-contracts/services/sessions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  hostTextGeneration,
  openConfiguredModels,
  selectConfiguredTextModel,
  type HostTextCommitResult,
  type HostTextRequestOptions,
} from "@molis-ai/molis-work-service-models";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { SESSIONS_ORGANIZE } from "./agent-definitions/system-prompts.js";
import { contextOnboardingErrors, readStagedText, type ContextJourney, type ContextReference, type SessionSummaryItem } from "./context-onboarding-store.js";
import type { SessionPosition } from "./context-onboarding-sources.js";

export interface TextModelPort {
  runtimeLabel?: string;
  completeText?: (prompt: PromptCall, options?: Pick<HostTextRequestOptions, "signal" | "beforeDispatch" | "structured" | "text_materials">) => Promise<HostTextCommitResult>;
}

/** The person's own text model for the review of chosen external sessions; no `completeText` when none is set up. */
export async function sessionReviewModel(homeDirectory: string, injected?: (home: string) => Promise<TextModelPort>): Promise<TextModelPort> {
  if (injected) return injected(homeDirectory);
  const catalog = openConfiguredModels(homeDirectory);
  try {
    const selected = catalog && selectConfiguredTextModel(homeDirectory, catalog.store);
    if (!selected) return {};
    // Named, so that it stays with the model the person was shown before they agreed to send: the backup would be another recipient.
    const complete = hostTextGeneration({ homeDirectory, selection: { provider_id: selected.provider.provider_id, model_id: selected.model.model_id } });
    return {
      runtimeLabel: `${selected.provider.display_name} · ${selected.model.display_name ?? selected.model.model_id}`,
      ...(complete ? {
        completeText: (prompt, request) => {
          const sent = preparePrompt(homeDirectory, { material_notice_offsets: [0], owner_id: SESSIONS_ORGANIZE.owner_id, prompt_id: prompt.prompt_id, data: prompt.data, caller: SESSIONS_ORGANIZE.owner_id });
          return complete(sent.user, promptRequest(sent, request));
        },
      } : {}),
    };
  } finally { catalog?.storage.close(); }
}

const invalid = (message: string) => contextOnboardingErrors.invalid(message, { key: "common.error.invalid" });
const sessionKey = new RegExp(EXTERNAL_SESSION_KEY_PATTERN, "u");
const revision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
export const hasSessionSelection = (input: Record<string, unknown>) => Object.hasOwn(input, "session_keys") || Object.hasOwn(input, "session_selection");

/** An explicit selection cannot turn into a project-wide read, accept additional materials, or inherit a previous round's sources. */
export function selectSessionKeys(journey: ContextJourney, input: Record<string, unknown>): NonNullable<ExternalSessionHistoryAuthorizeInput["expected"]> {
  const keys = input.session_keys, sources = input.sources, selected = input.session_selection;
  if (!journey.existing || (!journey.session_keys && journey.sources.length) || !Array.isArray(keys) || !keys.length ||
    keys.some(key => typeof key !== "string" || !sessionKey.test(key)) || new Set(keys).size !== keys.length ||
    !Array.isArray(sources) || sources.length !== 1 || sources[0]?.kind !== "sessions" || sources[0].selected !== true ||
    hasSessionSelection(sources[0])) {
    throw invalid("Select one or more distinct sessions from an existing project");
  }
  if (!selected || typeof selected !== "object" || !("scope_revision" in selected) || !revision(selected.scope_revision) ||
    !("permit_revision" in selected) || !revision(selected.permit_revision) || !("attribution_revisions" in selected) ||
    !Array.isArray(selected.attribution_revisions) || selected.attribution_revisions.length !== keys.length || !selected.attribution_revisions.every(revision)) {
    throw invalid("A session selection needs the scope, permission and filing versions shown to the person");
  }
  journey.session_keys = [...keys];
  journey.sources = [{ kind: "sessions", selected: true }];
  return { scope_revision: selected.scope_revision, permit_revision: selected.permit_revision, attribution_revisions: [...selected.attribution_revisions] };
}

type ProposedItem = Pick<SessionSummaryItem, "kind" | "text" | "label" | "quote">;
export const SESSION_PROPOSAL_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    items: { type: "array", items: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["decision", "next"] },
        text: { type: "string", minLength: 1 },
        label: { type: "string", minLength: 1 },
        quote: { type: "string", minLength: 1 },
      },
      required: ["kind", "text", "label", "quote"], additionalProperties: false,
    } },
  },
  required: ["title", "items"], additionalProperties: false,
} as const;

/** Only text inside one actual message qualifies. The Host supplies the original speaker, time and stable position. */
async function locateItems(home: string, id: string, refs: ContextReference[], proposed: ProposedItem[]): Promise<SessionSummaryItem[] | null> {
  const located = new Map<ProposedItem, SessionSummaryItem>();
  for (const ref of refs) {
    const items = proposed.filter(item => item.label === ref.label);
    if (!items.length) continue;
    if (!ref.session_key || !ref.session_positions) return null;
    const positions = JSON.parse(await readStagedText(home, id, ref.session_positions)) as SessionPosition[];
    const transcript = await readStagedText(home, id, ref.text);
    for (const item of items) {
      const { text, quote, label, kind } = item;
      if (!text.trim() || !quote.trim()) return null;
      const matches = positions.filter(({ start, end }) => transcript.slice(start, end).includes(quote));
      if (matches.length !== 1) return null;
      const { position, at, role } = matches[0]!;
      located.set(item, { kind, text, label, quote, keep: true, position, at, role });
    }
  }
  return located.size === proposed.length ? proposed.map(item => located.get(item)!) : null;
}

function reviewBody(items: SessionSummaryItem[]): string {
  return (["decision", "next"] as const).flatMap(kind => {
    const rows = items.filter(item => item.keep && item.kind === kind);
    if (!rows.length) return [];
    const title = kind === "decision" ? uiText.text("workbench.sessions.organize-decisions") : uiText.text("workbench.sessions.organize-next");
    return ["## " + title, ...rows.map(row => `- ${row.text} [${row.label}]${row.at ? " · " + row.at : ""}\n\n> ${row.quote.replaceAll("\n", "\n> ")}`)];
  }).join("\n\n");
}

export async function sessionReview(home: string, id: string, references: ContextReference[], answer: HostTextCommitResult,
  truncated: boolean): Promise<NonNullable<ContextJourney["summary"]>> {
  const proposal = answer.structured as { title: string; items: ProposedItem[] } | undefined;
  const items = !truncated && !answer.kept && Array.isArray(proposal?.items) ? await locateItems(home, id, references, proposal.items) : null;
  if (!items) {
    // Preserve the complete paid answer for inspection, with no adoptable items. A valid empty selection is a separate result.
    return { title: proposal?.title ?? "", items: [], references, body: answer.value, truncated, kept: truncated ? "truncated" : "structure_invalid" };
  }
  return { title: proposal!.title, items, references, body: reviewBody(items), truncated };
}

/** The wire body is only a preview. Rebuild what goes to the document taker from the reviewed rows and their original evidence. */
export function editSessionReview(journey: ContextJourney, input: Record<string, unknown>, adopting: boolean): void {
  const summary = journey.summary, edits = input.items;
  if (!summary?.items?.length || summary.kept || typeof input.title !== "string" || typeof input.body !== "string" ||
    !Array.isArray(edits) || edits.length !== summary.items.length || input.blank || input.materials_only || input.take || input.keep) {
    throw invalid("A review must edit only the proposed items");
  }
  const items = summary.items.map((item, index) => {
    const edit = edits[index];
    if (typeof edit?.text !== "string" || typeof edit.keep !== "boolean" || (adopting && edit.keep && !edit.text.trim())) {
      throw invalid("Invalid review item");
    }
    return { ...item, text: edit.text, keep: edit.keep };
  });
  const wanted = new Set(items.filter(item => item.keep).map(item => item.label));
  if (adopting && (!input.title.trim() || !wanted.size)) throw invalid("Choose at least one item and a title");
  summary.title = adopting ? input.title.trim() : input.title;
  for (const ref of summary.references) ref.used_in_summary = wanted.has(ref.label);
  summary.items = items;
  if (adopting) {
    // Dropped sessions and picker order must not change the document's identity. Renumber only Host metadata.
    const kept = summary.references.filter(ref => wanted.has(ref.label))
      .sort((a, b) => a.session_key! < b.session_key! ? -1 : a.session_key! > b.session_key! ? 1 : 0);
    const labels = new Map(kept.map((ref, index) => [ref.label, "S" + (index + 1)]));
    summary.references = kept.map(ref => ({ ...ref, label: labels.get(ref.label)! }));
    summary.items = items.filter(item => item.keep).map(item => ({ ...item, label: labels.get(item.label)! }));
  }
  summary.body = reviewBody(summary.items);
  if (input.documents_taker !== undefined) {
    if (typeof input.documents_taker !== "string") throw invalid("Invalid document plugin choice");
    journey.documents_taker = input.documents_taker;
  }
}
