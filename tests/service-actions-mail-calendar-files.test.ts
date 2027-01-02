import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { completeApiOAuth, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { materialOwner } from "@molis-ai/molis-work-service-connectors/testing";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionToolReview } from "../horizontal/agent-host/dist/adapters/prologue-gateway-review.js";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { readConversationAttachment } from "@molis-ai/molis-work-service-materials";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { readOnboardingMail } from "../apps/local-host/dist/context-onboarding-sources.js";
import { connectorDefinition, connectorText } from "./fixtures/connector-text.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

async function worker(t: TestContext, serviceId: string, initialScopes?: string) {
  const { home, host, origin, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject(serviceId);
  const person = await host.localPersonContext(project.reference);
  const client = host.actionClient(project.reference);
  const catalog = await client.discover(person);
  const call = (capability_id: string, input: unknown, caller: ActionCallContext = person) => {
    const view = catalog.find(row => row.capability_id === capability_id);
    assert.ok(view?.availability.available, capability_id);
    return client.invoke(caller, { capability_id, provider_id: view.provider.provider_id }, input);
  };
  async function authorize(connectionId?: string, additionalScopes?: string[]) {
    const start = await startApiOAuth(home, { serviceId, displayName: "Work", origin,
      ...(connectionId ? { connectionId, clientId: "", additionalScopes } : { clientId: "test-app", clientSecret: "test-app-secret" }) });
    const params = new URL(start.authorization_url).searchParams;
    const scope = params.get("scope") ?? "";
    for (const name of additionalScopes ?? []) assert.ok(scope.split(" ").includes(name), name);
    await completeApiOAuth(home, { origin, state: params.get("state")!, code: "test-code" }, async url =>
      Response.json(String(url).endsWith("/token")
        ? { access_token: "test-access-" + serviceId, refresh_token: "test-refresh", expires_in: 3600, scope: connectionId ? scope : initialScopes ?? scope }
        : { id: "work", sub: "work", account_id: "work", email: "work@example.org", userPrincipalName: "work@example.org", login: "work@example.org" }));
    return start.connection_id;
  }
  const account = await authorize();
  const sent: { url: URL; method: string; body: string; type: string; argument?: string }[] = [];
  const routes = new Map<string, () => Response>();
  let reply: Response;
  oauthNetwork(t, (url, init) => {
    const target = new URL(url);
    sent.push({ url: target, method: init.method, body: init.body, type: init.headers["content-type"]!, argument: init.headers["dropbox-api-arg"] });
    assert.equal(init.headers.authorization, "Bearer test-access-" + serviceId);
    return routes.get(target.pathname)?.() ?? reply;
  });
  function answer(data: unknown, status = 200) { reply = data instanceof Response ? data : Response.json(data, { status }); }
  async function grant(...scopes: string[]) {
    const calls = sent.length;
    assert.equal(await authorize(account, scopes), account);
    assert.equal(sent.length, calls);
  }
  async function write(id: string, target: string, input: object, receipt: object, method = "POST", body = input) {
    answer(receipt, 201);
    const before = sent.length;
    const result = await call(id, { account, ...input });
    assert.equal(sent.length, before + 1);
    const request = sent[before]!;
    assert.equal(request.url.href, target);
    assert.equal(request.method, method);
    assert.deepEqual(JSON.parse(request.body), body);
    return result;
  }
  async function importFile(filename: string, original: string) {
    const { version_uuid } = await call("artifacts.import.file", { source: "file", filename,
      original_file: { filename, mime: "application/octet-stream", data_base64: Buffer.from(original).toString("base64") } }) as { version_uuid: string };
    return { version_uuid };
  }
  return { home, host, project, person, catalog, owner: materialOwner(person), call, sent, routes, answer, grant, write, importFile };
}

test("Gmail searches by the original query and reads a multipart thread without attachments", async t => {
  const { home, call, answer, sent, importFile, grant } = await worker(t, "gmail");
  const token = withConnectorConnections(home, store => store.createToken({ serviceId: "gmail", displayName: "Other", token: "other-test-token" }));
  const query = 'from:example.org "A & B"';
  await assert.rejects(call("gmail.message.search", { query, account: token.connection_id }), { code: "service.method_unsupported" });
  assert.equal(sent.length, 0);
  const ref = { id: "m1", threadId: "f012" };
  answer({ messages: [ref], resultSizeEstimate: 2, nextPageToken: "p & 2" });
  const page = await call("gmail.message.search", { query }) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [ref]);
  assert.equal(sent[0]!.url.searchParams.get("q"), query);
  answer({ resultSizeEstimate: 0 });
  assert.deepEqual(await call("gmail.message.search", { query, cursor: page.next_cursor }), { items: [], next_cursor: null });
  assert.equal(sent[1]!.url.searchParams.get("pageToken"), "p & 2");
  const part = (body: string) => ({ mimeType: "text/plain", body: { data: Buffer.from(body).toString("base64url") } });
  answer({ messages: [{ id: ref.id, payload: { mimeType: "multipart/mixed", headers: [{ name: "Subject", value: "A & B" }],
    parts: [part("开始\n  finish"), { ...part("attachment"), filename: "notes.txt" }] } }] });
  assert.deepEqual(await call("gmail.thread.read", { threadId: ref.threadId }),
    { messages: [{ id: ref.id, from: "", subject: "A & B", date: "", body: "开始  \n\u00a0\u00a0finish" }] });
  assert.equal(sent[2]!.url.href, "https://gmail.googleapis.com/gmail/v1/users/me/threads/f012?format=full");
  const original = "To: team@example.org\r\nSubject: Review\r\n\r\nFirst line\r\n  next";
  const file = await importFile("review.eml", original);
  await assert.rejects(call("gmail.draft.create", { file }), { code: "service.scope_required" });
  await grant("https://www.googleapis.com/auth/gmail.compose");
  answer({ id: "d1", message: ref });
  assert.deepEqual(await call("gmail.draft.create", { file }), { id: "d1" });
  assert.equal(sent.length, 4);
  assert.equal(sent[3]!.url.href, "https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=media");
  assert.equal(sent[3]!.type, "message/rfc822");
  assert.equal(sent[3]!.body, original);
  const mail = { ...ref, payload: { mimeType: "text/plain", headers: [], body: { attachmentId: "BODY" } } };
  for (const wrong of [{ id: "other", messages: [mail] }, { id: ref.threadId, messages: [mail, { ...mail, threadId: "other" }] }]) {
    answer(wrong);
    await assert.rejects(call("gmail.thread.read", { threadId: ref.threadId }), { code: "service.upstream" });
  }
  assert.equal(sent.length, 6, "check the whole thread before fetching any separate body");
});

