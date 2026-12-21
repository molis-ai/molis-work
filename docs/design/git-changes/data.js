// 全部是编的数据：一个小店网站的仓库。代码和提交说明不随界面语言翻译，和产品一致。
const lines = (...parts) => parts.flat().join("\n") + "\n";
const hours = (close, extra = []) => lines(
  "import { readSite } from \"../lib/site.js\";", "", "/** 一周的营业时间，从周一开始。 */", "export const WEEK = [",
  "  { day: \"周一\", open: \"08:00\", close: \"21:00\" },", "  { day: \"周二\", open: \"08:00\", close: \"21:00\" },", "  { day: \"周三\", open: \"08:00\", close: \"21:00\" },", "  { day: \"周四\", open: \"08:00\", close: \"21:00\" },",
  close, "];", "", "const HOLIDAYS = new Set([\"2027-01-01\", \"2027-02-06\", \"2027-02-07\"]);", "", "export function isHoliday(date) {", "  return HOLIDAYS.has(date.toISOString().slice(0, 10));", "}", "",
  "export function today(date = new Date()) {", "  const index = (date.getDay() + 6) % 7;", "  return isHoliday(date) ? null : WEEK[index];", "}", "", "/** 页头那一行：今天开到几点。 */", "export function headline(date = new Date()) {",
  "  const row = today(date);", extra.length ? extra : ["  if (!row) return \"今天休息\";", "  return `今天开到 ${row.close}`;"], "}", "", "export function render(root) {", "  const site = readSite();", "  root.querySelector(\"[data-hours]\").textContent = headline();",
  "  root.querySelector(\"[data-phone]\").textContent = site.phone;", "}");
const panel = (pick, label) => lines("import { useState } from \"react\";", "import { Field } from \"./Field.js\";", "", "export function OrderPanel({ items, onSubmit }) {", "  const [note, setNote] = useState(\"\");", pick, "  return (", "    <form className=\"order\" onSubmit={() => onSubmit({ note, pickup })}>",
  "      {items.map(item => <Field key={item.id} item={item} />)}", "      <textarea value={note} onChange={event => setNote(event.target.value)} />", label, "    </form>", "  );", "}");
const menu = price => lines("export const MENU = [", "  { name: \"美式\", price: 22 },", price, "  { name: \"手冲\", price: 38 },", "];");

export const FOLDER = "shop-site", REMOTE = "origin/main";
const f = (id, path, side, st, before, after, more = {}) => ({ id, path, side, st, before, after, ...more });
export const FILES = [
  f("f1", "src/pages/menu.ts", "staged", "M", menu("  { name: \"拿铁\", price: 28 },"), menu(["  { name: \"拿铁\", price: 30 },", "  { name: \"燕麦拿铁\", price: 34 },"].join("\n"))),
  f("f2", "src/pages/pickup.ts", "staged", "A", "", lines("/** 外带窗口：排队的人在窗外。 */", "export const PICKUP = { side: \"东侧橱窗\", distance: 3 };", "", "export function pickupLine() {", "  return `外带请到${PICKUP.side}`;", "}")),
  f("f3", "src/pages/hours.ts", "changes", "M", hours(["  { day: \"周五\", open: \"08:00\", close: \"21:00\" },", "  { day: \"周六\", open: \"09:00\", close: \"21:00\" },", "  { day: \"周日\", open: \"09:00\", close: \"21:00\" },"].join("\n")),
    hours(["  { day: \"周五\", open: \"08:00\", close: \"22:00\" },", "  { day: \"周六\", open: \"09:00\", close: \"22:00\" },", "  { day: \"周日\", open: \"09:00\", close: \"21:00\" },"].join("\n"), ["  if (!row) return \"今天休息，明天见\";", "  return `今天 ${row.open}–${row.close}`;"])),
  f("f4", "src/components/OrderPanel.tsx", "changes", "M", panel("  const pickup = false;", "      <button>下单</button>"), panel("  const [pickup, setPickup] = useState(false);", "      <label><input type=\"checkbox\" checked={pickup} onChange={() => setPickup(!pickup)} />外带</label>\n      <button>{pickup ? \"下单，到窗口取\" : \"下单\"}</button>")),
  f("f5", "src/lib/opening.ts", "changes", "R", lines("export const toMinutes = text => {", "  const [h, m] = text.split(\":\").map(Number);", "  return h * 60 + m;", "};"), lines("export const toMinutes = text => {", "  const [h, m] = text.split(\":\").map(Number);", "  return h * 60 + (m || 0);", "};"), { from: "src/lib/time.ts" }),
  f("f6", "docs/旧菜单.md", "changes", "D", lines("# 旧菜单", "", "- 美式 20", "- 拿铁 26"), ""),
  f("f7", "public/hero.png", "changes", "B", "", ""),
];

/* 合并冲突：文件正文就是带标记的文本，和产品存的一样。 */
const site = lines("{", "  \"name\": \"街角咖啡\",", "<<<<<<< main", "  \"phone\": \"021-5555 0102\",", "=======", "  \"phone\": \"021-5555 0199\",", ">>>>>>> feature/pickup", "  \"city\": \"上海\"", "}");
const merged = lines("import { money } from \"../lib/money.js\";", "", "/** 菜单：名字、价格、能不能外带。 */", "export const MENU = [", "  { name: \"美式\", price: 22, pickup: true },",
  "<<<<<<< main", "  { name: \"拿铁\", price: 30, pickup: true },", "  { name: \"燕麦拿铁\", price: 34, pickup: true },", "=======", "  { name: \"拿铁\", price: 28, pickup: true, cup: \"纸杯\" },", ">>>>>>> feature/pickup",
  "  { name: \"手冲\", price: 38, pickup: false },", "  { name: \"热巧克力\", price: 30, pickup: true },", "  { name: \"柠檬茶\", price: 26, pickup: true },", "];", "", "export function find(name) {", "  return MENU.find(item => item.name === name);", "}", "", "export function line(item) {",
  "<<<<<<< main", "  return `${item.name} ${money(item.price)}`;", "=======", "  return item.pickup ? `${item.name} · 可外带` : item.name;", ">>>>>>> feature/pickup", "}", "", "export function render(root) {", "  const list = root.querySelector(\"[data-menu]\");", "  list.replaceChildren(...MENU.map(item => {", "    const row = document.createElement(\"li\");",
  "    row.textContent = line(item);", "    return row;", "  }));", "<<<<<<< main", "  root.querySelector(\"[data-updated]\").textContent = \"12 月 18 日更新\";", "=======", "  root.querySelector(\"[data-pickup]\").hidden = false;", ">>>>>>> feature/pickup", "}");
export const CONFLICTS = [f("c1", "src/pages/menu.ts", "conflicts", "C", "", merged), f("c2", "src/config/site.json", "conflicts", "C", "", site)];
export const SIDES = { ours: "main", theirs: "feature/pickup" };

export const BRANCHES = ["main", "feature/pickup", "feature/new-hours", "fix/phone-number"];
export const LOG = [
  { id: "l1", op: "commit", s: "done", what: "9c41e07 · 菜单分成热的和冰的", when: "10:42" },
  { id: "l2", op: "stage", s: "done", what: "src/pages/menu.ts", when: "10:40", keep: true },
  { id: "l3", op: "push", s: "failed", what: "", when: "10:21" },
  { id: "l4", op: "pull", s: "done", what: "origin/main → main", when: "10:20" },
  { id: "l5", op: "stage", s: "denied", what: "public/robots.txt", when: "12-19", keep: true },
  { id: "l6", op: "branch", s: "done", what: "feature/pickup", when: "12-18" },
];
