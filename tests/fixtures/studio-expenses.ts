import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StudioPlanContent } from "@molis-ai/molis-work-plugin-studio";
import { packageManifest } from "./code-package.js";

/** What a creation assistant would propose for somebody's monthly expenses, and the plugin its team would write: a page over a partition database. */
export const expensesPlan: StudioPlanContent = {
  steps: [
    { now: "翻邮件、相册找发票", then: "看到就拖进来", who: "person" },
    { now: "照着填日子、钱数、类别", then: "它来认，认不清的问你", who: "plugin" },
    { now: "一趟出差的归在一起", then: "照日子自己归好", who: "plugin" },
    { now: "加总，填报销单", then: "点一下就好", who: "plugin" },
    { now: "发给财务", then: "还是你来发", who: "person" },
  ],
  options: [
    { title: "按出差归好", why: "一趟花了多少，一眼看到。", sketch: "<b style='font-size:20px'>¥2,956</b><p style='color:var(--muted);margin:2px 0 10px'>11 月</p><div style='display:flex;justify-content:space-between;font-weight:600'><span>上海 3 天</span><span>¥2,796</span></div><div style='color:var(--muted)'>高铁 · 酒店 · 打车</div><div style='display:flex;justify-content:space-between;font-weight:600;margin-top:8px'><span>平时</span><span>¥160</span></div>" },
    { title: "一个月一张清单", why: "和你现在那张表最像。", sketch: "<table style='width:100%;border-spacing:0 6px'><tr><td>11/10</td><td>高铁</td><td align=right>¥553</td></tr><tr><td>11/10</td><td>酒店</td><td align=right>¥1,280</td></tr><tr><td>11/11</td><td>请客</td><td align=right>¥326</td></tr></table>" },
    { title: "只收着，月底给结果", why: "平时不用看，扔进来就行。" },
  ],
  pages: [], rules: [],
  uses: [
    { permission: "model:invoke", reason: "认票上的钱数和日子", without: "没有模型时，钱数和日子要自己填" },
    { permission: "notifications:write", reason: "25 号前提醒你" },
    { permission: "storage:private", reason: "收好每一笔" },
  ],
};

const TABLE = "CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY, name TEXT NOT NULL, day TEXT NOT NULL, amount REAL NOT NULL)";

const SOURCE = `
export default {
  start(context) {
    const db = context.services.database;
    return { views: [{ descriptor: __VIEW__ }], actions: [
      { capability_id: "expenses.list", version: 1, handle: () => db.all("SELECT id, name, day, amount FROM expenses ORDER BY day, id").map(row => ({ id: String(row.id), name: String(row.name), day: String(row.day), amount: Number(row.amount) })) },
      { capability_id: "expenses.add", version: 1, async handle(caller, input) {
        await db.transaction(tx => { tx.run("INSERT INTO expenses (name, day, amount) VALUES (?, ?, ?)", [input.name, input.day, input.amount]); });
        return { added: input.name };
      } },
    ] };
  },
};
`;

const contributionOf = (pluginUuid: string) => `${pluginUuid}.page`;
const viewOf = (pluginUuid: string) => ({ contribution_id: contributionOf(pluginUuid), kind: "primary-page", label: "报销", surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }], slots: [] });

const client = (extra: string) => `
export default function mount(host) {
  const root = host.root;
  root.innerHTML = '<div style="padding:26px 28px;font:14px/1.7 var(--font);color:var(--ink)"><div style="color:var(--muted);font-size:13px">11 月</div><b id="total" style="font-size:34px;letter-spacing:-.03em"></b>${extra}<ul id="rows" style="list-style:none;margin:16px 0;padding:0"></ul><button id="add" type="button" class="mw-btn mw-btn--sm mw-btn--secondary">记一笔打车</button></div>';
  const draw = async () => {
    const rows = await host.invokeAction({ capability_id: "expenses.list" }, {});
    root.querySelector("#total").textContent = "¥" + rows.reduce((sum, row) => sum + row.amount, 0);
    root.querySelector("#rows").replaceChildren(...rows.map(row => {
      const line = document.createElement("li");
      line.style.cssText = "display:flex;justify-content:space-between;padding:4px 0";
      line.append(Object.assign(document.createElement("span"), { textContent: row.name + "　" + row.day }), Object.assign(document.createElement("span"), { textContent: "¥" + row.amount }));
      return line;
    }));
  };
  root.querySelector("#add").addEventListener("click", async () => { await host.invokeAction({ capability_id: "expenses.add" }, { name: "打车", day: "11/28", amount: 31 }); await draw(); });
  return draw();
}
`;

export function expensesManifest(pluginUuid: string) {
  const common = { scope: "project", audiences: ["user", "agent"], subject_kinds: [] } as const;
  const base = packageManifest("studio-author", { pluginId: pluginUuid });
  return {
    ...base, name: "报销", summary: "把每月的报销理清楚",
    permissions: [
      { permission: "storage:private", reason: "收好每一笔" },
      { permission: "expenses:read", reason: "读你记的账" },
      { permission: "expenses:write", reason: "记下新的一笔" },
    ],
    ui: { ...base.ui, contributions: [contributionOf(pluginUuid)], views: [{ view_id: "page", slot: "stage", title: "报销" }] },
    databases: { partition: { version: 1, schema: TABLE, read_permission: "expenses:read", write_permission: "expenses:write" } },
    actions: [
      { capability_id: "expenses.list", operation: "query", action: { ...common, permissions: ["expenses:read"], local_id: "expenses.list", title: "看报销明细", description: "List the expenses.", kind: "query", effect: "read",
        input_schema: { type: "object", properties: {} }, output_schema: { type: "array", items: { type: "object" } } } },
      { capability_id: "expenses.add", operation: "command", action: { ...common, permissions: ["expenses:write"], local_id: "expenses.add", title: "记一笔", description: "Add an expense.", kind: "operation", effect: "local_write",
        input_schema: { type: "object", properties: { name: { type: "string" }, day: { type: "string" }, amount: { type: "number" } }, required: ["name", "day", "amount"] }, output_schema: { type: "object", properties: { added: { type: "string" } }, required: ["added"] } } },
    ],
  };
}

/** Writes the plugin into a draft's folder, as its team would. `extra` is one more piece of its page, for a second version. */
export async function writeExpenses(folder: string, pluginUuid: string, extra = ""): Promise<void> {
  await rm(join(folder, "locales"), { recursive: true, force: true });
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(join(folder, "manifest.json"), JSON.stringify(expensesManifest(pluginUuid), null, 2));
  await writeFile(join(folder, "src/index.ts"), SOURCE.replace("__VIEW__", JSON.stringify(viewOf(pluginUuid))));
  await writeFile(join(folder, "src/client.ts"), client(extra));
}