test("Gmail thread and onboarding read separate body parts through the chosen account", async t => {
  const { home, call, sent, routes } = await worker(t, "gmail");
  const root = "/gmail/v1/users/me", part = root + "/messages/m1/attachments/BODY";
  const old = "Use the west gate at 09:00.", correction = "Correction: use the north gate at 08:30.";
  const inline = (value: string) => ({ size: Buffer.byteLength(value), data: Buffer.from(value).toString("base64url") });
  const separate = (attachmentId: string) => ({ mimeType: "text/plain", filename: "", body: { size: correction.length, attachmentId } });
  const first = { mimeType: "text/plain", body: inline(old) };
  const mail = { id: "m1", payload: { mimeType: "multipart/mixed", headers: [], parts: [
    first, separate("BODY"), { ...separate("FILE"), filename: "roster.txt" },
    { ...separate("UNNAMED"), headers: [{ name: "Content-Disposition", value: "attachment" }] },
  ] } };
  const other = { id: "m2", payload: { mimeType: "multipart/alternative", headers: [], parts: [
    separate("ALTERNATIVE"), { mimeType: "text/html", body: inline("<p>See you there.</p>") },
  ] } };
  routes.set(root + "/threads/t1", () => Response.json({ messages: [mail, other] }));
  routes.set(root + "/messages", () => Response.json({ messages: [{ id: "m1" }, { id: "m2" }] }));
  routes.set(root + "/messages/m1", () => Response.json(mail));
  routes.set(root + "/messages/m2", () => Response.json(other));
  const thread = async () => (await call("gmail.thread.read", { threadId: "t1" }) as { messages: { body: string }[] }).messages;
  const recent = () => runWithMolisWorkHome(home, () => readOnboardingMail(home, { kind: "mail", service_id: "gmail", selected: true, days: 7 }));

  await t.test("fetch the correction once per read, without fetching files or another format already present", async () => {
    routes.set(part, () => Response.json(inline(correction)));
    const messages = await thread(), { files } = await recent();
    const full = old + "\n\n" + correction;
    assert.deepEqual(messages.map(message => message.body), [full, "See you there."]);
    assert.ok(files[0]!.bytes!.toString().endsWith(full));
    assert.ok(files[1]!.bytes!.toString().endsWith("See you there."));
    assert.deepEqual(sent.map(({ url, method }) => [url.origin, url.pathname, method]),
      [root + "/threads/t1", part, root + "/messages", root + "/messages/m1", part, root + "/messages/m2"]
        .map(path => ["https://gmail.googleapis.com", path, "GET"]));
  });

  await t.test("identify a partial body even when the service returns no text for the requested part", async () => {
    routes.set(part, () => Response.json({ data: "" }));
    const messages = await thread(), { files } = await recent();
    const notice = connectorText(connectorDefinition("gmail"))({ key: "gmail.mail.incomplete" });
    for (const body of [messages[0]!.body, files[0]!.bytes!.toString()]) {
      assert.ok(body.includes(notice));
      assert.ok(body.includes(old));
    }
    assert.equal(messages[1]!.body, "See you there.");
    assert.ok(!files[1]!.bytes!.toString().includes(notice));
  });

  await t.test("part request failures retain the service and onboarding errors", async () => {
    routes.set(part, () => Response.json({}, { status: 404 }));
    await assert.rejects(thread(), { code: "service.not_found" });
    await assert.rejects(recent(), { code: "actions.unavailable", text_key: "workbench.context-onboarding.error.mail-read" });
    routes.set(part, () => Response.json({}, { status: 403 }));
    await assert.rejects(thread(), { code: "service.forbidden" });
    await assert.rejects(recent(), { code: "actions.forbidden", recovery: "reconnect" });
  });

  await t.test("each reader still enforces its response size limit on separate parts", async () => {
    routes.set(part, () => Response.json({ data: "A".repeat(4_000_001) }));
    await assert.rejects(thread(), { code: "service.upstream" });
    await assert.rejects(recent(), { code: "actions.input_invalid", text_key: "workbench.context-onboarding.error.mail-large" });
  });

  await t.test("use a complete alternative, and stop fetching as soon as one is complete", async () => {
    const full = old + " " + correction;
    const nested = { id: "m1", payload: { mimeType: "multipart/alternative", headers: [], parts: [
      { mimeType: "multipart/mixed", parts: [first, separate("TAIL")] },
      { mimeType: "text/html", body: inline("<p>" + full + "</p>") },
    ] } };
    const remote = { id: "m2", payload: { mimeType: "multipart/alternative", headers: [], parts: [
      separate("PLAIN"), { ...separate("HTML"), mimeType: "text/html" },
    ] } };
    routes.set(root + "/threads/t1", () => Response.json({ messages: [nested, remote] }));
    routes.set(root + "/messages/m1", () => Response.json(nested));
    routes.set(root + "/messages/m2", () => Response.json(remote));
    const plain = root + "/messages/m2/attachments/PLAIN";
    routes.set(plain, () => Response.json(inline(correction)));
    routes.set(root + "/messages/m2/attachments/HTML", () => Response.json({}, { status: 404 }));
    const start = sent.length;
    assert.deepEqual((await thread()).map(message => message.body), [full, correction]);
    const { files } = await recent();
    assert.ok(files[0]!.bytes!.toString().endsWith(full));
    assert.ok(files[1]!.bytes!.toString().endsWith(correction));
    assert.deepEqual(sent.slice(start).map(({ url }) => url.pathname),
      [root + "/threads/t1", plain, root + "/messages", root + "/messages/m1", root + "/messages/m2", plain]);
    routes.set(root + "/messages/m2", () => Response.json(other));
  });

  await t.test("a missing body with no download ID is reported without importing the warning as an email", async () => {
    const missing = { id: "m1", payload: { mimeType: "text/plain", headers: [], body: { size: correction.length } } };
    routes.set(root + "/threads/t1", () => Response.json({ messages: [missing, other] }));
    routes.set(root + "/messages/m1", () => Response.json(missing));
    const messages = await thread(), { files } = await recent();
    const notice = connectorText(connectorDefinition("gmail"))({ key: "gmail.mail.incomplete" });
    assert.equal(messages[0]!.body, notice);
    assert.equal(files[0]!.reason, notice);
    assert.equal(files[0]!.bytes, undefined);
    assert.ok(files[1]!.bytes!.toString().endsWith("See you there."));
  });
});

