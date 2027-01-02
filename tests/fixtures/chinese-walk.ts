import { LocalProjectDatabase} from "@molis-ai/molis-work-app-local-host/testing";
import { seedDemoGoals } from "./demo-seed.js";
import { GoalProjectApplication } from "./goal-application.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";

/** Long Chinese content for the dialog submission tests, including mixed scripts and punctuation. */
export const PROJECT = "二〇二六年第四季度跨部门客户体验改进与插件平台迁移联合项目组";
export const LONG = "把第一次打开项目的人从空白页一路带到第一份可以交给同事核对的周报，中间不需要读任何说明文档，也不需要知道插件是什么";
export const MIXED = "接入 molis-work-plugin-runtime-supervisor 与 GitHub Actions CI 第 12 轮回归（2026-10-21）后剩下的 3 项遗留问题";
export const MARKS = "「为什么要分开写？」——因为《项目资料》里的「决定」、「依据」与「下一步」各有主人，不能混在一起。";
export const TITLES = [LONG, MIXED, MARKS];

/** The demo board, with three Goals whose titles are long Chinese, one under another. */
export async function seedLongChinese(databasePath: string, projectId?: string): Promise<void> {
  await seedDemoGoals(databasePath, projectId);
  const store = new LocalProjectDatabase(databasePath);
  try {
    const goals = new GoalProjectApplication(store);
    TITLES.forEach((title, index) => goals.goalEvents.createIntent({
      project_id: projectId!, goal_id: `CN-${index}`, title, outcome: `${LONG}。${MARKS}`, why: MIXED, business_logic: `${MARKS}${LONG}`,
      priority: 99 - index, parent_goal_id: index ? `CN-${index - 1}` : undefined, dependency_goal_ids: [],
      requirements: [{ requirement_id: `CN-${index}-C1`, statement: TITLES[(index + 1) % TITLES.length]! }],
      actor_id: "demo-user", actor_kind: "user", source_kind: "onboarding", idempotency_key: `cn-goal-${index}`,
    }));
  } finally { store.close(); }
}

type Evaluate = <T = unknown>(expression: string) => Promise<T>;

/**
 * Writes what a person writes, through the same routes the pages use, on a page of the project that is open: the project's
 * long name, then three long to-dos, pages, issues, decks, forms and workflows. Returns, per plugin, the id of the first one
 * made (its name heads a detail view); the Goal opened is the seeded CN-1.
 */
export async function writeLongChinese(evaluate: Evaluate, projectId: string, options: { runnableWorkflow?: boolean } = {}): Promise<Record<string, string | undefined>> {
  const api = (path: string, body: unknown) => evaluate<Record<string, unknown>>(`(async () => { const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
    headers: globalThis.molisWorkControlHeaders(), body: JSON.stringify(${JSON.stringify(body)}) });
    const text = await response.text(); if (!response.ok) throw new Error(${JSON.stringify(path)} + ' ' + response.status + ' ' + text); return text ? JSON.parse(text) : {}; })()`);
  // The id of what was made, wherever the reply puts it ({ document: { id } }, { workflow: { workflow_id } }, { id }).
  const idOf = (reply: unknown): string | undefined => {
    if (!reply || typeof reply !== "object") return undefined;
    const record = reply as Record<string, unknown>;
    for (const key of ["id", "workflow_id"]) if (typeof record[key] === "string") return record[key] as string;
    for (const value of Object.values(record)) { const found = idOf(value); if (found) return found; }
    return undefined;
  };
  const plugin = (id: string, path: string) => `/projects/${projectId}/api/plugins/${builtinPluginUuid(id)}${path}`;
  await api(`/api/settings/projects/${projectId}/rename`, { display_name: PROJECT, expected_display_name: "目录交互验证" });
  const opened: Record<string, string | undefined> = { goals: "CN-1" };
  for (const title of TITLES) {
    // Pages, decks and forms take titles up to 80 characters: the longest a person can write there.
    const short = title.slice(0, 80);
    const made = {
      todo: await api(plugin("todo", "/items"), { title, notes: `${LONG}。${MARKS}` }),
      pages: await api(plugin("pages", "/pages"), { title: short, markdown: `# ${title}\n\n${LONG}。${MIXED}。${MARKS}\n\n- ${MARKS}\n- ${MIXED}` }),
      issues: await api(plugin("issues", "/create"), { title, description: `${LONG}。${MARKS}`, type: "feature" }),
      ppt: await api(plugin("ppt", "/ppt"), { title: short }),
      form: await api(plugin("form", "/forms"), { title: short }),
      workflows: await api(plugin("workflows", "/workflows"), { title, ...(options.runnableWorkflow && !opened.workflows
        ? { steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: `${LONG}。${MARKS}`, uses: [] }, { step_id: "step-look1", type: "review", uses: [{ step: "step-write", path: "text" }] }] } : {}) }),
    };
    for (const [id, reply] of Object.entries(made)) opened[id] ??= idOf(reply);
  }
  return opened;
}
