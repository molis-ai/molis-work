import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { createMcpClient, createPrologueNodeAdapter, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";

import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { isolateProxyEnvironment } from "./fixtures/source-network.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
export { MCP_FIXTURE };

test("MCP real stdio handshake, version selection, revocation and persisted config keep project ownership", async()=>{
  const root=await mkdtemp(join(tmpdir(),'molis-mcp-'));
  const owner={project_id:'a',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8'}, other={...owner,project_id:'b'};
  const open=()=>createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["connector-project"] }), boardPermission: sameProjectBoards,app:{appId:'io.molis.mcp-test',appVersion:'1.0.0'},reviewQueue:new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["connector-project"] }) }),storageRoot:join(root,'runtime'),modelConfiguration:async()=>null,resolveCredential:()=>null});
  let adapter:Awaited<ReturnType<typeof open>>|undefined;
  try{
    await writeFile(join(root,'server.mjs'),MCP_FIXTURE);adapter=await open();let library=adapter.mcpLibrary!;
    const label = "Local MCP · 服务说明  ".repeat(12) + "完整标签";
    const input={expected_version:0,label,transport:'stdio' as const,enabled:true,connect_timeout_ms:5000,idle_timeout_ms:5000,directory:{canonical_path:root,realpath_verified:true},executable:'node',argv:['server.mjs']};
    const saved=await library.save(owner,input);assert.equal(saved.version,1);assert.equal(saved.health,'disconnected');
    await assert.rejects(library.control(other,saved.id,'connect'),{ code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-missing" });
    await library.control(owner,saved.id,'connect');const connected=(await library.list(owner))[0]!;
    assert.equal(connected.health,'connected');assert.equal(connected.tools.length,1);assert.ok(connected.tools[0]!.version);
    await library.validate(owner,connected.tools);
    const source={server:saved.id,configuration_version:1};
    assert.equal((await library.validateSources(owner,[source]))[0]?.server_label,label);
    await assert.rejects(library.validateSources(other,[source]), { code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-missing" });
    // Decision 70 / SLIM-20: stale configuration_version & tool shape-version locks are retired; live connected server/tool checks remain.
    assert.equal((await library.validateSources(owner,[{...source,configuration_version:99}]))[0]?.configuration_version, 1);
    await assert.rejects(library.validate(other,connected.tools), { code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-missing" });
    assert.equal((await library.validate(owner,[{...connected.tools[0]!,version:'old-shape'}]))[0]?.tool, connected.tools[0]!.tool);
    // Decision 70: single-user local MCP config save does not refuse on stale `expected_version`.
    const resaved = await library.save(owner,{...input,id:saved.id,expected_version:0});
    assert.equal(resaved.version, 2);
    await library.control(owner,saved.id,'connect');
    await library.control(owner,saved.id,'disconnect');
    await assert.rejects(library.validate(owner,connected.tools), { code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-selection" });
    await assert.rejects(library.validateSources(owner,[source]), { code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-disconnected" });
    await writeFile(join(root,'server.mjs'),MCP_FIXTURE.replace("note:{type:'string'}","note:{type:'string'},category:{type:'string'}"));
    await library.control(owner,saved.id,'connect');
    assert.equal((await library.validate(owner,connected.tools))[0]?.tool, connected.tools[0]!.tool);
    await library.control(owner,saved.id,'disconnect');
    await library.save(owner,{...input,id:saved.id,expected_version:resaved.version,enabled:false});
    await assert.rejects(library.control(owner,saved.id,'connect'),{ code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-disabled" });
    // One failure, read again in each language without reconnecting.
    installHostUiText();
    for (const locale of ["zh", "en", "ja"] as const) {
      const [view] = await runWithLocale(locale, () => library.list(owner));
      assert.equal(view?.error, readWorkbenchText("workbench.agent-host.error.service-disabled", locale));
    }
    await adapter.close();adapter=await open();library=adapter.mcpLibrary!;
    const restored=(await library.list(owner))[0]!;assert.equal(restored.version,3);assert.equal(restored.enabled,false);assert.equal(restored.health,'disconnected');
    await assert.rejects(library.validate(owner,connected.tools),{ code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-selection" });assert.deepEqual(await library.list(other),[]);
    await library.control(owner,saved.id,'remove');assert.deepEqual(await library.list(owner),[]);
    await assert.rejects(library.save(owner,{...input,transport:'http',endpoint:'https://user:secret@example.com/mcp',auth:{kind:'none'}}),{ code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-address-auth" });
  }finally{await adapter?.close();await rm(root,{recursive:true,force:true});}
});


test("ASC-08 ASC-18: MCP HTTP credentials survive Host restart outside views; config identity, cancellation and timeout invalidate old selections", {timeout:30_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-mcp-http-'));
  const owner={project_id:'http-project',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8'};
  const secret='mcp-test-only-credential-123456789';
  const authSeen:boolean[]=[];
  let initialize=Promise.withResolvers<string>(), dropped=Promise.withResolvers<void>();
  const server=createServer(async(request,response)=>{
    if(request.url==='/hang'){
      response.once('close',dropped.resolve);
      const parts:Buffer[]=[];for await(const part of request)parts.push(Buffer.from(part));
      initialize.resolve(JSON.parse(Buffer.concat(parts).toString()).method);
      return;
    }
    authSeen.push(request.headers.authorization==='Bearer '+secret);
    if(request.headers.authorization!=='Bearer '+secret){response.writeHead(401).end();return;}
    if(request.method==='DELETE'){response.writeHead(204).end();return;}
    const parts:Buffer[]=[];for await(const part of request)parts.push(Buffer.from(part));
    const message=JSON.parse(Buffer.concat(parts).toString());
    if(message.id===undefined){response.writeHead(202).end();return;}
    const result=message.method==='initialize'?{protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'http-fixture',version:'1'}}:{tools:[{name:'read_note',inputSchema:{type:'object',properties:{}}}]};
    response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address && typeof address==='object');
  const endpoint='http://127.0.0.1:'+address.port+'/mcp';
  let host=new MolisWorkLocalHost({homeDirectory:root,completeText:null});
  const open=()=>ensureSystemAgentService(host,root).mcpLibrary();
  try{
    let library=(await open())!;
    const input={expected_version:0,label:'Authenticated HTTP',transport:'http' as const,enabled:true,connect_timeout_ms:1000,idle_timeout_ms:1000,endpoint,auth:{kind:'replace-secret' as const,secret}};
    const saved=await library.save(owner,input);assert.equal(saved.credential,'present');assert.ok(!JSON.stringify(saved).includes(secret));
    await library.control(owner,saved.id,'connect');
    const first=(await library.list(owner))[0]!;assert.equal(first.health,'connected');assert.ok(authSeen.length>=2 && authSeen.every(Boolean));
    assert.equal(first.tools[0]!.configuration_version,1);
    await assert.rejects(library.save(owner,{...input,id:saved.id,expected_version:1,endpoint:endpoint+'-changed',auth:{kind:'keep-existing'}}),{ code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-reenter" });
    // Endpoint change with `keep-existing` secret is still refused above (C-02); once explicitly re-saved with credentials, live validation binds the current version.
    await library.save(owner,{...input,id:saved.id,expected_version:1,endpoint:endpoint+'-changed'});
    await library.control(owner,saved.id,'connect');
    const second=(await library.list(owner))[0]!;assert.equal(second.tools[0]!.version,first.tools[0]!.version);assert.equal(second.tools[0]!.configuration_version,2);
    assert.equal((await library.validate(owner,first.tools))[0]?.configuration_version, 2);await library.validate(owner,second.tools);
    assert.ok(!JSON.stringify(await library.list(owner)).includes(secret));
    await host.close();host=new MolisWorkLocalHost({homeDirectory:root,completeText:null});library=(await open())!;
    authSeen.length=0;
    await library.control(owner,saved.id,'connect');
    assert.ok(authSeen.length>=2 && authSeen.every(Boolean), 'Host restart resolves the same durable credential for the actual handshake');
    const durable=(await library.list(owner)).find(item=>item.id===saved.id)!;
    assert.ok(durable.auth_connection_id);
    assert.equal(withConnectorConnections(root,store=>store.resolveToken(durable.auth_connection_id!, 'mcp-bearer')),secret);
    const hanging=await library.save(owner,{...input,endpoint:endpoint.replace('/mcp','/hang'),auth:{kind:'none'},connect_timeout_ms:5000,idle_timeout_ms:5000});
    const connecting=library.control(owner,hanging.id,'connect');const failed=assert.rejects(connecting, { code: "actions.cancelled" });
    assert.equal(await initialize.promise,"initialize");
    assert.equal((await library.list(owner)).find(item=>item.id===hanging.id)?.busy,'connect');
    await library.control(owner,hanging.id,'cancel');await failed;await dropped.promise;
    assert.notEqual((await library.list(owner)).find(item=>item.id===hanging.id)?.health,'connected');
    initialize=Promise.withResolvers<string>();dropped=Promise.withResolvers<void>();
    const timeout=1000;
    await library.save(owner,{...input,id:hanging.id,expected_version:1,endpoint:endpoint.replace('/mcp','/hang'),auth:{kind:'none'},connect_timeout_ms:timeout,idle_timeout_ms:60_000});
    t.mock.timers.enable({apis:["setTimeout"]});
    const timedOut=assert.rejects(library.control(owner,hanging.id,'connect'), { code: "agent.mcp_refused", text_key: "workbench.connectors.error.mcp-no-answer", text_args: { seconds: timeout / 1000 } });
    assert.equal(await initialize.promise,"initialize");
    t.mock.timers.tick(timeout-1);
    assert.equal((await library.list(owner)).find(item=>item.id===hanging.id)?.busy,'connect');
    t.mock.timers.tick(1);
    await timedOut;await dropped.promise;
    t.mock.timers.reset();
    assert.notEqual((await library.list(owner)).find(item=>item.id===hanging.id)?.health,'connected');
  }finally{await host.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});}
});

test("MCP connection selection resolves the current Connector secret again after rotation", async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-mcp-connector-"));
  const owner = { project_id: "connector-project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  const authSeen: string[] = [];
  const server = createServer(async (request, response) => {
    authSeen.push(String(request.headers.authorization ?? ""));
    if (request.method === "DELETE") { response.writeHead(204).end(); return; }
    const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString());
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    const result = message.method === "initialize"
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "connector-fixture", version: "1" } }
      : { tools: [{ name: "read_note", inputSchema: { type: "object", properties: {} } }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/mcp`;
  const connectionId = "11111111-1111-4111-8111-111111111111";
  const credentialRef = `connector-connection:${connectionId}:token`;
  let token = "first-mcp-token";
  let invalidate: ((id: string) => void) | undefined;
  let revokeWhileResolving = false;
  let adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  try {
    adapter = await createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["connector-project"] }), boardPermission: sameProjectBoards, app: { appId: "io.molis.mcp-connector-test", appVersion: "1.0.0" },
      reviewQueue: new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["connector-project"] }) }), storageRoot: join(root, "runtime"), modelConfiguration: async () => null,
      resolveMcpConnection: (id, destination) => id === connectionId && destination === endpoint ? credentialRef : null,
      subscribeMcpConnections: listener => { invalidate = listener; return () => { invalidate = undefined; }; },
      resolveCredential: ref => { if (revokeWhileResolving) invalidate?.(connectionId); return ref === credentialRef ? token : null; } });
    const library = adapter.mcpLibrary!;
    const label = "选定的 MCP 账号  ".repeat(24) + "末尾";
    const typedEndpoint = `HTTP://127.0.0.1:${address.port}/project/../mcp`;
    const saved = await library.save(owner, { expected_version: 0, label: ` ${label} `, transport: "http", enabled: true,
      connect_timeout_ms: 1000, idle_timeout_ms: 1000, endpoint: ` ${typedEndpoint} `, auth: { kind: "connection", connection_id: connectionId } });
    assert.equal(saved.auth_connection_id, connectionId);
    assert.equal(saved.label, label);
    assert.equal(saved.endpoint, typedEndpoint);
    assert.equal(JSON.stringify(saved).includes(token), false);
    await library.control(owner, saved.id, "connect");
    assert.ok(authSeen.includes("Bearer first-mcp-token"));
    await library.control(owner, saved.id, "disconnect");
    token = "rotated-mcp-token";
    await library.control(owner, saved.id, "connect");
    assert.ok(authSeen.includes("Bearer rotated-mcp-token"));
    const listed = (await library.list(owner))[0]!;
    assert.deepEqual([listed.label, listed.endpoint], [label, typedEndpoint]);
    assert.equal(JSON.stringify(listed).includes(token), false);
    await library.control(owner, saved.id, "disconnect");
    const requestsBefore = authSeen.length;
    revokeWhileResolving = true;
    await assert.rejects(library.control(owner, saved.id, "connect"), { code: "agent.mcp_refused", text_key: "workbench.agent-host.error.service-account-changed" });
    assert.equal(authSeen.length, requestsBefore, "revocation during credential resolution must prevent network connection");
    // Replacing the account-backed configuration must not inherit its invalidation.
    await library.save(owner, { id: saved.id, expected_version: 1, label: "公开 MCP", transport: "http", enabled: true,
      connect_timeout_ms: 1000, idle_timeout_ms: 1000, endpoint, auth: { kind: "none" } });
    await library.control(owner, saved.id, "connect");
    assert.equal((await library.list(owner))[0]?.health, "connected");
  } finally {
    await adapter?.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("a local program goes through this computer's proxy and trusts its certificates, added for oneself or for a project", { skip: process.platform === "win32", timeout: 60_000 }, async t => {
  const settings = { HTTPS_PROXY: "http://proxy.corp:8080", NO_PROXY: "corp.com", NODE_EXTRA_CA_CERTS: "/etc/corp.pem", SSL_CERT_FILE: "/etc/corp-bundle.pem" };
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-mcp-network-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "server.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync("env.json", JSON.stringify(process.env));\n${MCP_FIXTURE}`);
  const before = Object.fromEntries(["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "HOST_PRIVATE"].map(name => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  isolateProxyEnvironment(t);
  Object.assign(process.env, settings, { HTTP_PROXY: "http://person:secret@proxy.corp:8080", HOST_PRIVATE: "stays" });
  const received = async () => {
    const env = JSON.parse(await readFile(join(root, "env.json"), "utf8")) as Record<string, string>;
    await rm(join(root, "env.json"));
    return Object.fromEntries([...Object.keys(settings), "HTTP_PROXY", "HOST_PRIVATE"].map(name => [name, env[name]]));
  };
  const expected = { ...settings, HTTP_PROXY: undefined, HOST_PRIVATE: undefined };

  const session = await createMcpClient({ privatePaths: () => [] }).openProgram(join(root, "home"), {
    executable: await realpath(process.execPath), args: ["server.mjs"], cwd: root, environment: {},
    isolation: "if-available", own_folder: "one", max_message_chars: 1_000_000, authorize: () => ({ assertCurrent() {} }),
  });
  await session.close();
  assert.deepEqual(await received(), expected);

  const permissions = testPermissionService({ cautious: [] });
  const adapter = await createPrologueNodeAdapter({
    permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.mcp-network", appVersion: "1.0.0" },
    reviewQueue: new AgentReviewQueue({ permissions }), storageRoot: join(root, "runtime"),
    modelConfiguration: async () => null, resolveCredential: () => "",
  });
  t.after(() => adapter.close());
  const owner = { project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  const saved = await adapter.mcpLibrary!.save(owner, {
    expected_version: 0, label: "Local", transport: "stdio", enabled: true, connect_timeout_ms: 5000, idle_timeout_ms: 5000,
    directory: { canonical_path: root, realpath_verified: true }, executable: process.execPath, argv: ["server.mjs"],
  });
  await adapter.mcpLibrary!.control(owner, saved.id, "connect");
  assert.deepEqual(await received(), expected);
});