const start = "2027-01-05T10:00:00Z", end = "2027-01-05T11:00:00Z";
test("Outlook reads messages and events and saves only the approved draft and event fields", async t => {
  const { call, answer, sent, grant, write } = await worker(t, "outlook");
  const message = { id: "m1", subject: "Report", conversationId: "id'1", receivedDateTime: start };
  answer({ value: [{ ...message, bodyPreview: "not requested" }] });
  assert.deepEqual(await call("outlook.message.search", { query: "report" }), { items: [message], next_cursor: null });
  assert.equal(sent[0]!.url.searchParams.get("$search"), '"report"');
  answer({ value: [{ ...message, body: { content: "Hi" }, from: { emailAddress: { address: "from@example.org" } } }] });
  assert.deepEqual(await call("outlook.thread.read", { conversationId: message.conversationId }),
    { items: [{ id: "m1", subject: "Report", receivedDateTime: start, from: "from@example.org", body: "Hi" }], next_cursor: null });
  assert.equal(sent[1]!.url.searchParams.get("$filter"), "conversationId eq 'id''1'");
  const draft = { subject: "Report", body: { contentType: "Text", content: "第一行\n  second line\n".repeat(2000) },
    toRecipients: [{ emailAddress: { address: "reader@example.org" } }] };
  const range = { startDateTime: start, endDateTime: end };
  await assert.rejects(call("outlook.draft.create", draft), { code: "service.scope_required" });
  await assert.rejects(call("outlook.event.list", range), { code: "service.scope_required" });
  assert.equal(sent.length, 2);
  await assert.rejects(call("outlook.message.send", { message: draft }), { code: "service.scope_required" });
  await grant("Calendars.ReadBasic", "Mail.ReadWrite", "Calendars.ReadWrite", "Mail.Send");
  const event = { subject: "Review", start: { dateTime: "2027-01-05T10:00:00", timeZone: "UTC" }, end: { dateTime: "2027-01-05T11:00:00", timeZone: "UTC" } };
  answer({ value: [{ id: "e1", ...event }] });
  assert.deepEqual(await call("outlook.event.list", range), { items: [{ id: "e1", ...event }], next_cursor: null });
  assert.equal(sent[2]!.url.pathname, "/v1.0/me/calendar/calendarView");
  const receipt = { id: "saved", webLink: "https://outlook.office.com/saved" };
  assert.deepEqual(await write("outlook.draft.create", "https://graph.microsoft.com/v1.0/me/messages", draft, receipt), receipt);
  assert.deepEqual(await write("outlook.event.create", "https://graph.microsoft.com/v1.0/me/events", event, receipt), receipt);
  const accepted = () => new Response(null, { status: 202 });
  assert.deepEqual(await write("outlook.message.send", "https://graph.microsoft.com/v1.0/me/sendMail", { message: draft }, accepted()), { accepted: true });
  const reply = { messageId: "m+1=", comment: "Thanks!\n  再见" };
  assert.deepEqual(await write("outlook.message.reply", "https://graph.microsoft.com/v1.0/me/messages/m%2B1%3D/reply",
    reply, accepted(), "POST", { comment: reply.comment }), { accepted: true });
  answer({}, 404);
  await assert.rejects(call("outlook.message.reply", reply), { code: "service.not_found" });
  answer({}, 202);
  await assert.rejects(call("outlook.message.send", { message: draft }), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 9);
  answer({ value: [{ ...message, body: { content: "Wrong conversation" } }] });
  await assert.rejects(call("outlook.thread.read", { conversationId: "other" }), { code: "service.upstream" });
});

