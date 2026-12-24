import { STATE_RING_FAMILIES, type StateRingFamily, type StateRingState } from "@molis-ai/molis-work-contracts/platform/ui";
import { cx, escapeHtml, type PluginIconName, type AttrValue, renderAttrs } from "./html.js";

// The values are the contracts' (`platform/ui`), so a contract can name a state without the SDK; the words and icons stay here.
export { STATE_RING_FAMILIES, type StateRingFamily, type StateRingState };

export const STATE_RING_LABELS: Record<StateRingState, string> = {
  "idle": "未开始",
  "ready": "可继续",
  "doing": "进行中",
  "done": "已完成",
  "stopped": "已停止",
  "cancelled": "已取消",
  "queued": "排队中",
  "waiting": "等待中",
  "answer": "等你回答",
  "approval": "等你审查",
  "paused": "已暂停",
  "blocked": "受阻",
  "starting": "准备中",
  "running": "执行中",
  "generating": "生成中",
  "saving": "保存中",
  "syncing": "同步中",
  "indexing": "索引中",
  "retrying": "重试中",
  "failed": "失败",
  "interrupted": "已中断",
  "partial": "部分完成",
  "verify": "结果待核对",
  "stale": "已过时",
  "conflict": "有冲突",
  "connected": "已连接",
  "disconnected": "已断开",
  "reauth": "需要授权",
  "unavailable": "不可用",
  "disabled": "已停用",
  "quarantined": "已隔离",
  "unsaved": "未保存",
  "saved": "已保存",
  "unread": "未读",
  "read": "已读",
  "archived": "已归档",
  "trashed": "回收站",
  "round-ended": "本轮结束",
  "draft": "草稿",
  "material": "已存资料",
  "staged": "已暂存",
  "unstaged": "未暂存",
  "untracked": "未跟踪"
};

export const STATE_RING_ICON_STATES = {
  "status-todo": "idle", "status-progress": "doing", "status-waiting": "waiting",
  "status-needs-you": "answer", "status-blocked": "blocked", "status-done": "done", "status-cancelled": "cancelled",
} as const;

export function stateRingFamily(state: StateRingState): StateRingFamily {
  return STATE_RING_FAMILIES.find(family => family.states.some(id => id === state))!.key;
}

interface RingSegment {
  points: number[][];
  alpha: number;
  z: number;
  tone: string;
}

