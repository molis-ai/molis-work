import type { AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reviewText } from "../review-presentation.js";

type DescribeDriver = {
  describeNode?(node: string): Promise<string>;
  focusedField?(): Promise<{ readonly label: string; readonly sensitive: boolean }>;
} | undefined;
type ReviewWord = AgentReviewWords[number];
export interface SurfaceReviewDetail { readonly words: AgentReviewWords; readonly reviewable: boolean; readonly focus?: string }

const detail = (...words: ReviewWord[]): SurfaceReviewDetail => ({ words, reviewable: true });
const unreadable = (...words: ReviewWord[]): SurfaceReviewDetail => ({ words, reviewable: false });

async function typedText(driver: DescribeDriver, typed: string | undefined): Promise<SurfaceReviewDetail> {
  if (!driver?.focusedField) return unreadable(reviewText("workbench.assistant-review.surface.input-unreadable"));
  const field = await driver.focusedField();
  const place = field.label ? [reviewText("workbench.assistant-review.surface.input-in-field"), " ", field.label] : [reviewText("workbench.assistant-review.surface.input-in-current-field")];
  if (typed === undefined) return unreadable(...place, " · ", reviewText("workbench.assistant-review.surface.input-unreadable"));
  if (field.sensitive) return unreadable(...place, " · ", reviewText("workbench.assistant-review.surface.input-masked", { count: [...typed].length }));
  return detail(...place, ":\n", typed);
}

function pointerVerb(button?: string, clicks = 1): ReviewWord {
  if (button === "right" && clicks === 1) return reviewText("workbench.assistant-review.surface.pointer-right");
  if (button === "left" && clicks === 2) return reviewText("workbench.assistant-review.surface.pointer-double");
  if ((!button || button === "left") && clicks === 1) return reviewText("workbench.assistant-review.surface.pointer-click");
  return `${clicks}×${button}`;
}

const IRREVERSIBLE_TAIL = /\. IRREVERSIBLE(?: \(([\s\S]*)\))?: this cannot be undone$/u;
const SIGNED_NUM = "[-+\\d.e]+";

function splitIrreversible(summary: string): { body: string; warning: AgentReviewWords } {
  const match = IRREVERSIBLE_TAIL.exec(summary);
  if (!match) return { body: summary, warning: [] };
  const reason = match[1]?.trim();
  const text = reason
    ? reviewText("workbench.assistant-review.surface.irreversible-warning-reason", { reason })
    : reviewText("workbench.assistant-review.surface.irreversible-warning");
  return { body: summary.slice(0, match.index), warning: [" · ", text] };
}

function pointerDetail(summary: string, desktop: boolean): SurfaceReviewDetail {
  const { body, warning } = splitIrreversible(summary);
  const point = new RegExp(`^click \\(([1-3])×(left|right|middle)\\) at (${SIGNED_NUM}),(${SIGNED_NUM})$`, "u").exec(body);
  if (!point) return unreadable(body, ...warning);
  const verb = pointerVerb(point[2], Number(point[1]));
  const x = point[3]!, y = point[4]!;
  return detail(verb, " ", reviewText(desktop ? "workbench.assistant-review.surface.window-position" : "workbench.assistant-review.surface.page-position", { x, y }), ...warning);
}

function pointerNode(summary: string): { target: string; clicks: number; button: string; warning: AgentReviewWords } | null {
  const { body, warning } = splitIrreversible(summary);
  const match = /^click node ([\s\S]+) \(([1-3])×(left|right|middle)\); the point is read from the tree at injection$/u.exec(body);
  return match ? { target: match[1]!, clicks: Number(match[2]), button: match[3]!, warning } : null;
}

async function browserPointer(driver: DescribeDriver, summary: string): Promise<SurfaceReviewDetail> {
  // This token is the SDK's labelOf for this effect. It is only used to ask for a display label.
  const node = pointerNode(summary);
  if (!node) return summary.startsWith("click node ") ? unreadable(reviewText("workbench.assistant-review.surface.node-unavailable")) : pointerDetail(summary, false);
  const verb = pointerVerb(node.button, node.clicks), label = await driver?.describeNode?.(node.target).catch(() => "");
  return label ? detail(verb, " ", label, ...node.warning) : unreadable(reviewText("workbench.assistant-review.surface.node-unavailable"));
}

const followedBy = (key: Parameters<typeof reviewText>[0], original: string) => detail(reviewText(key), " ", original);
function waitDetail(summary: string) {
  const original = summary.replace(/^wait /u, ""), ms = /^(.*)ms$/u.exec(original);
  return ms ? detail(reviewText("workbench.assistant-review.surface.wait-ms", { ms: ms[1]! })) : followedBy("workbench.assistant-review.surface.wait", original);
}

