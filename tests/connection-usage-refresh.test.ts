import assert from "node:assert/strict";
import test from "node:test";
import { chinesePagePacks, installPageClientText } from "./fixtures/page-text-packs.js";
import { createConnectionPage } from "../apps/workbench/src/browser/settings/connectors/page.js";

test("ASC-74 switching accounts refreshes just this service, even while another service is still reading its uses", async t => {
  t.after(installPageClientText("zh", chinesePagePacks()));
  const prior = Object.getOwnPropertyDescriptor(globalThis, "molisWorkRequest");
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "molisWorkRequest", prior);
    else Reflect.deleteProperty(globalThis, "molisWorkRequest");
  });
  const reads: { path: string; reply: (title: string) => void }[] = [];
  Object.defineProperty(globalThis, "molisWorkRequest", { configurable: true, value: (path: string) =>
    new Promise(resolve => reads.push({ path, reply: title => resolve({ usages: [{ title }] }) })) });
  function service(...ids: string[]) {
    const rows = ids.map(connectionUsages => ({ dataset: { connectionUsages, loaded: undefined as string | undefined }, textContent: "" }));
    const item = { querySelectorAll: (selector: string) => selector.includes(":not") ? rows.filter(row => !row.dataset.loaded) : rows };
    return { item: item as unknown as HTMLElement, titles: () => rows.map(row => row.textContent) };
  }
  const page = createConnectionPage({ querySelectorAll: () => [] } as unknown as HTMLElement,
    { address: () => new URL("http://localhost/settings/connections"), replace() {} }, () => {});
  const notes = service("notes"), mail = service("work", "home");
  page.loadUsages(notes.item);
  page.loadUsages(mail.item);
  page.rereadUsages(mail.item);
  assert.deepEqual(reads.map(read => read.path), ["notes", "work", "home", "work", "home"]
    .map(id => "/api/settings/connectors/connections/" + id + "/usages"));
  reads[3]!.reply("个人订阅");
  reads[4]!.reply("项目通知");
  reads[0]!.reply("项目资料");
  reads[1]!.reply("项目通知");
  reads[2]!.reply("个人订阅");
  await new Promise<void>(resolve => setImmediate(resolve));
  page.loadUsages(notes.item);
  assert.deepEqual(mail.titles(), ["个人订阅", "项目通知"]);
  assert.deepEqual(notes.titles(), ["项目资料"]);
  assert.equal(reads.length, 5);
});
