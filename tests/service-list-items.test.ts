import assert from "node:assert/strict";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import { services } from "../plugins/official-integrations/catalog/dist/service-actions.js";

const PARTS = "it reads one thing, and the list is that thing's own parts";

/**
 * Reads that hand back a list of objects without `result_items`, and why. A workflow that does its steps for each item remembers an item
 * by its id, so an id that two items can share skips work, and one that changes does it twice. A new read declares its items or is added
 * here with its reason.
 */
const UNDECLARED: Readonly<Record<string, string>> = {
  "outlook.message.search": "the id changes when the message is moved to another folder, and Graph's immutable id fails with $search",
  "outlook.thread.read": "the id changes when the message is moved to another folder, and no call here asks Graph for its immutable ids",
  "zoom.meeting.list": "each occurrence of a recurring meeting has the same id, and the uuid changes once a meeting has ended",
  "github.pull.discussion": "threads, comments and reviews are three lists side by side, and none of them is the main one",
  "asana.task.read": PARTS, "bitbucket.pull.read": PARTS, "clickup.task.read": PARTS, "github.check.read": PARTS, "github.issue.read": PARTS,
  "github.pull.read": PARTS, "gitlab.issue.read": PARTS, "intercom.conversation.read": PARTS, "jira.task.read": PARTS, "linear.task.read": PARTS,
  "monday.task.read": PARTS, "vercel.deployment.read": PARTS,
  ...Object.fromEntries([...["checks", "issue", "notification", "pull", "pulls", "release"].map(one => `github.${one}`), "feishu.chat", "feishu.message", "gmail.thread", "google-calendar.change", "google-calendar.event", "lark.chat", "lark.message", "outlook.conversation", "slack.channel", "slack.thread", "slack.message"].map(one => [`${one}.context`, "it reads one thing as text, and the list is what it is attached to"])),
};

interface Field { readonly type?: unknown; readonly required?: readonly string[]; readonly items?: Field; readonly properties?: Readonly<Record<string, Field>> }
const holdsObjects = (field: Field) => field.type === "array" && field.items?.type === "object";

test("each service read a workflow can use that answers with a list says what tells its items apart, or is named here with the reason", () => {
  const lists = registration.flatMap(({ manifest }) => manifest.actions ?? []).filter(({ operation, action }) => operation === "query"
    && action.audiences.includes("workflow") && Object.values((action.output_schema as Field | undefined)?.properties ?? {}).some(holdsObjects));
  assert.ok(lists.some(({ action }) => action.result_items), "the sweep reads the service Manifests");
  assert.deepEqual(lists.filter(({ action }) => !action.result_items).map(({ capability_id }) => capability_id).sort(), Object.keys(UNDECLARED).sort());
});

test("what tells the items of a service's list apart is in every item it answers with", () => {
  const loose = registration.flatMap(({ manifest }) => manifest.actions ?? []).flatMap(({ capability_id, action: { result_items: items, output_schema } }) => !items ? [] : [items.id].flat().filter(path => {
    let at: Field | undefined = items.list.split(".").reduce<Field | undefined>((field, name) => field?.properties?.[name], output_schema as Field)?.items;
    for (const name of path.split(".")) { if (!at?.required?.includes(name)) return true; at = at.properties?.[name]; }
    return at?.type !== "string" && at?.type !== "integer";
  }).map(path => `${capability_id} ${path}`));
  assert.deepEqual(loose, []);
});

/** Reads one page as the service answers it; a function answers by the address asked for. `at` is the position the page before gave. */
async function read(id: string, input: object, answer: unknown, at: string | null = null, hasNext = false) {
  const action = [...services.values()].flatMap(service => service.actions).find(({ definition }) => definition.capability_id === id)!;
  const account = { cursor: { read: () => at, next: (value: string) => value }, request: async (path: string) => ({ status: 200, headers: {}, body: JSON.stringify(typeof answer === "function" ? answer(path) : answer), hasNext }) };
  return await action.handler.handle({ account } as unknown as ActionExecutionContext, input) as { items: Record<string, unknown>[]; next_cursor: string | null; more?: boolean };
}
const rows = (count: number) => Array.from({ length: count }, (_, at) => ({ Id: `r${at}` }));

