import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalActionGatewayClient, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionMcpPorts, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { FORM_ANSWER_FORMAT, FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import { openFormStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { pageText } from "./fixtures/page-text.js";

// One Home has one execution owner, the resident Host (Forms runs on its Plugin Runtime, W4-04): each external tool is an MCP port whose
// calls cross the gateway to that Host, as the standard MCP launcher's do. "Across processes" is the tools' processes and a restart of the Host.
test("Form standard MCP preserves submissions and publications across tool processes, a Host restart and project grants", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "form-mcp-"));
  let host: MolisWorkLocalHost | undefined, web: TestHostServer | undefined;
  const start = async () => {
    let withCatalog!: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]>;
    host = new MolisWorkLocalHost({ homeDirectory: home, actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home),
      completeText: async () => JSON.stringify({ status: "done", questions: [{ title: "MCP 题目", type: "text" }] }) });
    withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    web = await serveTestHost(null, { home, host });
  };
  const stop = async () => { await web?.close(); await host?.close(); web = undefined; host = undefined; };
  // The Host closes before its Home goes.
  t.after(async () => { await stop(); await rm(home, { recursive: true, force: true }); });
  await start();
  const a = await web!.createProject("MCP Form a", [builtinPluginUuid("form")]), b = await web!.createProject("MCP Form b", [builtinPluginUuid("form")]);

  // What each tool may do is what the person granted it: the writer every Form action, the reader the ones that only read.
  const formViews = async (clientId: string, projectId: string) => (await web!.inspect(clientId, projectId)).filter(view => view.capability_id.startsWith("form."));
  const readsOnly = (view: ActionView) => view.action.permissions.every(permission => permission === "form:read");
  await web!.grant("writer", a.project_id, await formViews("writer", a.project_id));
  await web!.grant("second-writer", a.project_id, await formViews("second-writer", a.project_id));
  const readerViews = await formViews("reader", a.project_id);
  await web!.grant("reader", a.project_id, readerViews.filter(readsOnly));
  await web!.revoke("reader", a.project_id, readerViews.filter(view => !readsOnly(view)));
  await web!.grant("other", b.project_id, await formViews("other", b.project_id));

  type Tool = ReturnType<typeof createActionMcpPorts>;
  const connect = (clientId: string, projectId: string): Tool => createActionMcpPorts({ serverInfo: { name: "external-form", version: "1" },
    service: new LocalActionGatewayClient({ url: web!.origin, homeDirectory: home, clientId, projectId, controlToken: web!.controlToken }),
    context: () => ({ actor_id: clientId, project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId }, permissions: [] }) });
  // W4-6-07 RAC-633-MIG-01 N26: the reset keeps every current tool at version 1.
  const tool = (name: string) => `form.${name}`;
  const answer = async (client: Tool, name: string, args: Record<string, unknown>) => {
    const reply = await handleMcpMessage({ id: 1, method: "tools/call", params: { name: tool(name), arguments: args } }, client);
    return reply!.result as { isError: boolean; content: Array<{ text: string }>; structuredContent?: unknown };
  };
  const call = async (client: Tool, name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const result = await answer(client, name, args);
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent;
  };
  // A form that is not collecting refuses an external tool with its own code and reason, not a generic failure.
  const words = pageText("zh", "form");
  const refused = async (client: Tool, name: string, args: Record<string, unknown>, textKey: string) => {
    const result = await answer(client, name, args); assert.equal(result.isError, true);
    const error = JSON.parse(result.content[0]!.text) as { code: string; text_key: string; error: string };
    assert.deepEqual([error.code, error.text_key, error.error], ["form.closed", textKey, words(textKey)]);
  };

  let writer = connect("writer", a.project_id), reader = connect("reader", a.project_id);
  const other = () => connect("other", b.project_id);
  const tools = await handleMcpMessage({ id: 1, method: "tools/list", params: {} }, writer);
  assert.deepEqual((tools!.result as { tools: Array<{ name: string }> }).tools.map(item => item.name).filter(name => name.startsWith("form.")).sort(),
    ["list","get","create","update","publish","close","artifacts.pin","delete","questions.add","questions.draft","submit","results","results.csv","revert","answers.import","fillpage","search.entries","subject.read",
      "content.list","content.read","content.receive","content.create","table.get","table.link","table.new","table.fill"].map(tool).sort());
  const restricted = await call(reader, "list");
  assert.equal(restricted.ai_available, false);
  assert.equal(restricted.ai_unavailable_reason, "actions.forbidden");
  let {form} = await call(writer,"create",{title:"MCP 问卷"}); const id = form.id;
  form = (await call(writer,"questions.add",{id,prompt:"原始题目"})).form;
  assert.equal((await call(reader,"get",{id})).form.questions[0].title,"原始题目");
  assert.deepEqual((await call(other(),"list")).items,[]);
  for (const [client,name,args] of [[other(),"get",{id}],[reader,"submit",{id,answers:{}}]] as const) {
    assert.equal((await answer(client,name,args)).isError,true);
  }
  // A project named in the arguments is dropped before the handler (W1-b): the form is made in the writer's own project, never in B.
  const scoped = (await call(writer,"create",{title:"本项目",project_id:b.project_id})).form;
  assert.ok((await call(reader,"list")).items.some((one:{id:string}) => one.id === scoped.id)); assert.deepEqual((await call(other(),"list")).items,[]);
  await call(writer,"delete",{id:scoped.id});
  // An external tool's answer is taken only while the form is collecting: a draft refuses it and saves nothing.
  await refused(writer,"submit",{id,answers:{[form.questions[0].id]:"草稿阶段"},request_id:"draft-submission"},"form.error.submit-not-started");
  assert.equal((await call(reader,"results",{id})).analysis.submission_count,0);
  form = (await call(writer,"publish",{id})).form;
  const input = {id,answers:{[form.questions[0].id]:"保留原答案"},request_id:"stable-submission"};
  // Two tools send the same answer at once; the Form keeps one.
  const [firstSubmit, retriedSubmit] = await Promise.all([call(writer,"submit",input), call(connect("second-writer", a.project_id),"submit",input)]);
  const {submission} = firstSubmit;
  assert.deepEqual(retriedSubmit.submission,submission);
  assert.equal((await call(reader,"results",{id})).analysis.submission_count,1);
  form = (await call(writer,"update",{id,questions:[],read_version:form.version})).form;
  assert.equal((await call(reader,"results",{id})).items[0].questions[0].title,"原始题目");
  form = (await call(writer,"questions.draft",{id,prompt:"拟一道题"})).form;
  assert.equal(form.questions[0].title,"MCP 题目");
  form = (await call(writer,"publish",{id})).form;
  const share = form.share_id; assert.ok(share);
  const db = openPartitionLibraryDatabase(home,a.project_id, FORM_PLUGIN_ID);
  try {
    const sentinel = (await call(writer, "create", { title: "Constraint fixture" })).form;
    await call(writer, "artifacts.pin", { subject_id: sentinel.id });
    db.exec("CREATE UNIQUE INDEX fail_form_mcp ON molis_fixed_versions ((1))");
    assert.equal((await answer(writer,"artifacts.pin",{subject_id:id})).isError,true);
    assert.deepEqual((await call(reader,"get",{id})).form, form);
    form = (await call(writer,"update",{id,title:"Later edit",read_version:form.version})).form;
    db.exec("DROP INDEX fail_form_mcp");
    await call(writer, "delete", { id: sentinel.id });
  } finally {db.close();}

  // The Host restarts; the tools reconnect to the new one.
  await stop(); await start();
  const restarted = connect("writer", a.project_id); writer = restarted; reader = connect("reader", a.project_id);
  assert.deepEqual((await call(restarted,"submit",input)).submission,submission);
  assert.equal((await call(reader,"results",{id})).analysis.submission_count,1);
  const recovered = await call(restarted,"artifacts.pin",{subject_id:id});
  assert.equal(recovered.recovered,false); assert.equal(recovered.ordinal,1);
  const kept = (await call(reader,"get",{id})).form;
  assert.equal(kept.title,"Later edit"); assert.equal(kept.share_id,share);
  const content = JSON.parse(new TextDecoder().decode(openAssetBlobStore(home).bytesSync(recovered.artifact.version_uuid)));
  assert.deepEqual(content, { title: "Later edit", description: "", questions: [{ title: "MCP 题目", type: "text", required: false }] });
  assert.deepEqual(await call(restarted, "artifacts.pin", { subject_id: id }), { ...recovered, recovered: true });
  const store = openFormStore(home, a.project_id);
  try {assert.deepEqual(store.get(id),kept);assert.deepEqual(store.listSubmissions(id),[submission]);} finally {store.close();}
  // Collection stopped: an external tool's answer is refused again, and the one already in stays.
  const stopped = (await call(restarted,"close",{id})).form;
  await refused(restarted,"submit",{id,answers:{[stopped.questions[0].id]:"停止后"},request_id:"stopped-submission"},"form.error.submit-stopped");
  assert.equal((await call(reader,"results",{id})).analysis.submission_count,1);
  // Answer files obey the same gate for an external tool: refused while the form is not collecting, taken once it is.
  let filed = (await call(restarted,"create",{title:"MCP 答卷文件"})).form; const fileForm = filed.id;
  filed = (await call(restarted,"questions.add",{id:fileForm,prompt:"导入题"})).form;
  const file = (answerId:string,value:string) => ({name:`${answerId}.molis-answer.json`,content:JSON.stringify({format:FORM_ANSWER_FORMAT,form_id:fileForm,form_version:filed.version,answer_id:answerId,
    submitted_at:"2026-10-08T01:02:03.000Z",questions:filed.questions,answers:{[filed.questions[0].id]:value}})});
  // The refusal is the form's own (not a bad input): the same file shape is taken once the form is collecting.
  const refusedImport = (answerId:string,value:string,textKey:string) => refused(restarted,"answers.import",{id:fileForm,files:[file(answerId,value)]},textKey);
  await refusedImport("mcp-draft-0001","草稿阶段","form.error.import-not-started");
  assert.equal((await call(reader,"results",{id:fileForm})).analysis.submission_count,0);
  filed = (await call(restarted,"publish",{id:fileForm})).form;
  assert.equal((await call(restarted,"answers.import",{id:fileForm,files:[file("mcp-open-0001","收集中")]})).imported,1);
  filed = (await call(restarted,"close",{id:fileForm})).form;
  await refusedImport("mcp-stopped-0001","停止后","form.error.import-stopped");
  assert.equal((await call(reader,"results",{id:fileForm})).analysis.submission_count,1);
  await call(restarted,"delete",{id:fileForm});
  await call(restarted,"delete",{id}); assert.deepEqual((await call(reader,"list")).items,[]);
});