test("Google Calendar distinguishes all-day events from timed ones and requires write consent", async t => {
  const { call, sent, answer, grant, write } = await worker(t, "google-calendar");
  const day = { id: "e1", status: "confirmed", start: { date: "2027-01-05" }, end: { date: "2027-01-06" } };
  answer({ items: [day] });
  assert.deepEqual(await call("google-calendar.event.list", { timeMin: start, timeMax: end }), { items: [day], next_cursor: null });
  assert.equal(sent[0]!.url.searchParams.get("singleEvents"), "true");
  answer({ ...day, attendees: [{ email: "secret@example.org" }] });
  assert.deepEqual(await call("google-calendar.event.read", { eventId: day.id }), day);
  assert.equal(sent[1]!.url.pathname, "/calendar/v3/calendars/primary/events/e1");
  const input = { summary: "Review", start: { dateTime: start }, end: { dateTime: end } };
  await assert.rejects(call("google-calendar.event.create", input), { code: "service.scope_required" });
  assert.equal(sent.length, 2);
  await grant("https://www.googleapis.com/auth/calendar.events.owned");
  const receipt = { id: "e2", htmlLink: "https://calendar.google.com/event/e2" };
  const target = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  assert.deepEqual(await write("google-calendar.event.create", target, input, receipt), receipt);
  const change = { location: "Room A" };
  assert.deepEqual(await write("google-calendar.event.update", target + "/e2", { eventId: receipt.id, ...change }, receipt, "PATCH", change), receipt);
  await assert.rejects(call("google-calendar.event.update", { eventId: receipt.id }), { code: "service.invalid" });
  assert.equal(sent.length, 4);
  answer(day);
  await assert.rejects(call("google-calendar.event.read", { eventId: receipt.id }), { code: "service.upstream" });
  answer(receipt);
  await assert.rejects(call("google-calendar.event.update", { eventId: day.id, ...change }), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 6);
});