test("a service's list that stops at the service's own limit says there is more, and one read to its end does not", async () => {
  const github = (total_count: number, incomplete_results = false) => ({ total_count, incomplete_results, items: [] });
  const slack = (total: number) => ({ ok: true, messages: { matches: [], paging: { pages: Math.ceil(total / 100), total } } });
  const box = (offset: number, total_count: number) => ({ entries: [], offset, total_count, limit: 30 });
  const hubspot = (total: number, after?: string) => ({ total, results: [], ...(after && { paging: { next: { after } } }) });
  const drive = (incompleteSearch: boolean) => ({ files: [], incompleteSearch });
  const notion = (type?: string) => ({ results: [], has_more: false, next_cursor: null, ...(type && { request_status: { type } }) });
  // The last page each service gives: whether it is the end of the list, the position it was read from and what the service answered.
  const last: [string, object, whole: boolean, at: string | null, answer: unknown][] = [
    ...["github.issue.search", "github.pull.search"].flatMap(id => [[id, { query: "a" }, false, "=40", github(1001)], [id, { query: "a" }, true, "=40", github(1000)],
      [id, { query: "a" }, false, null, github(3, true)]] as typeof last),
    ["slack.message.search", { query: "a" }, false, "100", slack(10_001)], ["slack.message.search", { query: "a" }, true, "100", slack(10_000)],
    ["box.file.search", { query: "a" }, false, "9990", box(9990, 10_021)], ["box.file.search", { query: "a" }, true, "9990", box(9990, 10_020)],
    ...["contact", "company", "deal"].flatMap(object => [[`hubspot.${object}.search`, { query: "a" }, false, "9990", hubspot(10_001, "10000")],
      [`hubspot.${object}.search`, { query: "a" }, false, "9990", hubspot(10_000, "10000")], [`hubspot.${object}.search`, { query: "a" }, true, "9990", hubspot(10_000)]] as typeof last),
    ["salesforce.record.search", { query: "a", object: "Account" }, false, "2000", { searchRecords: rows(51) }],
    ["salesforce.record.search", { query: "a", object: "Account" }, false, "1950", { searchRecords: rows(50) }],
    ["salesforce.record.search", { query: "a", object: "Account" }, false, "200", { searchRecords: rows(50) }],
    ["salesforce.record.search", { query: "a", object: "Account" }, true, "200", { searchRecords: rows(49) }],
    ["google-drive.file.search", { query: "a" }, false, null, drive(true)], ["google-drive.file.search", { query: "a" }, true, null, drive(false)],
    ["notion.data-source.query", { data_source_id: "d" }, false, "p", notion("incomplete")], ["notion.data-source.query", { data_source_id: "d" }, true, "p", notion()],
  ];
  for (const [id, input, whole, at, answer] of last) {
    const page = await read(id, input, answer, at);
    assert.deepEqual([page.next_cursor, page.more], [null, !whole], `${id} from ${at}: ${JSON.stringify(answer).slice(0, 80)}`);
  }
});

test("a search cut short on an earlier page still says so on its last", async () => {
  const github = (incomplete_results: boolean) => ({ total_count: 30, incomplete_results, items: [] });
  const drive = (incompleteSearch: boolean, goes: boolean) => ({ files: [], incompleteSearch, ...(goes && { nextPageToken: "2" }) });
  const pages: Record<string, (cut: boolean, goes: boolean) => unknown> = { "github.issue.search": github, "google-drive.file.search": drive };
  for (const [id, page] of Object.entries(pages)) for (const cut of [true, false]) {
    const first = await read(id, { query: "a" }, page(cut, true), null, true);
    assert.ok(first.next_cursor && first.more, id);
    const last = await read(id, { query: "a" }, page(false, false), first.next_cursor);
    assert.deepEqual([last.next_cursor, last.more], [null, cut], id);
  }
});

test("a Zoom caption or timeline file, which has no id or status, is listed with the others and told apart by its type and start", async () => {
  const start = "2026-12-01T08:00:00Z", again = "2026-12-01T09:00:00Z";
  const { items } = await read("zoom.recording.list", { meetingId: 1 }, { recording_files: [
    { id: "f1", file_type: "MP4", recording_start: start, status: "completed", download_url: "https://example.org/private" },
    { file_type: "TIMELINE", recording_start: start, download_url: "https://example.org/private" },
    { file_type: "CC", recording_start: start }, { file_type: "CC", recording_start: again },
    { id: "", file_type: "", recording_start: again, status: "processing" }, { file_type: "MP4", recording_start: again }, {},
  ] });
  assert.deepEqual(items, [
    { key: "f1", id: "f1", file_type: "MP4", recording_start: start, status: "completed" },
    { key: `TIMELINE ${start}`, file_type: "TIMELINE", recording_start: start },
    { key: `CC ${start}`, file_type: "CC", recording_start: start }, { key: `CC ${again}`, file_type: "CC", recording_start: again },
    // Not told apart by a key that would change once Zoom gives an id: a workflow counts these as not known, and does them later.
    { key: "", recording_start: again, status: "processing" }, { key: "", file_type: "MP4", recording_start: again }, { key: "" },
  ]);
});

