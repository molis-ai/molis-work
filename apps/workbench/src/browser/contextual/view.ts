import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ContextualCandidate, ContextualJudgeResponse, SurfaceFocus, SurfaceScreenAnchor } from "@molis-ai/molis-work-contracts/services/contextual";

const groupTitles = {
  understand: "workbench.context-bar.group-understand",
  question: "workbench.context-bar.group-question",
  expand: "workbench.context-bar.group-expand",
  organize: "workbench.context-bar.group-organize",
  relate: "workbench.context-bar.group-relate",
  rewrite: "workbench.context-bar.group-rewrite",
  combine: "workbench.context-bar.group-combine",
  capture: "workbench.context-bar.group-capture",
  advance: "workbench.context-bar.group-advance",
  whole: "workbench.context-bar.group-whole",
};

type Text = UiTextTool["text"];
export type RankStage = "candidates" | "judged" | "failed";

export function failedBasis(text: Text) {
  return { state: "failed", text: text("workbench.context-bar.judgment-failed-rules"), title: "" };
}

function basisOf({ judgment, receipt: { fallback } }: ContextualJudgeResponse, stage: RankStage, text: Text) {
  if (stage === "failed") return failedBasis(text);
  return {
    state: stage === "candidates" ? "running" : fallback === "unconfigured" ? "unavailable" : fallback === "timeout" ? "interrupted"
      : fallback === "failed" ? "failed" : "ready",
    text: stage === "candidates" ? text("workbench.context-bar.rules-judging")
      : fallback === "timeout" ? text("workbench.context-bar.judgment-timed-out-rules")
      : fallback === "failed" ? text("workbench.context-bar.judgment-failed-rules")
      : judgment?.basis === "jev" ? text("workbench.context-bar.model-basis") : text("workbench.context-bar.rule"),
    title: judgment
      ? text("workbench.context-bar.basis-timing", {
          model: judgment.model || text("workbench.context-bar.model-basis"),
          ms: globalThis.format.number(Math.round(judgment.latency_ms)),
        })
      : fallback === "unconfigured" ? text("workbench.context-bar.no-judgment-model-ordered-shape-selection-only")
      : text("workbench.context-bar.rule-order-shape-selection-not-its-meaning"),
  };
}

/** Plain data travels to a side view unchanged. The receiving document supplies its own anchor. */
export function viewOf(out: ContextualJudgeResponse, stage: RankStage, mine: string, text: Text) {
  const plan = out.plan, byKey = new Map(plan.candidates.map(item => [item.key, item]));
  const other = (item: ContextualCandidate) => item.source.provider_id !== mine ? item.provider_title : "";
  const entry = (item: ContextualCandidate) => ({
    key: item.key, label: item.title, disabled: !item.available,
    note: item.available ? other(item) : item.reason || text("workbench.context-bar.unavailable"),
  });
  const groupTitle = (group: { intent: keyof typeof groupTitles; title?: string }) =>
    Object.hasOwn(groupTitles, group.intent) ? text(groupTitles[group.intent]) : group.title || group.intent || "";
  return {
    context_id: plan.context_id, assistant: true, basis: basisOf(out, stage, text),
    actions: plan.primary.map(key => {
      const item = byKey.get(key)!;
      return { key, label: item.title, hint: item.hint, emphasis: plan.emphasis === key, badge: other(item) };
    }),
    more: [
      ...plan.more.map(group => ({ title: groupTitle(group), items: group.keys.map(key => entry(byKey.get(key)!)) })),
      { title: text("workbench.context-bar.all-actions-independent-suggestions"), items: plan.candidates.map(entry) },
    ],
  };
}

export type ToolbarView = ReturnType<typeof viewOf>;
export interface Hold { interacting: boolean; pinned: string[] }
export type MakeToolbar = (options: {
  translate: Text;
  inset: { top: number; bottom: number };
  width(): number;
  choose(key: string): void;
  assistant(): void;
  dismiss(): void;
  hold(state: Hold): void;
  settled(): void;
}) => {
  show(view: ToolbarView & { touch: boolean; anchor: ReturnType<typeof anchorFor> }): void;
  hide(): void;
  focus(): boolean;
  hidden(): boolean;
  busy(): boolean;
  pinned(): string[];
  pointed(): string[];
  place(): void;
};

export const coarse = () => matchMedia("(pointer: coarse)").matches || innerWidth <= 760;

export function anchorFor(read: () => SurfaceFocus | null) {
  function rect(): SurfaceScreenAnchor["rect"] | null {
    const screen = read()?.screen;
    if (screen?.rect) return screen.rect;
    const selection = getSelection();
    return selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).getBoundingClientRect() : null;
  }
  return { rect, placement: read()?.screen?.placement };
}
