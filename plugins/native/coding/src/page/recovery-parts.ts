import { activeLeafSteps } from "../active-steps.js";
import { isRoundDirectory, materialLabels } from "../words.js";
import { languageRow, missingLanguages } from "./code-intelligence-parts.js";
import type {
  AgentMaterialChecklistItem,
  AgentMaterialCite,
  AgentMaterialDeliveryMode,
  AgentMaterialUse,
  AgentStepBoard,
  AgentStepProgressSummary,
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

export type CodingBoardProgressSummary = AgentStepProgressSummary;

export interface CodingStepNode {
  readonly id: string;
  readonly title?: string;
  readonly state: string;
  readonly inserted?: AgentStepBoard["nodes"][number]["inserted"];
  readonly parent_id?: string;
  readonly story_points?: number | null;
  readonly estimate_source?: "agent" | "human";
  readonly estimate_reason?: string;
  readonly progress?: number;
  readonly progress_basis?: string;
  readonly skipped?: boolean;
  readonly scope_removed?: boolean;
  readonly unknown_outcome?: boolean;
}

export interface CodingPlanLookup {
  readonly content: {
    readonly title?: string;
    readonly steps: readonly {
      readonly title: string;
      readonly acceptance: string;
      readonly parent?: number;
      readonly story_points?: number;
      readonly estimate_source?: "agent" | "human";
      readonly estimate_reason?: string;
    }[];
  };
}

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

/** Parses an inline manual step-progress percentage (`0..99`, optional trailing `%`) into a `0..0.99` fraction, or `null` when invalid. */
export function parseStepProgressPercent(rawText: string): number | null {
  const cleaned = rawText.trim().replace(/%$/u, "").trim();
  if (!cleaned) return null;
  const pct = Number(cleaned);
  if (!Number.isFinite(pct) || pct < 0 || pct > 99) return null;
  return Math.round(pct * 100) / 10_000;
}

export function skippedStep(node: { readonly skipped?: boolean }): boolean {
  return Boolean(node.skipped);
}

export function scopeRemovedStep(node: { readonly scope_removed?: boolean }): boolean {
  return Boolean(node.scope_removed);
}

export function settledStep(node: { readonly state: string; readonly unknown_outcome?: boolean; readonly skipped?: boolean; readonly scope_removed?: boolean }): boolean {
  return (node.state === "succeeded" && !node.unknown_outcome) || skippedStep(node) || scopeRemovedStep(node);
}

export function planStepOf(plan: CodingPlanLookup | undefined, node: CodingStepNode): {
  readonly title: string;
  readonly acceptance: string;
  readonly story_points?: number;
  readonly estimate_source?: "agent" | "human";
  readonly estimate_reason?: string;
} {
  if (node.inserted) {
    return {
      title: node.title || node.id,
      acceptance: node.inserted.acceptance ?? "",
      ...(typeof node.story_points === "number" ? { story_points: node.story_points } : {}),
      ...(node.estimate_source ? { estimate_source: node.estimate_source } : {}),
      ...(node.estimate_reason ? { estimate_reason: node.estimate_reason } : {}),
    };
  }
  return plan?.content.steps[Number(node.id.replace("step-", "")) - 1] || { title: node.title || node.id, acceptance: "" };
}

/** Story-point badge text & tooltip for one step (supports parent rollup over active leaves). */
export function stepPointsBadge(
  nodes: readonly CodingStepNode[],
  node: CodingStepNode,
  plan?: CodingPlanLookup,
): { readonly text: string; readonly title: string; readonly pending: boolean } {
  const children = nodes.filter(other => other.parent_id === node.id);
  const effectivePoints = (entry: CodingStepNode): number | undefined =>
    entry.story_points === null ? undefined : (entry.story_points ?? planStepOf(plan, entry).story_points);
  if (children.length > 0) {
    const activeChildren = children.filter(other => !skippedStep(other) && !scopeRemovedStep(other));
    const estimated = activeChildren.filter(other => effectivePoints(other) !== undefined);
    const sum = estimated.reduce((acc, other) => acc + (effectivePoints(other) ?? 0), 0);
    if (sum > 0) {
      return {
        text: uiText.text("coding.board.points", { points: sum }),
        title: uiText.text("coding.board.points-rollup", { points: sum, count: activeChildren.length }),
        pending: false,
      };
    }
    return { text: uiText.text("coding.board.points-pending"), title: uiText.text("coding.board.points-pending-hint"), pending: true };
  }
  const planStep = planStepOf(plan, node);
  const pts = effectivePoints(node);
  if (pts === undefined) {
    return { text: uiText.text("coding.board.points-pending"), title: uiText.text("coding.board.points-pending-hint"), pending: true };
  }
  const src = (node.estimate_source ?? planStep.estimate_source) === "human"
    ? uiText.text("coding.board.points-by-user")
    : uiText.text("coding.board.points-by-agent");
  const reason = node.estimate_reason ?? planStep.estimate_reason;
  const parts = [src];
  if (reason) parts.push(reason);
  if (pts >= 13) parts.push(uiText.text("coding.board.split-hint"));
  if (node.progress !== undefined && node.progress > 0 && node.state !== "succeeded") {
    const pct = Math.round(node.progress * 100);
    parts.push(uiText.text("coding.board.progress-basis", { percent: pct, basis: node.progress_basis || "" }));
  }
  return { text: uiText.text("coding.board.points", { points: pts }), title: parts.join(" · "), pending: false };
}

/** Formats the weighted story-point progress summary of a board. */
export function formatBoardProgressSummary(
  summary: CodingBoardProgressSummary | undefined,
  nodes?: readonly CodingStepNode[],
): string {
  if (!summary) return "";
  const removed = summary.removed_scope_points > 0 ? uiText.text("coding.board.summary.removed", { points: summary.removed_scope_points }) : "";
  const unestimatedMore = summary.unestimated_leaves > 0 ? uiText.text("coding.board.summary.unestimated-more", { count: summary.unestimated_leaves }) : "";
  const activeLeaves = summary.estimated_leaves + summary.unestimated_leaves;
  if (activeLeaves === 0) {
    return [uiText.text("coding.board.summary.empty"), removed].filter(Boolean).join(" · ");
  }
  if (summary.total_points === 0 || summary.weighted_percent === null) {
    return [uiText.text("coding.board.summary.unestimated"), unestimatedMore, removed].filter(Boolean).join(" · ");
  }
  const completed = Math.round(summary.completed_points * 10) / 10;
  const hasDiscounted = nodes
    ? activeLeafSteps(nodes).some(node => node.progress !== undefined && node.progress > 0 && node.progress < 1 && node.state !== "succeeded")
    : !Number.isInteger(summary.completed_points);
  return [
    uiText.text("coding.board.summary.weighted", { percent: summary.weighted_percent, completed, total: summary.total_points }),
    hasDiscounted ? uiText.text("coding.board.summary.discounted") : "",
    unestimatedMore,
    removed,
  ].filter(Boolean).join(" · ");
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