test("an Asana search gives each task once where many were created at the same moment, and says so when it cannot reach them all", async () => {
  const at = (second: number) => new Date(Date.UTC(2026, 11, 1) - second * 1000).toISOString();
  const made = (count: number, second: (index: number) => number, name = "t") => Array.from({ length: count }, (_, index) => ({ gid: `${name}${index}`, name: "Task", completed: false, created_at: at(second(index)) }));
  type Task = ReturnType<typeof made>[number];
  /** Asana as its reference describes it: at most 100, newest first, created before the time asked for, those of one moment in any order. */
  const asana = (tasks: Task[], comes = (created: number, before: number) => created < before) => {
    let turn = 1;
    return (path: string) => {
      const before = new URL(path, "https://app.asana.com").searchParams.get("created_at.before");
      turn = -turn;
      return { data: tasks.filter(task => !before || comes(Date.parse(task.created_at), Date.parse(before)))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || turn * a.gid.localeCompare(b.gid)).slice(0, 100) };
    };
  };
  const all = async (answer: unknown) => {
    const gids: unknown[] = [];
    for (let position: string | null = null, pages = 1; ; pages++) {
      assert.ok(pages < 10, "it comes to an end");
      const page = await read("asana.task.search", { workspace: "1", query: "a" }, answer, position);
      gids.push(...page.items.map(({ gid }) => gid)); position = page.next_cursor;
      if (position === null) return { gids: gids.sort(), more: page.more };
    }
  };
  const sorted = (tasks: Task[]) => tasks.map(({ gid }) => gid).sort();
  const counted = async (answer: unknown) => { const { gids, more } = await all(answer); return [gids.length, new Set(gids).size, more]; };
  // Its reference does not say how finely it compares times. For stories it goes by whole seconds.
  const seconds = (created: number, before: number) => created < Math.floor(before / 1000) * 1000;
  // Tasks 95 to 104 share a moment across the end of the first page, and 190 to 219 across the end of the next.
  const shared = made(250, index => index >= 95 && index < 105 ? 95 : index >= 190 && index < 220 ? 190 : index);
  // In the second list each second holds two or three tasks, not one moment.
  for (const comes of [undefined, seconds]) for (const tasks of [shared, made(150, index => index * 0.4)]) {
    assert.deepEqual(await all(asana(tasks, comes)), { gids: sorted(tasks), more: false });
  }
  // Within one second it goes by the millisecond. Where Asana does not, that shows.
  const close = made(150, index => 0.1 + index * 0.004);
  assert.deepEqual(await all(asana(close)), { gids: sorted(close), more: false });
  assert.deepEqual(await counted(asana(close, seconds)), [100, 100, true]);
  // The end of the first page falls among four tasks of one moment, and the next page has no room for all of them: the one given waits a page more.
  const crowded = made(150, index => index < 99 ? index * 0.001 : index < 103 ? 0.1 : index);
  assert.deepEqual(await all(asana(crowded)), { gids: sorted(crowded), more: false });
  // More of one moment than a page holds: nothing asks for the rest of them. The older ones are still read, and the last page says so.
  const imported = [...made(150, () => 0), ...made(230, index => index + 1, "older")];
  assert.deepEqual(await counted(asana(imported)), [330, 330, true]);
  // It ends even if Asana took "before" to hold the time itself.
  const { more } = await all(asana(imported, (created, before) => created <= before));
  assert.equal(more, true);
});

test("an Asana task nobody gave a name is found and read like any other", async () => {
  const task = { gid: "1", name: "", completed: false }, found = { ...task, created_at: "2026-12-01T08:00:00.000Z" }, named = { ...found, gid: "2", name: "Plan" };
  const page = await read("asana.task.search", { workspace: "1", query: "a" }, { data: [found, named] });
  assert.deepEqual(page.items, [found, named]);
  const answer = (path: string) => ({ data: path.includes("/stories?") ? [] : { ...task, notes: "Plan" } });
  assert.deepEqual(await read("asana.task.read", { task: "1" }, answer), { ...task, notes: "Plan", comments: [], next_cursor: null });
});