/** Self-contained so the browser uses this exact geometry, serialized after compilation. */
export function stateRingGeometry(id: StateRingFamily, t: number, progress?: number): RingSegment[] {
  const tau = Math.PI * 2;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const smooth = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
  const bump = (x: number, center: number, width: number) => Math.exp(-Math.pow((x - center) / width, 2));
  const completed = progress === undefined ? (id === "interrupted" ? 5 : 6) : progress <= 0 ? 0 : progress >= 1 ? 12 : Math.max(1, Math.min(11, Math.round(progress * 12)));
  const segments: RingSegment[] = [];
  for (let i = 0; i < 12; i++) {
    const theta = -Math.PI / 2 + i * tau / 12;
    const dist = ((t / 2.8 % 1) * 12 - i + 12) % 12;
    let alpha = .18, turn = 0, radius = 9.2, sx = 1, sy = 1;
    let tone = id === "done" ? "success" : id === "answer" || id === "verify" ? "attention" : id === "failed" ? "danger" : "neutral";
    if (id === "running") alpha = .1 + .9 * Math.exp(-Math.pow(dist / 2.76, 2));
    if (id === "idle") alpha = .22;
    if (id === "connected") alpha = .64;
    if (id === "done") alpha = .1 + .81 * smooth((t - i * .09) / .3);
    if (id === "waiting") {
      const c = t % 3.3, reply = bump(c, .34, .2) + .4 * bump(c, .81, .18);
      alpha = i === 0 || i === 6 ? .1 + .9 * (.24 + clamp(reply * (i === 6 ? .7 : 1)) * .6) : .1;
    }
    if (id === "answer") {
      const c = t % 4.2, knock = bump(c, .3, .15) + .7 * bump(c, .72, .16);
      alpha = i === 0 || i === 1 || i === 11 ? .33 + .55 * knock : .17;
    }
    if (id === "paused") {
      turn = .92 * (1 - Math.pow(1 - clamp(t / 1.55), 3));
      const held = i === 0 || i === 6 ? .76 - .25 * bump(t % 5.8, 3.8, .42) : .2;
      alpha = .56 + (held - .56) * smooth(t / 1.3);
    }
    if (id === "blocked") {
      const c = t % 4.2;
      turn = .78 * (smooth(c / .35) - smooth((c - .65) / .6));
      alpha = i >= 1 && i <= 3 ? .88 : .22;
      if (i === 3) alpha += .1 * bump(c, .62, .14);
    }
    if (id === "failed") {
      const c = t % 5.4, reset = smooth((c - 4.3) / 1.1);
      turn = -.68 * smooth(c / .3) + .17 * smooth((c - .32) / .24) + .51 * reset;
      alpha = .86 - .63 * smooth((c - .3) / .55) + .63 * reset;
    }
    if (id === "retrying") {
      const c = t % 4.6, strain = smooth(c / .8) - smooth((c - .85) / 1.3);
      turn = -.72 * strain + tau * smooth((c - .85) / 1.55);
      radius -= .75 * strain; sy -= .28 * strain; sx += .14 * strain;
      alpha = .14 + .72 * Math.exp(-Math.pow(dist / 4.08, 2));
    }
    if (id === "syncing") alpha = .38 + .5 * (.5 + .5 * Math.sin(theta - t * .8));
    if (id === "interrupted") {
      turn = .42 * smooth(t / .25) - .21 * smooth((t - .3) / .18);
      const c = t % 4.8, signal = bump(c, .32, .12) + .6 * bump(c, .65, .12);
      alpha = i < completed ? .68 : .48 + (i === completed ? .32 * signal : 0);
      tone = i < completed ? "neutral" : "interruption";
    }
    if (id === "partial") {
      alpha = i < completed ? .8 : .43 + .23 * (.5 + .5 * Math.sin(t * tau / 5));
      tone = i < completed ? "success" : "attention";
    }
    if (id === "verify") alpha = .57 + .18 * bump(t % 5.6, 1.4, .9);
    if (id === "stale") alpha = i >= 6 && i <= 9 ? .44 : .25;
    if (id === "unsaved") alpha = i === 11 || i === 0 || i === 1 ? .72 : .24;
    if (id === "unread") alpha = i === 0 ? .95 : .32;
    if (id === "read") alpha = .26;
    if (id === "archived") alpha = i >= 5 && i <= 7 ? .5 : .22;
    if (id === "trashed") alpha = .13;
    if (id === "disconnected") {
      const c = t % 4.6, head = 1 + 2 * smooth((c - .15) / .8), distance = Math.min(i, 12 - i);
      alpha = .14 + .48 * Math.exp(-Math.pow((distance - head) / .68, 2)) * (1 - smooth((c - 3.3) / 1));
    }
    let z = 0;
    const points: number[][] = [];
    for (let j = 0; j < 9; j++) {
      const a = theta + (j / 8 - .5) * Math.PI / 12 + turn;
      let x = radius * Math.cos(a) * sx, y = radius * Math.sin(a) * sy, depth = 0;
      if (id === "syncing") {
        const cycle = t / 5.2, whole = Math.floor(cycle);
        const phi = Math.PI * (whole + smooth((cycle - whole - .16) / .66)), twist = Math.sin(phi);
        const xx = x * (1 - .12 * twist * twist) + y * .13 * twist;
        const yy = y * Math.cos(phi) + 9.2 * .38 * Math.sin(2 * a) * twist;
        depth = y * twist;
        x = xx * Math.cos(-.24) - yy * Math.sin(-.24); y = xx * Math.sin(-.24) + yy * Math.cos(-.24);
      }
      if (id === "retrying") {
        const c = t % 4.6;
        x += .7 * Math.sin(a * 2) * (smooth(c / .8) - smooth((c - .85) / 1.3));
      }
      points.push([x, y, depth]); z += depth / 9;
    }
    segments.push({ points, alpha: clamp(tone === "neutral" ? .3 + .7 * alpha : .65 + .35 * alpha), z, tone });
  }
  return segments;
}

export function ringSegmentPath(points: number[][]): string {
  return points.map((point, index) => `${index ? "L" : "M"}${(point[0] + 12).toFixed(3)},${(point[1] + 12).toFixed(3)}`).join("");
}

export const STATE_RING_CORES: Record<string, string> = {
  done: "M8.5 12l2.3 2.3 4.7-4.6", read: "M9 12l2 2 4-4",
  verify: "M12 8.8v3.4M12 14.8h.01",
  archived: "M8.5 9h7v2h-7zM9.3 11v4h5.4v-4M11 12.8h2",
  trashed: "M9 10h6M10 10v5h4v-5M11 8.5h2",
};

export interface StateRingOptions {
  state: StateRingState;
  /** Omit when adjacent text already names the state. Labels belong to the caller's locale. */
  label?: string;
  size?: number;
  className?: string;
  /** A known completed fraction, 0..1; absent means qualitative, never an inferred percentage. */
  progress?: number;
}