test("Zoom keeps private recording and host links out of results and never repeats an uncertain write", async t => {
  const { call, sent, answer, grant, write } = await worker(t, "zoom", "meeting:read:list_meetings cloud_recording:read:list_recording_files");
  const meeting = { id: 123, topic: "Design", start_time: start };
  answer({ meetings: [meeting], next_page_token: "" });
  assert.deepEqual(await call("zoom.meeting.list", { type: "upcoming" }), { items: [meeting], next_cursor: null });
  assert.equal(sent[0]!.url.searchParams.get("type"), "upcoming");
  const file = { id: "f1", file_type: "TRANSCRIPT", status: "completed" };
  answer({ recording_files: [{ ...file, download_url: "https://example.org/private" }] });
  assert.deepEqual(await call("zoom.recording.list", { meetingId: 123 }), { items: [{ key: file.id, ...file }] });
  assert.equal(sent[1]!.url.pathname, "/v2/meetings/123/recordings");
  const input = { topic: meeting.topic, start_time: start, duration: 60 };
  await assert.rejects(call("zoom.meeting.create", input), (error: any) => {
    assert.equal(error.code, "service.scope_required");
    assert.equal(error.details.repair, "reconnect");
    return true;
  });
  await grant("meeting:write:meeting");
  answer({}, 503);
  await assert.rejects(call("zoom.meeting.create", input), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 3);
  const receipt = { id: 456, join_url: "https://zoom.us/j/456" };
  assert.deepEqual(await write("zoom.meeting.create", "https://api.zoom.us/v2/users/me/meetings", input,
    { ...receipt, start_url: "https://example.org/private" }), receipt);
  // The grant covers POST on the same path the meeting list reads with GET.
  answer({ meetings: [meeting], next_page_token: "" });
  assert.deepEqual(await call("zoom.meeting.list", { type: "upcoming" }), { items: [meeting], next_cursor: null });
  assert.equal(sent.at(-1)!.method, "GET");
  assert.equal(sent.at(-1)!.url.pathname, sent.at(-2)!.url.pathname);
  answer({ id: receipt.id, recording_files: [file] });
  await assert.rejects(call("zoom.recording.list", { meetingId: meeting.id }), { code: "service.upstream" });
});

test("Drive reads original bytes and exported documents as materials and renames an app file", async t => {
  const { home, owner, call, sent, answer, grant, write } = await worker(t, "google-drive");
  const file = { id: "abc", name: "Team's report", mimeType: "text/plain" };
  answer({ files: [file], incompleteSearch: true });
  assert.deepEqual(await call("google-drive.file.search", { query: "Team's" }), { items: [file], next_cursor: null, more: true });
  assert.equal(sent[0]!.url.pathname, "/drive/v3/files");
  assert.ok(sent[0]!.url.searchParams.get("q")?.includes("fullText contains 'Team\\'s'"));
  for (const format of ["original", "pdf"]) {
    const bytes = Buffer.from([0, 1, 255, format.length]);
    answer(new Response(bytes));
    const result = await call("google-drive.file.read", { fileId: file.id, format }) as { file: MaterialRef };
    const held = await readConversationAttachment(home, owner, result.file, { as: "original" });
    assert.deepEqual(Buffer.from(held.original!), bytes);
    assert.equal(sent.at(-1)!.url.href, "https://www.googleapis.com/drive/v3/files/abc" +
      (format === "pdf" ? "/export?mimeType=application%2Fpdf" : "?alt=media&supportsAllDrives=true"));
  }
  const name = "Review.txt";
  await assert.rejects(call("google-drive.file.rename", { fileId: file.id, name }), { code: "service.scope_required" });
  await grant("https://www.googleapis.com/auth/drive.file");
  const renamed = { ...file, name };
  assert.deepEqual(await write("google-drive.file.rename", "https://www.googleapis.com/drive/v3/files/abc?supportsAllDrives=true",
    { fileId: file.id, name }, renamed, "PATCH", { name }), renamed);
  const count = sent.length;
  answer({ ...renamed, id: "another-file" });
  await assert.rejects(call("google-drive.file.rename", { fileId: file.id, name }), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, count + 1, "do not repeat a rename without a matching receipt");
});

