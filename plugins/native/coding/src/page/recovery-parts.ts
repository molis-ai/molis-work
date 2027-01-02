import { isRoundDirectory, materialLabels } from "../words.js";
import { languageRow, missingLanguages } from "./code-intelligence-parts.js";
import type {
  AgentMaterialChecklistItem,
  AgentMaterialCite,
  AgentMaterialDeliveryMode,
  AgentMaterialUse,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { materialUse, mayHaveRead, mayHaveReadLater, type RecordedStep } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { citedPositions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import {
  renderCodingRoundMaterials,
  renderAlert,
  renderEnvChecklist,
  listArg,
  type MwCodingRoundMaterialItem,
  type MwEnvCheckRowOptions,
  t as uiText,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CodingEnvironmentFacts, CodingEnvironmentReadiness } from "../git-actions.js";

export type CodingEnvironmentReadinessInput = CodingEnvironmentReadiness;

export interface CodingRoundMaterialsRunInput {
  readonly frozen?: {
    readonly text_materials?: readonly {
      readonly material_id: string;
      readonly title?: string;
      readonly subject?: { readonly kind: string; readonly id: string };
      readonly material_ref?: { readonly subject?: { readonly kind: string; readonly id: string } };
      readonly source_version_uuid?: string;
      readonly read_revision?: string;
      readonly cite?: AgentMaterialCite;
      readonly delivery?: AgentMaterialDeliveryMode;
      readonly total_chars?: number;
      readonly delivered_chars?: number;
      readonly overflow_materials?: readonly AgentMaterialChecklistItem[];
    }[];
  };
  readonly activity?: readonly (RecordedStep & { readonly name: string })[];
  readonly phase?: string;
  readonly turns?: readonly { readonly kind: string; readonly text: string }[];
}

function gitReadinessRow(readiness: CodingEnvironmentFacts): MwEnvCheckRowOptions {
  const label = uiText.text("coding.env.row.git");
  const branch = readiness.branch || uiText.text("coding.env.git.detached");
  if (!readiness.is_git_repo) {
    return { state: "idle", label, value: uiText.text("coding.env.git.not-repo-detail") };
  }
  if (readiness.git_conflicted_count > 0 || readiness.git_merging) {
    return {
      state: "failed",
      label,
      value: uiText.text("coding.env.git.conflict", { branch, count: readiness.git_conflicted_count }),
      badge: { label: uiText.text("coding.env.badge.missing"), tone: "danger" },
      recovery: {
        tone: "danger",
        title: uiText.text("coding.env.recovery.conflict-title"),
        body: uiText.text("coding.env.recovery.conflict-body"),
        actions: [
          { label: uiText.text("coding.env.action.open-files"), variant: "secondary", attrs: { "data-coding-env-action": "open-files" } },
          { label: uiText.text("coding.env.action.switch-workspace"), variant: "ghost", attrs: { "data-coding-env-action": "open-workspace" } },
        ],
      },
    };
  }
  if (readiness.dirty_count > 0) {
    return {
      state: "partial",
      label,
      value: uiText.text("coding.env.git.dirty", { branch, count: readiness.dirty_count }),
      badge: { label: uiText.text("coding.env.badge.pre-existing"), tone: "neutral" },
    };
  }
  return {
    state: "done",
    label,
    value: uiText.text("coding.env.git.clean", { branch }),
    status: { label: uiText.text("coding.env.badge.ready"), tone: "done" },
  };
}

function worktreeRows(readiness: CodingEnvironmentFacts): MwEnvCheckRowOptions[] {
  const rows: MwEnvCheckRowOptions[] = [];
  if (readiness.worktrees.active > 0) {
    rows.push(readiness.worktrees.problem_count > 0
      ? {
          state: "verify",
          label: uiText.text("coding.env.row.worktrees"),
          value: uiText.text("coding.env.worktrees.problem", { total: readiness.worktrees.active, problems: readiness.worktrees.problem_count }),
          badge: { label: uiText.text("coding.env.badge.missing"), tone: "warning" },
          recovery: {
            tone: "warning",
            title: uiText.text("coding.env.recovery.worktree-title"),
            body: uiText.text("coding.env.recovery.worktree-body"),
            actions: [{ label: uiText.text("coding.env.action.open-files"), variant: "secondary", attrs: { "data-coding-env-action": "open-files" } }],
          },
        }
      : readiness.worktrees.cleanup_count > 0
        ? {
            state: "ready",
            label: uiText.text("coding.env.row.worktrees"),
            value: uiText.text("coding.env.worktrees.cleanup", { total: readiness.worktrees.active }),
          }
        : {
            state: "done",
            label: uiText.text("coding.env.row.worktrees"),
            value: uiText.text("coding.env.worktrees.ready", { total: readiness.worktrees.active }),
            status: { label: uiText.text("coding.env.badge.ready"), tone: "done" },
          });
  }
  return rows;
}

/** A language with no tool is a limit of the round, not something that waits on the person: it is named, and counts for nothing here. */
function environmentRows(readiness: CodingEnvironmentFacts, languages: boolean) {
  const git = gitReadinessRow(readiness), worktrees = worktreeRows(readiness);
  return { rows: [git, ...(languages ? readiness.languages.map(languageRow) : []), ...worktrees], attentionCount: [git, ...worktrees].filter(row => row.recovery !== undefined).length };
}

/**
 * How many things in the environment wait on the person: 0 when the workspace is ready to work in. An inspection that could
 * not be finished is something not known, not something to do: the line says so, and coming back to the page reads it again.
 */
export function environmentAttention(readiness: CodingEnvironmentReadinessInput | null | undefined): number {
  return !readiness?.workspace_id || readiness.status === "unavailable" ? 0 : environmentRows(readiness, false).attentionCount;
}

/** `languages: false` leaves them out, for a round that has its own record of what it could understand. */
export function buildEnvironmentChecklistHtml(readiness: CodingEnvironmentReadinessInput | null | undefined, { languages = true }: { readonly languages?: boolean } = {}): string {
  if (!readiness || !readiness.workspace_id) return "";
  if (readiness.status === "unavailable") return renderAlert({
    title: uiText.text("coding.env.unavailable"), body: uiText.text("coding.env.unavailable-detail"), tone: "warning",
    actions: [{ label: uiText.text("coding.env.retry"), variant: "secondary", attrs: { "data-coding-env-action": "retry" } }],
  });
  const { rows, attentionCount } = environmentRows(readiness, languages), limits = languages ? missingLanguages(readiness) : [];
  return renderEnvChecklist({
    title: uiText.text("coding.env.title"),
    statusLabel: attentionCount > 0 ? uiText.text("coding.env.status.attention", { count: attentionCount })
      : limits.length ? uiText.text("coding.code-intel.not-ready", { languages: listArg(limits) }) : uiText.text("coding.env.status.ready"),
    statusTone: rows.some(row => row.state === "failed") ? "blocked" : attentionCount > 0 ? "attention" : limits.length ? "quiet" : "done",
    rows,
    footer: {
      title: uiText.text("coding.env.footer.title"),
      detail: uiText.text("coding.env.footer.detail"),
    },
  });
}

function wasMaterialContinuedRead(
  activity: CodingRoundMaterialsRunInput["activity"],
  item: { readonly material_id?: string },
): boolean {
  return Boolean(item.material_id && activity?.some(call => call.state === "completed" && call.read_material_id === item.material_id));
}

/** What a material is a version of, wherever its row keeps that. */
type GivenSubject = { readonly subject?: { readonly kind: string; readonly id: string }; readonly material_ref?: { readonly subject?: { readonly kind: string; readonly id: string } } };
const subjectOf = (item: GivenSubject) => item.subject ?? item.material_ref?.subject;

/** Of a round that is over: the materials its replies cite, and what became of each. A round still going has said nothing final of any. `later`: the
 * rounds after it, which may have read what this one never opened. */
export function materialUses(run: CodingRoundMaterialsRunInput, later: readonly CodingRoundMaterialsRunInput[] = []): (item: Partial<Pick<AgentMaterialChecklistItem, "material_id" | "delivery" | "subject"> & { readonly material_ref?: { readonly subject?: { readonly kind: string; readonly id: string } } }>) => AgentMaterialUse | undefined {
  if (!run.phase || !isTerminalAgentPhase(run.phase)) return () => undefined;
  const materials = run.frozen?.text_materials ?? [], positions = citedPositions(run.turns?.flatMap(turn => turn.kind === "assistant" ? [turn.text] : []) ?? [], materials.map(item => item.cite));
  const cited = new Set([...positions].map(at => materials[at]!.material_id));
  return item => {
    const subject = subjectOf(item), material = subject ? { subject } : {}, same = (other: GivenSubject) => { const its = subjectOf(other); return subject !== undefined && its?.kind === subject.kind && its.id === subject.id; };
    return materialUse({ delivery: item.delivery, cited: item.material_id !== undefined && cited.has(item.material_id), opened: wasMaterialContinuedRead(run.activity, item),
      unsure: mayHaveRead(material, run.activity ?? []) || mayHaveReadLater(material, later.map(({ frozen, activity }) => ({ steps: activity ?? [],
        again: (frozen?.text_materials ?? []).some(other => same(other) || Boolean(other.overflow_materials?.some(same))) }))) });
  };
}

/** A round's materials as the card lists them: the ones sent with the task, and the ones the envelope had no room for. */
function roundMaterials(run: CodingRoundMaterialsRunInput) {
  const raw = run.frozen?.text_materials || [];
  // The picks past the inline ones travel as one list the Host made (`overflow_materials`): its rows are the materials, not the list.
  const inline = raw.filter(item => !item.overflow_materials && !isRoundDirectory(item));
  const overflow = raw.find(item => item.overflow_materials)?.overflow_materials || [];
  return { inline, overflow };
}

/** How many materials the round took in (the rows on its materials card), and of how many it was given only the beginning and never read on. */
export function roundMaterialTally(run: CodingRoundMaterialsRunInput, later: readonly CodingRoundMaterialsRunInput[] = []): { readonly count: number; readonly clipped: number } {
  const { inline, overflow } = roundMaterials(run), useOf = materialUses(run, later);
  return { count: inline.length + overflow.length, clipped: inline.filter(item => useOf(item) === "clipped").length };
}

export function buildRoundMaterialsHtml(run: CodingRoundMaterialsRunInput, later: readonly CodingRoundMaterialsRunInput[] = []): string {
  const { inline, overflow } = roundMaterials(run);
  if (!inline.length && !overflow.length) return "";
  const pinned = uiText.text("coding.material.pinned-note");
  const items: MwCodingRoundMaterialItem[] = [];
  const labels = materialLabels(inline), useOf = materialUses(run, later), terminal = Boolean(run.phase && isTerminalAgentPhase(run.phase));
  /** Given by reference: to be read when needed while the round goes on, and never opened once it is over. */
  const onDemand = (item: Parameters<typeof useOf>[0], name: string): MwCodingRoundMaterialItem => {
    const unopened = useOf(item) === "unopened";
    return { state: "material", name, how: uiText.text(unopened ? "coding.material.delivery.unopened" : "coding.material.delivery.on-demand") + " · " + pinned,
      statusLabel: uiText.text(unopened ? "coding.material.status.unopened" : "coding.material.status.on-demand"), statusTone: "quiet" };
  };
  for (const [at, item] of inline.entries()) {
    const ver = item.read_revision ? " · #" + item.read_revision : "";
    const name = (labels[at] || item.material_id) + ver;
    const clipped = item.delivery === "clipped", use = useOf(item);
    if (use === "cited") {
      items.push({ state: "done", name, how: uiText.text("coding.material.delivery.cited") + " · " + pinned, statusLabel: uiText.text("coding.material.status.cited"), statusTone: "done" });
    } else if ((clipped || item.delivery === "on-demand") && wasMaterialContinuedRead(run.activity, item)) {
      items.push({
        state: "done",
        name,
        how: uiText.text("coding.material.delivery.continued-how"),
        statusLabel: uiText.text("coding.material.delivery.continued"),
        statusTone: "progress",
      });
    } else if (clipped && (!terminal || use === "clipped")) {
      items.push({
        state: "partial",
        name,
        how: uiText.text("coding.material.delivery.truncated") + " · " + pinned,
        statusLabel: uiText.text("coding.material.status.truncated"),
        statusTone: "attention",
      });
    } else if (clipped) {
      // Terminal clipped material that may have been read by a step in this or a later round (`use === undefined`):
      // never misreport it as directory-only `on-demand` ("listed; read on demand").
      items.push({
        state: "material",
        name,
        how: pinned,
        statusLabel: "",
        statusTone: "quiet",
      });
    } else if (item.delivery === "on-demand") {
      items.push(onDemand(item, name));
    } else {
      items.push({
        state: "done",
        name,
        how: uiText.text("coding.material.delivery.inline") + " · " + pinned,
        statusLabel: uiText.text("coding.material.status.inline"),
        statusTone: "done",
      });
    }
  }
  for (const item of overflow) {
    const ver = item.read_revision ? " · #" + item.read_revision : "";
    const name = (item.title || item.material_id || "") + ver;
    items.push(wasMaterialContinuedRead(run.activity, item)
      ? {
          state: "done",
          name,
          how: uiText.text("coding.material.delivery.continued-how"),
          statusLabel: uiText.text("coding.material.delivery.continued"),
          statusTone: "progress",
        }
      : onDemand(item, name));
  }
  const hasDeferred = overflow.length > 0 || inline.some(item => item.delivery === "clipped" || item.delivery === "on-demand");
  return renderCodingRoundMaterials({
    title: uiText.text("coding.material.round-title"),
    summaryLabel: overflow.length
      ? uiText.text("coding.material.round-overflow-summary", { inline: inline.length, rest: overflow.length })
      : uiText.text("coding.material.round-summary", { count: inline.length + overflow.length }),
    summaryTone: hasDeferred ? "progress" : "done",
    items,
    footer: { title: uiText.text("coding.material.footer.title"), detail: uiText.text("coding.material.footer.detail") },
  });
}