export function renderStateRing(options: StateRingOptions): string {
  const family = stateRingFamily(options.state);
  const progress = Number.isFinite(options.progress) ? Math.min(1, Math.max(0, options.progress!)) : undefined;
  const size = Number.isFinite(options.size) ? Math.min(96, Math.max(12, options.size!)) : undefined;
  const segments = stateRingGeometry(family, options.state === "doing" ? .75 : 3, progress);
  // Without a size the ring is as tall as the words beside it (styles/state-ring.ts) and drawn for the smallest of them, 13px
  // beside 11px words. The stroke stays at least 1.4 CSS px on screen (RING-08): 1.4 × 24 / size in the 24-unit box, never
  // thinner than 1.75 units.
  const stroke = Math.max(1.75, 33.6 / (size ?? 13)).toFixed(3);
  const paths = segments.map(segment => `<path d="${ringSegmentPath(segment.points)}" opacity="${segment.alpha.toFixed(3)}" data-ring-tone="${segment.tone}"></path>`).join("");
  return `<svg class="${cx("mw-state-ring", options.className)}" data-mw-state="${options.state}" data-ring-family="${family}"${progress === undefined ? "" : ` data-ring-progress="${progress}"`} viewBox="0 0 24 24"${size === undefined ? "" : ` width="${size}" height="${size}"`} style="${size === undefined ? "" : `--ring-size:${size}px;`}--ring-stroke:${stroke}"${options.label ? ` role="img" aria-label="${escapeHtml(options.label)}"` : ' aria-hidden="true"'}><g data-ring-segments>${paths}</g><path data-ring-core d="${STATE_RING_CORES[family] || ""}"></path></svg>`;
}

export { PLUGIN_ICON_NAMES, type PluginIconName } from "./html.js";

/** One glyph, as the `<svg>` that points into the page's sprite; the status names are drawn as state rings. The name is escaped too:
 * a caller may hand on a string a page gave (it should be a `PluginIconName`, but the type does not reach a framed page). */
export function icon(name: PluginIconName, className = ""): string {
  if (Object.hasOwn(STATE_RING_ICON_STATES, name)) return renderStateRing({ state: STATE_RING_ICON_STATES[name as keyof typeof STATE_RING_ICON_STATES], className });
  return `<svg${className ? ` class="${escapeHtml(className)}"` : ""} aria-hidden="true"><use href="#icon-${escapeHtml(name)}"></use></svg>`;
}

export type MwButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-outline" | "link";

export type MwControlSize = "sm" | "md" | "lg" | "icon";

export interface MwButtonOptions {
  variant?: MwButtonVariant;
  size?: MwControlSize;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  /** Same-origin navigation uses a real link, with the same control styling. */
  href?: string;
  loading?: boolean;
  icon?: PluginIconName;
  iconOnly?: boolean;
  label: string;
  /** The key the button names beside its label (“↵” on a step's primary action); the shortcut itself is the caller's. */
  key?: string;
  className?: string;
  /** Never the type: the button already writes one, and the browser keeps the first, so a submit button named here would do nothing when clicked. */
  attrs?: Record<string, AttrValue> & { type?: never };
}

export function renderButton(options: MwButtonOptions): string {
  const variant = options.variant ?? "primary";
  const size = options.size ?? "sm";
  const disabled = Boolean(options.disabled || options.loading);
  const label = escapeHtml(options.label);
  const leading = options.icon ? icon(options.icon) : "";
  const key = options.key && !options.iconOnly ? `<kbd class="mw-btn__key" aria-hidden="true">${escapeHtml(options.key)}</kbd>` : "";
  const spinner = options.loading ? `<span class="mw-spinner" data-slot="button-loading-indicator" data-ring-mounted aria-hidden="true">${renderStateRing({ state: "running" })}</span>` : "";
  const text = options.iconOnly
    ? `<span class="mw-sr-only">${label}</span>`
    : `<span data-slot="button-label">${label}</span>`;
  const href = !disabled && options.href && /^\/(?!\/)/u.test(options.href) && !/[\\\u0000-\u0020\u007f]/u.test(options.href) ? options.href : null;
  const tag = href ? "a" : "button";
  return `<${tag} ${href ? `href="${escapeHtml(href)}"` : `type="${options.type ?? "button"}"`} class="${cx(
    "mw-btn",
    `mw-btn--${variant}`,
    `mw-btn--${size}`,
    options.iconOnly && "mw-btn--icon-only",
    options.className,
  )}" data-slot="button"${options.loading ? " data-loading" : ""}${disabled ? " disabled" : ""}${
    options.iconOnly ? ` aria-label="${label}"` : ""
  }${renderAttrs(options.attrs)}>${spinner}${leading}${text}${key}</${tag}>`;
}
