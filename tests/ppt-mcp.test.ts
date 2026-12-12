import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PPT_ACTION_PERMISSIONS, PPT_PROJECT_PLUGIN_ID, PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import { openPptStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { openTestHome } from "./fixtures/test-home.js";
import { slideContent } from "@molis-ai/molis-work-plugin-ppt/contract";
import { residentMcpGrants } from "./fixtures/resident-mcp-grants.js";

// RAC-105-A-16: every MCP client starts a forwarding process, which takes several seconds on a loaded Linux CI runner (30–45 s for the
// whole test at two files at once): the budget only stops a hang, it is not a speed check.
test("PPT standard MCP shares exports, concurrent edits and fixed publication across processes",{timeout:120_000},async t=>{
  const resident=await openTestHome(t),home=resident.home,clients:Client[]=[];
  const projects={a:await resident.createProject('PPT A',[builtinPluginUuid(PPT_PROJECT_PLUGIN_ID)]),b:await resident.createProject('PPT B',[builtinPluginUuid(PPT_PROJECT_PLUGIN_ID)])};
  const grant=residentMcpGrants();
  const connect=async(project:string,access='write')=>{
    const ref=projects[project as keyof typeof projects],actor=`runtime:fixture-${access}`;
    const permissions=access==='read'?['ppt:read']:PPT_ACTION_PERMISSIONS.filter(permission=>permission!=='model:invoke');
    await grant(resident,ref.project_id,actor,'ppt',permissions);
    const client=new Client({name:'external-ppt',version:'1'});clients.push(client);
    const transport=new StdioClientTransport({command:process.execPath,args:['--import','tsx',fileURLToPath(new URL('./fixtures/ppt-mcp-server.ts',import.meta.url)),home,ref.project_id,`fixture-${access}`,ref.database_path,resident.origin],stderr:'pipe'});
    let errors='';transport.stderr?.on('data',data=>{errors+=String(data);});
    try{await client.connect(transport);}catch(error){throw new Error(`${String(error)}\n${errors}`);}return client;
  };
  // W4-6-07 RAC-633-MIG-01 N26: the reset keeps every current tool at version 1.
  const tool=(name:string)=>molisWorkActionToolName({capability_id:`ppt.${name}`});
  const call=async(client:Client,name:string,args:Record<string,unknown>={})=>{
    const result=await client.callTool({name:tool(name),arguments:args});assert.equal(result.isError,false,JSON.stringify(result));return result.structuredContent as any;
  };
  try{
    const writer=await connect('a'),reader=await connect('a','read'),other=await connect('b'),secondWriter=await connect('a');
    // Batch 113 P3a: enabling an MCP client in a space allows reads and ordinary writes by space default; destructive actions still require
    // explicit grants (C-08), and turning off a single write action (`ppt.update`) is an explicit refusal (C-09).
    const readerUpdate=(await resident.inspect('runtime:fixture-read',projects.a.project_id)).filter(view=>view.capability_id==='ppt.update');
    assert.equal(readerUpdate.length,1);
    await resident.revoke('runtime:fixture-read',projects.a.project_id,readerUpdate);
    assert.deepEqual((await writer.listTools()).tools.map(t=>t.name).filter(n=>n.startsWith('molis_work_v1_action_ppt.')).sort(),['list','get','create','update','delete','export','pptx','promote','artifacts.pin','outline','outline_pages','search.entries','subject.read','content.list','content.read','content.receive','content.create'].map(tool).sort());
    // A project named in the arguments is dropped before the handler (W1-b): the deck is made in A, the connection's own project; B sees none.
    let {presentation}=await call(writer,'create',{title:'MCP 演示',project_id:'b'});const id=presentation.id;
    assert.deepEqual((await call(other,'list')).items,[]);
    for(const [client,name,args] of [[other,'get',{id}],[reader,'update',{id,title:'denied'}],[reader,'delete',{id}]] as const)assert.equal((await client.callTool({name:tool(name),arguments:args})).isError,true);
    // Two writers that read the same version both land (decision 70): each save is one whole write, the later title stays.
    const edits=await Promise.all([writer,secondWriter].map((client,index)=>client.callTool({name:tool('update'),arguments:{id,title:`Writer ${index}`,read_version:presentation.version}})));
    assert.equal(edits.filter(result=>result.isError).length,0);
    presentation=(await call(reader,'get',{id})).presentation;assert.equal(presentation.version,3);
    assert.ok(['Writer 0','Writer 1'].includes(presentation.title));
    assert.deepEqual(JSON.parse((await call(reader,'export',{id})).content),{...presentation,slides:presentation.slides.map(slideContent)});
    const db=openPartitionLibraryDatabase(home,projects.a.project_id, PPT_PLUGIN_ID);
    try{
      const sentinel = (await call(writer, 'create', { title: 'Constraint fixture' })).presentation;
      const fixedSentinel = (await call(writer, 'promote', { id: sentinel.id })).presentation;
      db.exec("CREATE UNIQUE INDEX fail_ppt_mcp ON presentations ((1)) WHERE artifact_version > 0");
      assert.equal((await writer.callTool({name:tool('promote'),arguments:{id}})).isError,true);
      assert.deepEqual((await call(reader,'get',{id})).presentation,presentation);
      const current=(await call(reader,'get',{id})).presentation;
      presentation=(await call(writer,'update',{id,read_version:current.version,title:'Later edit',slides:[{id:'original-slide',title:'保留页',bullets:['真实内容'],notes:'两行\n备注'}]})).presentation;
      db.exec('DROP INDEX fail_ppt_mcp');
      await call(writer, 'delete', { id: fixedSentinel.id });
    }finally{db.close();}
    await writer.close();await secondWriter.close();const restarted=await connect('a');
    const recovered=await call(restarted,'promote',{id});
    assert.equal(recovered.recovered,false);assert.equal(recovered.artifact.version,1);assert.equal(recovered.presentation.title,'Later edit');
    const project=new LocalProjectDatabase(projects.a.database_path);
    try{const library=openProjectVersionStores(project);const artifact = library.artifacts.query.getArtifactVersion(projects.a.project_id, { version_uuid: recovered.artifact.version_uuid })!;
      assert.equal((artifact.payload as { title: string }).title, 'Later edit');
      assert.deepEqual(library.artifacts.query.listArtifactVersions(projects.a.project_id, artifact.artifact_id), [artifact]);
    }finally{project.close();}
    const store=openPptStore(home, projects.a.project_id);try{assert.deepEqual(store.get(id),recovered.presentation);}finally{store.close();}
    const exported=await call(reader,'export',{id});assert.deepEqual(JSON.parse(exported.content),{...recovered.presentation,slides:recovered.presentation.slides.map(slideContent)});
    await call(restarted,'delete',{id});assert.deepEqual((await call(reader,'list')).items,[]);
  }finally{await Promise.all(clients.map(client=>client.close()));}
});