export async function describeBrowserAction(driver: DescribeDriver, action: string, summary: string, typed?: string): Promise<SurfaceReviewDetail> {
  switch (action) {
    case "pointer": return browserPointer(driver, summary);
    case "key": return followedBy("workbench.assistant-review.surface.press", summary.replace(/^press /u, ""));
    case "text": return typedText(driver, typed);
    case "navigate": return followedBy("workbench.assistant-review.surface.navigate", summary.replace(/^navigate to /u, ""));
    case "wait": return waitDetail(summary);
    case "upload": return followedBy("workbench.assistant-review.surface.upload-file", "/" + summary.replace(/^upload /u, ""));
    case "download": return followedBy("workbench.assistant-review.surface.download-file", "/" + summary.replace(/^download to /u, ""));
    default: return detail(summary);
  }
}

export async function describeDesktopAction(driver: DescribeDriver, action: string, summary: string, typed?: string): Promise<SurfaceReviewDetail> {
  const split = splitIrreversible(summary);
  switch (action) {
    case "pointer": {
      const node = pointerNode(summary);
      if (!node) return pointerDetail(summary, true);
      const verb = pointerVerb(node.button, node.clicks);
      return detail(verb, " ", node.target, ...node.warning);
    }
    case "key": return followedBy("workbench.assistant-review.surface.press", summary.replace(/^press /u, ""));
    case "text": return typedText(driver, typed);
    case "scroll": {
      const point = new RegExp(`^scroll by \\((${SIGNED_NUM}), (${SIGNED_NUM})\\) points at.*$`, "u").exec(split.body);
      return point ? detail(reviewText("workbench.assistant-review.surface.scroll-points", { x: point[1]!, y: point[2]! }), ...split.warning) : detail(split.body, ...split.warning);
    }
    case "drag": {
      const point = new RegExp(`^drag from (${SIGNED_NUM}),(${SIGNED_NUM}) to (${SIGNED_NUM}),(${SIGNED_NUM})$`, "u").exec(split.body);
      return point ? detail(reviewText("workbench.assistant-review.surface.drag-points", { x: point[1]!, y: point[2]!, toX: point[3]!, toY: point[4]! }), ...split.warning) : detail(split.body, ...split.warning);
    }
    case "hover": {
      const point = new RegExp(`^move the pointer to (${SIGNED_NUM}),(${SIGNED_NUM})$`, "u").exec(split.body);
      return point ? detail(reviewText("workbench.assistant-review.surface.hover-point", { x: point[1]!, y: point[2]! }), ...split.warning) : detail(split.body, ...split.warning);
    }
    case "menu": return followedBy("workbench.assistant-review.surface.choose-menu", summary.replace(/^choose menu /u, "").replace(/ > /gu, " › "));
    case "app": return followedBy("workbench.assistant-review.surface.switch-app", summary.replace(/^switch to application /u, "").replace(/ \(launching it if needed\)$/u, ""));
    case "wait": return waitDetail(summary);
    case "upload": return followedBy("workbench.assistant-review.surface.give-app-file", "/" + summary.replace(/^upload /u, ""));
    case "download": return followedBy("workbench.assistant-review.surface.save-app-file", "/" + summary.replace(/^download to /u, ""));
    default: return detail(summary);
  }
}

const ACTION_KEYS: Readonly<Record<"browser" | "desktop", Readonly<Record<string, Parameters<typeof reviewText>[0]>>>> = {
  browser: {
    download: "workbench.assistant-review.surface.browser.download",
    key: "workbench.assistant-review.surface.browser.key",
    navigate: "workbench.assistant-review.surface.browser.navigate",
    pointer: "workbench.assistant-review.surface.browser.pointer",
    text: "workbench.assistant-review.surface.browser.text",
    upload: "workbench.assistant-review.surface.browser.upload",
    wait: "workbench.assistant-review.surface.browser.wait",
  },
  desktop: {
    app: "workbench.assistant-review.surface.desktop.app",
    download: "workbench.assistant-review.surface.desktop.download",
    drag: "workbench.assistant-review.surface.desktop.drag",
    hover: "workbench.assistant-review.surface.desktop.hover",
    key: "workbench.assistant-review.surface.desktop.key",
    menu: "workbench.assistant-review.surface.desktop.menu",
    pointer: "workbench.assistant-review.surface.desktop.pointer",
    scroll: "workbench.assistant-review.surface.desktop.scroll",
    text: "workbench.assistant-review.surface.desktop.text",
    upload: "workbench.assistant-review.surface.desktop.upload",
    wait: "workbench.assistant-review.surface.desktop.wait",
  },
} as const;

/** What the action is, in words; an action the platform has no word for keeps the driver's own name. */
export function surfaceActionWords(action: string, surface: "desktop" | "browser"): AgentReviewWords {
  const key = Object.hasOwn(ACTION_KEYS[surface], action) ? ACTION_KEYS[surface][action] : undefined;
  return [key ? reviewText(key) : action];
}