for (const service of ["onedrive", "sharepoint"]) test(`${service} searches only the chosen drive and keeps pagination on Graph`, async t => {
  const { call, sent, answer, grant, importFile, write } = await worker(t, service);
  const file = { id: "abc", name: "report", webUrl: "https://example.org/report" };
  const site = service === "sharepoint" ? { siteId: "work" } : {};
  const input = { query: "Tom's plan", ...site };
  const path = service === "onedrive" ? "me/drive" : "sites/work/drive";
  answer({ value: [{ ...file, file: {}, "@microsoft.graph.downloadUrl": "private" }, { ...file, folder: {} }],
    "@odata.nextLink": "https://other.example.org/other?$skipToken=abc%26def&$select=private" });
  const page = await call(service + ".file.search", input) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [file]);
  answer({ value: [] });
  assert.deepEqual(await call(service + ".file.search", { ...input, cursor: page.next_cursor }), { items: [], next_cursor: null });
  assert.equal(sent[1]!.url.origin, "https://graph.microsoft.com");
  assert.equal(decodeURIComponent(sent[1]!.url.pathname), `/v1.0/${path}/root/search(q='Tom''s plan')`);
  assert.equal(sent[1]!.url.searchParams.get("$skipToken"), "abc&def");
  assert.equal(sent[1]!.url.searchParams.get("$select"), "id,name,webUrl,file");
  const original = "Budget\r\n  €245";
  const upload = { ...site, file: await importFile("report.txt", original) };
  await assert.rejects(call(service + ".file.upload", upload), { code: "service.scope_required" });
  await grant(service === "sharepoint" ? "Files.ReadWrite.All" : "Files.ReadWrite");
  const created = { ...file, name: "Upload 1.bin" };
  answer({ ...created, "@microsoft.graph.downloadUrl": "private" }, 201);
  assert.deepEqual(await call(service + ".file.upload", upload), created);
  assert.equal(sent[2]!.url.pathname, `/v1.0/${path}/root:/Upload.bin:/content`);
  assert.equal(sent[2]!.url.searchParams.get("@microsoft.graph.conflictBehavior"), "rename");
  assert.equal(sent[2]!.method, "PUT");
  assert.equal(sent[2]!.body, original);
  assert.deepEqual(await write(service + ".file.rename", `https://graph.microsoft.com/v1.0/${path}/items/abc`,
    { ...site, itemId: file.id, name: file.name }, file, "PATCH", { name: file.name }), file);
  answer({ ...file, id: "other" });
  await assert.rejects(call(service + ".file.rename", { ...site, itemId: file.id, name: file.name }), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 5);
});

test("Box search uses the offset returned by the service and filters to files", async t => {
  const { call, sent, answer, grant, write } = await worker(t, "box", "root_readonly");
  const file = { id: "123", name: "report" };
  answer({ entries: [file], offset: 0, total_count: 6, limit: 5 });
  const page = await call("box.file.search", { query: "report" }) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [file]);
  answer({ entries: [], offset: 5, total_count: 5, limit: 5 });
  await call("box.file.search", { query: "report", cursor: page.next_cursor });
  assert.equal(sent[1]!.url.searchParams.get("type"), "file");
  assert.equal(sent[1]!.url.searchParams.get("offset"), "5");
  const name = "Report.txt", renamed = { id: file.id, name };
  await assert.rejects(call("box.file.rename", { fileId: file.id, name }), { code: "service.scope_required" });
  await grant("root_readwrite");
  assert.deepEqual(await write("box.file.rename", "https://api.box.com/2.0/files/123", { fileId: file.id, name }, renamed, "PUT", { name }), renamed);
  answer({ ...renamed, id: "456" });
  await assert.rejects(call("box.file.rename", { fileId: file.id, name }), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 4);
});

