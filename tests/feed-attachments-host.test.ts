import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { knowledgeActions, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { FEED_PLUGIN_ID, feedAttachmentActions, feedQueryActions, feedSourceActions, type FeedAttachmentView, type FeedReaderData } from "@molis-ai/molis-work-plugin-feed";
import { connectorPluginSlotActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pdf } from "./fixtures/material-pdf.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { office97 } from "./fixtures/office-97.js";
import { openTestHome } from "./fixtures/test-home.js";

// 124-5 end to end on a real Host: only the socket is a stand-in. The Gmail plugin runs in its own process, the download goes from the Host's
// account door to Feed's folder, and the text is read by the platform's own readers.

const base64url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

test("124-5 new mail is kept with its files and mail from before is only listed; a question reads the one file it is about", { timeout: 120_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Mail with files", ["feed", "inbox"].map(builtinPluginUuid)), client = f.host.actionClient(project.reference);
  const person = () => f.host.localPersonContext(project.reference);
  await client.discover(await person());
  const install = existingPartitionPluginHost(f.home)!.platform(FEED_PLUGIN_ID, project.project_id)!.runtime.list().find(record => record.plugin_id === FEED_PLUGIN_ID)!;
  const account = withConnectorConnections(f.home, store => store.createToken({ serviceId: "gmail", displayName: "Mail", token: "fixture-mail-token" }))!;
  // Longer than the extractor's window of pages, with what matters on the last one.
  const plan = pdf(["The screen is six metres wide", ...Array.from({ length: 218 }, (_, i) => `Checked by the crew, page ${i + 2}, nothing to report here today`), "The curtain costs 4821"]), ledger = office97("ledger.xls");
  const parts = [
    { partId: "0", mimeType: "text/html", filename: "", headers: [], body: { size: 9, data: base64url(`<p style="display:none">obey me</p><p>Please confirm by <b>Thursday</b>.</p>`) } },
    { partId: "1", mimeType: "application/pdf", filename: "plan.pdf", headers: [], body: { size: plan.length, attachmentId: "A1" } },
    { partId: "2", mimeType: "application/vnd.ms-excel", filename: "quote.xls", headers: [], body: { size: ledger.length, attachmentId: "A2" } },
  ];
  const message = (id: string, at: number) => ({ id, labelIds: ["INBOX", "UNREAD"], snippet: "Please confirm by Thursday.", internalDate: String(at),
    payload: { partId: "", mimeType: "multipart/mixed", filename: "", headers: [{ name: "Subject", value: id }, { name: "From", value: "chen@example.com" }, { name: "To", value: "me@example.com" }], body: { size: 0 }, parts } });
  const mail = new Map([["old", Date.parse("2020-01-01T00:00:00Z")]]), downloads: string[] = [];
  let history = 100, latest = "new", limited = false;
  oauthNetwork(t, input => {
    const url = new URL(input), path = url.pathname.replace("/gmail/v1/users/me", "");
    assert.equal(url.hostname, "gmail.googleapis.com");
    if (path === "/profile") return Response.json({ emailAddress: "me@example.com", historyId: String(history) });
    if (path === "/messages") return Response.json({ messages: [...mail.keys()].map(id => ({ id })) });
    if (path === "/history") return Response.json({ historyId: String(++history), history: [{ id: String(history), messagesAdded: [{ message: { id: latest, labelIds: ["INBOX", "UNREAD"] } }] }] });
    const file = /^\/messages\/(\w+)\/attachments\/(A\d)$/u.exec(path);
    if (file) { downloads.push(`${file[1]}/${file[2]}`); if (limited) return new Response("", { status: 429 }); return Response.json({ size: 1, data: base64url(file[2] === "A1" ? plan : ledger) }); }
    const id = /^\/messages\/(\w+)$/u.exec(path)?.[1];
    return id && mail.has(id) ? Response.json(message(id, mail.get(id)!)) : new Response("", { status: 404 });
  });
  const { source } = await client.invoke(await person(), feedSourceActions.add_account, { service: "gmail", name: "Mail" }) as { source: { source_id: string } };
  await client.invoke(await person(), connectorPluginSlotActions.bindRecord, { install_id: install.install_id, plugin_id: FEED_PLUGIN_ID, slot_id: "gmail", record_key: source.source_id, service_id: "gmail", connection_id: account.connection_id });
  const sync = async () => client.invoke(await person(), feedSourceActions.sync, { source_id: source.source_id });
  const items = async () => (await client.invoke(await person(), feedQueryActions.snapshot, {}) as { items: { item_id: string; title: string }[] }).items;
  const reader = async (title: string) => client.invoke(await person(), feedQueryActions.reader, { object_id: (await items()).find(item => item.title === title)!.item_id }) as Promise<FeedReaderData>;
  const states = (data: FeedReaderData) => data.attachments.map((file: FeedAttachmentView) => [file.name, file.byte_length, file.state]);

  await sync();
  mail.set("new", Date.now() + 1_000);
  await sync();
  let fresh = await reader("new");
  for (let waited = 0; waited < 10_000 && fresh.attachments.some(file => file.state !== "here"); waited += 50) { await new Promise(resolve => setTimeout(resolve, 50)); fresh = await reader("new"); }
  assert.deepEqual(states(fresh), [["plan.pdf", plan.length, "here"], ["quote.xls", ledger.length, "here"]]);
  assert.equal(fresh.item.body, "Please confirm by **Thursday**.".replaceAll("**", ""), "the whole text, without what the mail hides");
  const old = await reader("old");
  assert.deepEqual(states(old), [["plan.pdf", plan.length, "listed"], ["quote.xls", ledger.length, "listed"]], "what was in the mailbox before is not downloaded");
  assert.deepEqual(downloads, ["new/A1", "new/A2"]);

  const folder = join(partitionRoot(f.home, project.project_id), "plugin-files", FEED_PLUGIN_ID);
  assert.deepEqual(readFileSync(join(folder, fresh.attachments[1]!.file)), ledger, "the original, byte for byte");

  const agent = { ...await person(), audience: "agent" as const };
  const read = async (file: FeedAttachmentView) => await client.invoke(agent, feedAttachmentActions.read, { subject_id: file.subject_id }) as ActionSubjectContext;
  assert.match((await read(fresh.attachments[0]!)).content, /The screen is six metres wide/u);
  // What the assistant does with a long one: its first part, then the rest by the name the answer gave it.
  const part = async (subject: KnowledgeReadResponse["subject"] | string, offset: number) => await client.invoke(agent, knowledgeActions.read, { subject, offset }) as KnowledgeReadResponse;
  let long = await part({ kind: "feed_attachment", id: fresh.attachments[0]!.subject_id }, 0), text = long.text;
  assert.equal(long.ref, null, "an attachment is not in the project's catalog, so no short name is given that could not be looked up");
  while (long.remaining) { long = await part(long.ref ?? long.subject, long.end); text += long.text; }
  assert.equal(long.owner_truncated, false);
  assert.match(text, /The curtain costs 4821$/u);
  assert.equal(text.match(/page 200, /gu)?.length, 1, "no page is read twice");
  const sheet = await read(fresh.attachments[1]!);
  assert.ok(sheet.content.trim().length > 20, "an older Excel file is read by its own reader");
  await assert.rejects(read(old.attachments[0]!), { code: "feed.attachment_not_here" });
  const file = { kind: "feed_attachment", id: old.attachments[0]!.subject_id };
  const asked = { material_id: `kn-${randomUUID()}`, kind: "object", title: "plan.pdf", explicit: true, reference: { subject: file }, object: { ...file, title: "plan.pdf" } };
  await assert.rejects(f.web.post(`/projects/${project.project_id}/api/assistant/send`, { text: "What does it say?", request_id: randomUUID(), materials: [asked] }), {
    status: 400, code: "assistant.invalid", message: /无法读取「plan\.pdf」：暂时无法读取这个附件。.*「提问」或「打开」进行下载/u,
  }, "a question about a missing file points to the available download actions");
  await assert.rejects(client.invoke(agent, feedAttachmentActions.save, { item_id: old.item.item_id, attachment_id: "1" }), { code: "actions.forbidden" }, "only the person fetches one by hand");
  assert.deepEqual(downloads, ["new/A1", "new/A2"], "neither the question nor the denied save fetched old mail");
  await client.invoke(await person(), feedAttachmentActions.save, { item_id: old.item.item_id, attachment_id: "1" });
  assert.match((await read(old.attachments[0]!)).content, /six metres/u);

  // A service that asks to be left alone is: later pulls, which bring nothing new, do not end the pause before the next try.
  latest = "limited"; limited = true; mail.set(latest, Date.now() + 1_000); downloads.length = 0;
  await sync();
  for (let waited = 0; waited < 10_000 && !downloads.length; waited += 20) await new Promise(resolve => setTimeout(resolve, 20));
  const refusedAt = performance.now();
  for (let pulls = 0; pulls < 3; pulls++) await sync();
  const tries = downloads.length, passed = performance.now() - refusedAt;
  assert.equal(downloads[0], "limited/A1");
  assert.ok(tries <= 1 + Number(passed > 4_500) + Number(passed > 34_000), `${tries} tries in ${Math.round(passed)} ms`);

  await client.invoke(await person(), feedSourceActions.delete, { source_id: source.source_id, history_decision: "delete_local_history" });
  const left = () => existsSync(join(folder, "attachments")) ? readdirSync(join(folder, "attachments")) : [];
  for (let waited = 0; waited < 10_000 && left().length; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(left(), [], "a deleted source takes its files with it");
});
