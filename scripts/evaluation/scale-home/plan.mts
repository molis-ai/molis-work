/** How much goes into each space. Synthetic volumes chosen for batch 57, not a distribution measured in any person's Home. */
export interface SpacePlan {
  readonly todos: number;
  /** One-off calendar entries, spread over a year around the anchor day, and how many repeat beside them. */
  readonly events: number;
  readonly series: number;
  /** Quick notes, which are ideas in Lingguang. */
  readonly notes: number;
  readonly pages: number;
  readonly sources: number;
  readonly feed_items: number;
  /** How many of the feed items wait in the Inbox as well. */
  readonly inbox: number;
}

export interface ProjectPlan extends SpacePlan {
  /** Part of the project's fixed id, so a rebuilt Home has the same addresses. */
  readonly key: number;
  readonly name: string;
  readonly plugins: readonly ("coding" | "git" | "diff" | "todo" | "jelly" | "lingguang" | "pages" | "feed" | "inbox")[];
  /** Rounds of each Coding conversation. The first is the long one. */
  readonly coding: readonly number[];
}

export interface ScalePlan {
  readonly personal: SpacePlan;
  readonly projects: readonly ProjectPlan[];
  /** Files of the folder the Coding conversations work in, and the lines of its one large file, which has an uncommitted rewrite. */
  readonly folder: { readonly files: number; readonly large_file_lines: number };
}

const NOTHING: SpacePlan = { todos: 0, events: 0, series: 0, notes: 0, pages: 0, sources: 0, feed_items: 0, inbox: 0 };
const DAILY = ["pages", "todo", "jelly", "lingguang"] as const;

const lightProjects = (count: number, todos: number, pages: number): ProjectPlan[] => Array.from({ length: count }, (_, index) => ({
  ...NOTHING, key: 10 + index, name: `日常项目 ${String(index + 1).padStart(2, "0")}`, plugins: DAILY, todos, pages, events: pages, notes: pages, coding: [],
}));

/** What the acceptance measures. */
const FULL: ScalePlan = {
  personal: { todos: 1_500, events: 1_200, series: 40, notes: 800, pages: 200, sources: 12, feed_items: 3_000, inbox: 200 },
  projects: [
    { ...NOTHING, key: 1, name: "写代码 · 仓库工具", plugins: ["coding", "git", "diff", "todo", "pages"], todos: 800, pages: 120, coding: [80, ...Array.from({ length: 12 }, () => 1)] },
    { ...NOTHING, key: 2, name: "行业观察与写作", plugins: ["feed", "inbox", "pages", "todo"], todos: 300, pages: 300, sources: 20, feed_items: 4_000, inbox: 300, coding: [] },
    ...lightProjects(10, 100, 40),
  ],
  folder: { files: 400, large_file_lines: 6_000 },
};

/** The same shape in under a minute or so, to check the script itself. Its numbers say nothing about speed. */
const SMALL: ScalePlan = {
  personal: { todos: 30, events: 24, series: 3, notes: 16, pages: 8, sources: 2, feed_items: 60, inbox: 6 },
  projects: [
    { ...NOTHING, key: 1, name: "写代码 · 仓库工具", plugins: ["coding", "git", "diff", "todo", "pages"], todos: 20, pages: 6, coding: [4, 1] },
    { ...NOTHING, key: 2, name: "行业观察与写作", plugins: ["feed", "inbox", "pages", "todo"], todos: 10, pages: 8, sources: 2, feed_items: 60, inbox: 6, coding: [] },
    ...lightProjects(2, 5, 3),
  ],
  folder: { files: 20, large_file_lines: 400 },
};

export const SCALE_PLANS = { full: FULL, small: SMALL } as const;
export type ScaleSize = keyof typeof SCALE_PLANS;