test("Dropbox refuses moves to another folder and renames only after the scope upgrade", async t => {
  const { call, sent, grant, write } = await worker(t, "dropbox");
  const input = { from_path: "/Notes/old.txt", to_path: "/Notes/new.txt" };
  await assert.rejects(call("dropbox.file.rename", input), { code: "service.scope_required" });
  await grant("files.content.write");
  await assert.rejects(call("dropbox.file.rename", { ...input, to_path: "/Shared/new.txt" }), { code: "service.invalid" });
  assert.equal(sent.length, 0);
  const metadata = { id: "id:abc", name: "new.txt", path_display: input.to_path };
  assert.deepEqual(await write("dropbox.file.rename", "https://api.dropboxapi.com/2/files/move_v2", input, { metadata }), metadata);
});

test("Gmail encodes only reviewed plain fields and preserves the original reply identifiers", async t => {
  const { call, grant, answer, sent, host, project, person, catalog } = await worker(t, "gmail");
  const message = { to: "reader@example.org", cc: "member@example.org", subject: "進捗 📝 ".repeat(12) + "Report",
    text: "One\n  <b>plain</b>\r\n".repeat(500) };
  const id = "gmail.message.send";
  await assert.rejects(call(id, message), { code: "service.scope_required" });
  await grant("https://www.googleapis.com/auth/gmail.send");
  for (const field of ["to", "cc", "subject"]) {
    await assert.rejects(call(id, { ...message, [field]: "hello\r\nBcc: someone@example.org" }), { code: "service.forbidden" });
  }
  await assert.rejects(call(id, { ...message, raw: "bypass" }), { code: "actions.input_invalid" });
  const agent: ActionCallContext = { ...person, actor_id: "agent:prologue", principal: { kind: "assistant" }, audience: "agent" };
  const view = catalog.find(item => item.capability_id === id)!;
  const held = host.prepareActionReview(agent, view, message, project.reference);
  const card = actionToolReview(view, id, message, held.accountSelection);
  assert.ok(card.fields.some(row => row.value === JSON.stringify(message)));
  const reviewed = { ...agent, reviewed_account: held.reviewedAccount };
  await assert.rejects(call(id, { ...message, to: "other@example.org" }, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual([...sent], []);
  const receipt = { id: "m", threadId: "t" };
  answer(receipt);
  assert.deepEqual(await call(id, message, reviewed), receipt);
  const target = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
  assert.equal(sent[0]!.url.href, target);
  const envelope = JSON.parse(sent[0]!.body);
  assert.deepEqual(Object.keys(envelope), ["raw"]);
  const [headers, content] = Buffer.from(envelope.raw, "base64url").toString().split("\r\n\r\n");
  assert.ok(headers.includes("To: " + message.to + "\r\nCc: " + message.cc));
  assert.ok(headers.includes("Content-Type: text/plain; charset=UTF-8"));
  const subject = [...headers.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/gu)].map(part => Buffer.from(part[1]!, "base64").toString()).join("");
  assert.equal(subject, message.subject);
  assert.equal(Buffer.from(content, "base64").toString(), message.text);
  const message_id = "<original@example.org>";
  answer({ messages: [{ id: "m", payload: { headers: [{ name: "Message-ID", value: message_id }], mimeType: "text/plain",
    body: { data: Buffer.from("original").toString("base64url") } } }] });
  const thread = await call("gmail.thread.read", { threadId: "t" }) as { messages: { message_id: string }[] };
  assert.equal(thread.messages[0]!.message_id, message_id);
  const reply = { ...message, threadId: "t", in_reply_to: message_id };
  await assert.rejects(call("gmail.message.reply", { ...reply, in_reply_to: "m" }), { code: "actions.input_invalid" });
  answer(receipt);
  assert.deepEqual(await call("gmail.message.reply", reply), receipt);
  assert.equal(sent[2]!.url.href, target);
  const response = JSON.parse(sent[2]!.body);
  assert.equal(response.threadId, reply.threadId);
  const raw = Buffer.from(response.raw, "base64url").toString();
  assert.ok(raw.includes("In-Reply-To: " + message_id + "\r\nReferences: " + message_id + "\r\n"));
  answer({ ...receipt, threadId: "t2" });
  assert.deepEqual(await call("gmail.message.reply", reply), { id: "m", threadId: "t2" });
  answer({}, 503);
  await assert.rejects(call(id, message), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 5);
});

test("P1-76: Google Calendar and SharePoint reject path traversal and slashes before sending requests", async t => {
  const calendar = await worker(t, "google-calendar");
  await calendar.grant("https://www.googleapis.com/auth/calendar.events.owned");
  for (const bad of ["..", ".", "a/b"]) {
    await assert.rejects(calendar.call("google-calendar.event.read", { eventId: bad }), { code: "actions.input_invalid" });
    await assert.rejects(calendar.call("google-calendar.event.update", { eventId: bad, location: "Room A" }), { code: "actions.input_invalid" });
  }
  assert.deepEqual(calendar.sent, []);
  const sharepoint = await worker(t, "sharepoint");
  for (const bad of ["..", ".", "a/b"]) {
    await assert.rejects(sharepoint.call("sharepoint.file.search", { siteId: bad, query: "plan" }), { code: "actions.input_invalid" });
  }
  assert.deepEqual(sharepoint.sent, []);
});

test("Dropbox search paginates separately and file arguments travel beside the selected bytes", async t => {
  const { home, owner, call, answer, sent, grant, importFile, host, person, catalog, project } = await worker(t, "dropbox");
  const query = "進捗 & notes", path = "/Projects/進捗 📄.txt";
  const item = { id: "id:xyz", name: "進捗 📄.txt" };
  const match = (kind: string) => ({ metadata: { ".tag": "metadata", metadata: { ...item, ".tag": kind } } });
  answer({ matches: [match("file"), match("folder")], has_more: true, cursor: "position" });
  const page = await call("dropbox.file.search", { query }) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [item]);
  assert.equal(sent[0]!.url.href, "https://api.dropboxapi.com/2/files/search_v2");
  assert.deepEqual(JSON.parse(sent[0]!.body), { query });
  answer({ matches: [], has_more: false });
  assert.deepEqual(await call("dropbox.file.search", { query, cursor: page.next_cursor }), { items: [], next_cursor: null });
  assert.equal(sent[1]!.url.href, "https://api.dropboxapi.com/2/files/search/continue_v2");
  assert.deepEqual(JSON.parse(sent[1]!.body), { cursor: "position" });
  const bytes = Buffer.from([0, 255, 1]);
  answer(new Response(bytes));
  const result = await call("dropbox.file.read", { path }) as { file: MaterialRef };
  const held = await readConversationAttachment(home, owner, result.file, { as: "original" });
  assert.deepEqual(Buffer.from(held.original!), bytes);
  assert.equal(sent[2]!.url.href, "https://content.dropboxapi.com/2/files/download");
  assert.deepEqual(JSON.parse(sent[2]!.argument!), { path });
  assert.equal(sent[2]!.body, "");
  const original = "Unmodified\n  bytes";
  const file = await importFile(item.name, original);
  await assert.rejects(call("dropbox.file.upload", { path, file }), { code: "service.scope_required" });
  await grant("files.content.write");
  const saved = { ...item, path_display: path };
  answer(saved);
  assert.deepEqual(await call("dropbox.file.upload", { path, file }), saved);
  assert.equal(sent[3]!.url.href, "https://content.dropboxapi.com/2/files/upload");
  assert.deepEqual(JSON.parse(sent[3]!.argument!), { path });
  assert.equal(sent[3]!.body, original);
  assert.equal(sent[3]!.type, "application/octet-stream");
  answer({}, 409);
  await assert.rejects(call("dropbox.file.upload", { path, file }), { code: "service.invalid" });
  const agent: ActionCallContext = { ...person, actor_id: "agent:prologue", principal: { kind: "assistant" }, audience: "agent" };
  const view = catalog.find(item => item.capability_id === "dropbox.file.search")!;
  const input = { query };
  const approval = host.prepareActionReview(agent, view, input, project.reference);
  const before = sent.length;
  answer({}, 401);
  await assert.rejects(call(view.capability_id, input, { ...agent, reviewed_account: approval.reviewedAccount }), { code: "service.reauth_required" });
  assert.deepEqual(sent.slice(before).map(item => item.url.href), ["https://api.dropboxapi.com/2/files/search_v2"]);
});
