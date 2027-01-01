import assert from "node:assert/strict";
import test from "node:test";

// 「答卷另存一张新表」 on the form's page. What the plugin and the table do with the request is in `form-table.test.ts`.

test("a new table that was made and not filled is asked for again as it was first asked for, whatever the form is called by then", async t => {
  const page = { sel: { id: "f1", title: "周报" } }, sent: Record<string, unknown>[] = [], parts = new Map<string, Record<string, unknown>>();
  const part = (selector: string) => {
    if (!parts.has(selector)) parts.set(selector, {
      value: "", addEventListener() {}, closest: () => ({}), replaceChildren() {},
      setAttribute(name: string, value: string) { parts.get(selector)![name] = value; },
    });
    return parts.get(selector)!;
  };
  let refuse: number | undefined = 502;
  const before = { t: globalThis.t, Option: globalThis.Option };
  Object.assign(globalThis, { t: { text: (key: string) => key }, Option: class { constructor(readonly text: string, readonly value: string) {} } });
  t.after(() => Object.assign(globalThis, before));
  const { createTableLink } = await import("../plugins/native/form/src/browser/table.js");
  const link = createTableLink({ sel: page.sel, one: part, host: { scope: {} }, request: async (method: string, _path: string, body: Record<string, unknown>) => {
    if (method === "GET") return { link: null, waiting: 0, tables: [], stations: [{ provider_id: "tables", title: "Tables" }] };
    sent.push(body);
    if (refuse) throw Object.assign(new Error("not filled"), { status: refuse });
    return { table: { provider_id: "tables", item_id: "t1", title: String(body.title) }, kind: "dataset", added: 1 };
  } } as never);
  await link.load(1);
  await assert.rejects(link.make(), /not filled/u);
  page.sel.title = "改了名";
  await assert.rejects(link.make(), /not filled/u);
  assert.deepEqual([sent[1], String(sent[0]!.title).startsWith("周报")], [sent[0], true], "the half-made table is found again");
  // The table is gone: the next press asks for another, by the name the form has now.
  refuse = 404;
  await assert.rejects(link.make(), /not filled/u);
  await assert.rejects(link.make(), /not filled/u);
  assert.ok(sent[3]!.request_id !== sent[0]!.request_id && String(sent[3]!.title).startsWith("改了名"));
  // Another form's replies may still be loading or unavailable. Its actions cannot reuse this form's target.
  const writes = sent.length;
  page.sel.id = "f2";
  link.reset();
  await link.make();
  await link.fill();
  assert.equal(sent.length, writes);
  assert.equal(part("[data-form-table]").hidden, true);
  assert.equal(part("[data-form-table-toggle]").hidden, true);
  assert.equal(part("[data-form-table-toggle]")["aria-expanded"], "false");
  assert.equal(part("[data-form-table-summary]").hidden, true);
});
