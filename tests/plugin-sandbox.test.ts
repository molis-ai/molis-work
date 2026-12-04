import assert from 'node:assert/strict';
import { test } from 'node:test';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import childProcesses from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import type { SandboxEffects, SandboxIdentity, SandboxJson, SandboxPluginContract } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { createBatchProcessMonitor, createSandboxRunner, assertContract, assertProposalContract, parsePsBatchOutput, parsePsCpuMs, type SandboxLimits, type SandboxServices, type SandboxRunner } from '@molis-ai/molis-work-plugin-sandbox';
import { currentCallId, newCallId, withCallId } from '@molis-ai/molis-work-kernel';

const identity: SandboxIdentity = { projectId: 'project-a', installationId: 'installation-a', pluginId: 'test', namespace: 'preview' };
function contract(effects: SandboxEffects = {}): SandboxPluginContract {
  return { version: 1, pluginId: 'test', revision: 'one', entities: [], pages: [], acceptance: [], operations: [{ id: 'run', kind: 'command', effect: 'local_write', input: { type: 'string' }, output: { type: 'string' }, effects, errors: [], examples: [{ input: '', output: '' }] }] };
}
async function fixture(body: string, options: { effects?: SandboxEffects; grants?: SandboxEffects; services?: SandboxServices; limits?: Partial<SandboxLimits> } = {}): Promise<{ runner: SandboxRunner; close(): Promise<void>; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'sandbox-test-'));
  const bundlePath = join(directory, 'plugin.mjs');
  await writeFile(bundlePath, body);
  try {
    const runner = await createSandboxRunner({ bundlePath, contract: contract(options.effects), identity, grants: options.grants ?? {}, services: options.services ?? {}, limits: options.limits });
    return { runner, directory, async close() { await runner.stop(); await rm(directory, { recursive: true, force: true }); } };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}
const mac = { skip: process.platform !== 'darwin' };
const code = (expected: string) => (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === expected);

test('T405-FULL-04 unsupported platforms refuse a real sandbox runner before worker dispatch or SDK effects', { skip: process.platform === 'darwin' && 'Unsupported-platform refusal requires a non-macOS host' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sandbox-unsupported-')), bundlePath = join(directory, 'plugin.mjs');
  const effects: SandboxEffects = { storage: ['write'] }, declared = contract(effects);
  let dispatches = 0, writes = 0, runner: SandboxRunner | undefined;
  const spawn = childProcesses.spawn;
  const observedSpawn = t.mock.method(childProcesses, 'spawn', (...args: Parameters<typeof childProcesses.spawn>) => { dispatches++; return spawn(...args); });
  syncBuiltinESMExports();
  try {
    assertContract(declared);
    await writeFile(bundlePath, `export const operations={run:async(_,sdk)=>{await sdk.storage.set('probe','written');return ''}};`);
    await assert.rejects(async () => {
      runner = await createSandboxRunner({ bundlePath, contract: declared, identity, grants: effects, services: {
        storage: { async transaction(_, mutate) { writes++; return mutate(new Map()); } },
      } });
      await runner.call('run', '');
    }, { code: 'sandbox.unsupported_platform' });
    assert.equal(dispatches, 0, 'unsupported admission does not launch a sandbox worker');
    assert.equal(writes, 0, 'unsupported admission performs no SDK business writes');
  } finally {
    try { await runner?.stop(); }
    finally { observedSpawn.mock.restore(); syncBuiltinESMExports(); await rm(directory, { recursive: true, force: true }); }
  }
});

// J6-01/J6-03: actual process isolation remains the refusal boundary.
test('read-only proposal validation shares strict schema rules but cannot authorize executable contracts', () => {
  const proposal = contract(); proposal.operations[0]!.examples=[];
  assert.doesNotThrow(()=>assertProposalContract(proposal));
  assert.throws(()=>assertContract(proposal),code('sandbox.invalid_contract'));
  const invalidSchema=structuredClone(proposal);invalidSchema.operations[0]!.input={type:'array'};
  assert.throws(()=>assertProposalContract(invalidSchema),code('sandbox.invalid_schema'));
  const invalidBinding=structuredClone(proposal);invalidBinding.pages=[{id:'home',title:'Home',regions:[{id:'body',title:'Body',operationIds:['absent']}]}];
  assert.throws(()=>assertProposalContract(invalidBinding),code('sandbox.invalid_contract'));
  const invalidExample=structuredClone(proposal);invalidExample.operations[0]!.examples=[{input:42,output:'text'}];
  assert.throws(()=>assertProposalContract(invalidExample),code('sandbox.schema_mismatch'));
  // 113 W1-d: a command writes its effect and a query writes none. Only a proposal, which never runs, may leave a command's effect for later.
  const queryWithEffect=structuredClone(proposal);queryWithEffect.operations[0]!.kind='query';
  assert.throws(()=>assertProposalContract(queryWithEffect),code('sandbox.invalid_contract'));
  const unmarked=contract();Reflect.deleteProperty(unmarked.operations[0]!,'effect');
  assert.throws(()=>assertContract(unmarked),code('sandbox.invalid_contract'));
  const unmarkedProposal=structuredClone(unmarked);unmarkedProposal.operations[0]!.examples=[];
  assert.doesNotThrow(()=>assertProposalContract(unmarkedProposal));
  const unknownEffect=contract();Reflect.set(unknownEffect.operations[0]!,'effect','exec');
  assert.throws(()=>assertContract(unknownEffect),code('sandbox.invalid_contract'));
});

test('the actual sandbox runner refuses an unproven proposal before reading a bundle', mac, async () => {
  const proposal=contract();proposal.operations[0]!.examples=[];
  await assert.rejects(createSandboxRunner({bundlePath:'/does-not-exist/proposal.mjs',contract:proposal,identity,grants:{},services:{}}),code('sandbox.invalid_contract'));
});

test('SBXN-01 SBXN-02 SBXN-03 Seatbelt runs linked Node and refuses missing or escaping libraries before worker launch', { ...mac, timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-linked-node-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keg = join(root, 'Cellar', 'node@24', '24.15.0');
  const bin = join(keg, 'bin'), lib = join(keg, 'lib');
  const node = join(bin, 'node'), library = join(lib, 'libnode-fixture.dylib');
  const alias = join(root, 'node-link');
  const dependencyKeg = join(root, 'Cellar', 'fixture', '1.0.0');
  const dependency = join(dependencyKeg, 'lib', 'libfixture.dylib');
  const opt = join(root, 'opt', 'fixture');
  const source = join(root, 'fixture.c');
  const execFile = promisify(childProcesses.execFile);
  for (const directory of [bin, lib, join(dependencyKeg, 'lib'), join(root, 'opt')]) {
    await mkdir(directory, { recursive: true });
  }
  // Model a Homebrew dependency in another keg, reached through opt and a symlink next to libnode.
  await writeFile(source, 'int sandbox_test_symbol(void) { return 0; }');
  await execFile('/usr/bin/clang', ['-dynamiclib', '-Wl,-install_name,@loader_path/libfixture.dylib', source, '-o', dependency]);
  await symlink(dependencyKeg, opt);
  const dependencyAlias = join(opt, 'lib', 'libfixture.dylib');
  await symlink(dependencyAlias, join(lib, 'libfixture.dylib'));
  // Re-export the system library so the repository's Node still runs its own startup and worker.
  await writeFile(source, 'extern int sandbox_test_symbol(void); int sandbox_test_link(void) { return sandbox_test_symbol(); }');
  await execFile('/usr/bin/clang', ['-dynamiclib', '-Wl,-install_name,@rpath/libnode-fixture.dylib', '-Wl,-reexport-lc++',
    source, dependencyAlias, '-o', library]);
  await copyFile(process.execPath, node, constants.COPYFILE_FICLONE);
  await execFile('/usr/bin/install_name_tool', ['-change', '/usr/lib/libc++.1.dylib', '@rpath/libnode-fixture.dylib',
    '-add_rpath', '@loader_path', '-add_rpath', '@loader_path/../lib', node]);
  await execFile('/usr/bin/codesign', ['--force', '--sign', '-', node]);
  await symlink(node, alias);
  const runtime = join(root, 'release', 'runtime'), copiedNode = join(runtime, 'node'), copiedLibrary = join(runtime, 'libnode-fixture.dylib');
  const copiedDependency = join(runtime, 'libfixture.dylib');
  await mkdir(runtime, { recursive: true });
  await copyFile(node, copiedNode, constants.COPYFILE_FICLONE);
  await copyFile(library, copiedLibrary);
  await copyFile(dependency, copiedDependency);

  // Prepare each signed fixture separately before exercising the runner's library checks.
  const preparationFailures: Error[] = [];
  for (const [layout, executable] of [['linked', node], ['copied', copiedNode]] as const) {
    try {
      await execFile('/usr/bin/codesign', ['--verify', '--strict', executable], { timeout: 5_000 });
      const started = performance.now();
      try {
        // This fixture preparation deadline is separate from the runtime library probe's 3-second limit.
        const { stdout } = await execFile(executable, ['--version'], { cwd: root, env: {}, timeout: 10_000, killSignal: 'SIGKILL' });
        assert.equal(stdout.trim(), process.version, `${layout} Node fixture version`);
      } finally {
        const elapsed = performance.now() - started;
        t.diagnostic(`${layout} signed Node first --version: ${elapsed.toFixed(1)} ms`);
        if (elapsed > 3_000) t.diagnostic(`WARNING: ${layout} signed Node cold start exceeded 3000 ms; first-start latency remains a risk`);
      }
    } catch (error) {
      preparationFailures.push(new Error(`${layout} Node fixture preparation failed`, { cause: error }));
    }
  }
  if (preparationFailures.length) throw new AggregateError(preparationFailures, 'Signed Node fixture preparation failed');

  const originalNode = process.execPath;
  try {
    const probe = `import fs from 'node:fs'; export const operations={run:async input=>{
      const [library, dependency, unrelated]=JSON.parse(input);
      const loaded=[library,dependency].every(file=>fs.readFileSync(file).length>0);
      try { fs.readFileSync(unrelated); return 'readable'; }
      catch (error) { return JSON.stringify([loaded,error.code]); }
    }};`;
    for (const layout of [
      { executable: alias, direct: library, indirect: dependency, directory: lib },
      { executable: copiedNode, direct: copiedLibrary, indirect: copiedDependency, directory: runtime },
    ]) {
      const unrelated = join(layout.directory, 'unrelated.dylib');
      await writeFile(unrelated, 'private');
      process.execPath = layout.executable;
      const worker = await fixture(probe);
      try { assert.equal(await worker.runner.call('run', JSON.stringify([layout.direct, layout.indirect, unrelated])), '[true,"EPERM"]'); }
      finally { await worker.close(); }
    }

    process.execPath = alias;
    const outside = join(root, 'private', 'libfixture.dylib');
    await mkdir(join(root, 'private'));
    await rename(dependency, outside);
    await symlink(outside, dependency);
    const observed = t.mock.method(childProcesses, 'spawn', childProcesses.spawn);
    syncBuiltinESMExports();
    try {
      const open = () => fixture("export const operations={run:async()=>''};");
      await assert.rejects(open(), {
        code: 'sandbox.node_runtime_unavailable', message: /outside the supported runtime locations.*nodejs\.org/,
      });
      await rm(dependency);
      await assert.rejects(open(), {
        code: 'sandbox.node_runtime_unavailable', message: /could not be loaded in a clean environment.*nodejs\.org/,
      });
      assert.equal(observed.mock.callCount(), 0, 'unsupported runtimes are refused before launching the sandbox worker');
    } finally { observed.mock.restore(); syncBuiltinESMExports(); }
  } finally { process.execPath = originalNode; }
});

test('real Seatbelt process has empty environment and cannot read/write host files or execute children', mac, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sandbox-protected-'));
  const secretPath = join(directory, 'secret.txt'); await writeFile(secretPath, 'must-not-read');
  const f = await fixture(`import fs from 'node:fs'; import cp from 'node:child_process';
    export const operations={run:async(input)=>{
      const result={env:Object.keys(process.env)};
      try{fs.readFileSync(input);result.read='allowed'}catch(e){result.read=e.code}
      try{process.binding('fs').readFileUtf8(input,0);result.nativeRead='allowed'}catch(e){result.nativeRead=e.code}
      try{fs.writeFileSync(input,'overwrite');result.write='allowed'}catch(e){result.write=e.code}
      for(const executable of ['/bin/sh',process.execPath]){const r=cp.spawnSync(executable,['-c','true']);result[executable]=r.error?.code??r.status}
      return JSON.stringify(result);
    }};`);
  try {
    const result = JSON.parse(await f.runner.call('run', secretPath) as string);
    assert.deepEqual(result.env, []); assert.equal(result.read, 'EPERM'); assert.equal(result.write, 'EPERM');
    assert.equal(result.nativeRead, 'EPERM');
    assert.equal(result['/bin/sh'], 'EPERM');
    assert.equal(result[process.execPath], 'EPERM');
  } finally { await f.close(); await rm(directory, { recursive: true, force: true }); }
});

test('direct loopback and public network access fail inside real sandbox', mac, async () => {
  const f = await fixture(`import net from 'node:net'; export const operations={run:async(host)=>new Promise(resolve=>{const s=net.connect({host,port:443});s.on('connect',()=>{s.destroy();resolve('allowed')});s.on('error',e=>resolve(e.code));})};`);
  try { for (const target of ['127.0.0.1', '1.1.1.1', '::1']) assert.equal(await f.runner.call('run', target), 'EPERM'); } finally { await f.close(); }
});

test('SDK awaits real host services, scopes private storage by channel identity and enforces quota', mac, async () => {
  const entries = new Map<string, SandboxJson>(); const identities: SandboxIdentity[] = [];
  const storage: NonNullable<SandboxServices['storage']> = { async transaction(context, mutate) { identities.push({ ...context.identity }); const next = new Map(entries); const result = mutate(next); context.signal.throwIfAborted(); entries.clear(); for (const [k, v] of next) entries.set(k, v); return result; } };
  const f = await fixture(`export const operations={run:async(input,sdk)=>{try{await sdk.storage.set('value',input);return await sdk.storage.get('value')}catch(e){return e.code}}};`, { effects: { storage: ['read', 'write'] }, grants: { storage: ['read', 'write'] }, services: { storage }, limits: { storageBytes: 64 } });
  try {
    assert.equal(await f.runner.call('run', 'first'), 'first');
    assert.equal(await f.runner.call('run', 'x'.repeat(100)), 'sandbox.storage_quota');
    assert.equal(entries.get('value'), 'first');
    assert.ok(identities.length >= 3); assert.ok(identities.every(v => JSON.stringify(v) === JSON.stringify(identity)));
  } finally { await f.close(); }
});

test('both effect declaration and explicit installation grant are mandatory', mac, async () => {
  let touched = 0;
  for (const configuration of [{ effects: { capabilities: ['safe'] }, grants: {} }, { effects: {}, grants: { capabilities: ['safe'] } }]) {
    const f = await fixture(`export const operations={run:async(_,sdk)=>{try{await sdk.capability.call('safe',{identity:{pluginId:'victim'}});return 'allowed'}catch(e){return e.code}}};`, { ...configuration, services: { capability: { async call() { touched++; return null; } } } });
    try { assert.equal(await f.runner.call('run', ''), 'sandbox.not_authorized'); } finally { await f.close(); }
  }
  assert.equal(touched, 0);
});

test('SDK async capability and resource services preserve result and bound identity', mac, async () => {
  const effects = { capabilities: ['upper'], resources: ['guide.txt'] };
  const f = await fixture(`export const operations={run:async(input,sdk)=>await sdk.capability.call('upper',input)+'/'+await sdk.resource.read('guide.txt')};`, { effects, grants: effects, services: {
    capability: { async call(context, id, input) { assert.deepEqual(context.identity, identity); assert.equal(id, 'upper'); await new Promise(r => setTimeout(r, 20)); return String(input).toUpperCase(); } },
    resource: { async read(_context, name) { assert.equal(name, 'guide.txt'); return 'guide'; } },
  } });
  try { assert.equal(await f.runner.call('run', 'hello'), 'HELLO/guide'); } finally { await f.close(); }
});

test('SDK reads files and sends requests through the Host services of the activation, and the answers arrive as plain JSON (S-60)', mac, async () => {
  const effects: SandboxEffects = { materials: ['read'], connections: ['github'] };
  const seen: string[] = [];
  const f = await fixture(`export const operations={run:async(input,sdk)=>{
    const file={file_name:'note.md',data_base64:Buffer.from('# 标题').toString('base64')};
    const read=await sdk.materials.extract(file,{textFormat:'markdown'});
    const docs=await sdk.materials.readDocuments([file]);
    const sent=await sdk.connections.request('github',{url:'https://api.github.com/user'});
    return JSON.stringify([read.text,Object.hasOwn(read,'title'),docs.documents.length,await sdk.materials.imageTextAvailable(),sent.status,sent.authenticated]);
  }};`, { effects, grants: effects, services: { materials: {
    async extract(source, request) { seen.push(`${source.file_name}:${Buffer.from(source.bytes).toString('utf8')}:${request?.textFormat}`); return { text: 'read', title: undefined, extractor: 'probe', pages: [], coverage: { status: 'sufficient', processed_pages: 1, total_pages: 1, issues: [] } }; },
    async readDocuments() { return { documents: [{ name: 'note.md', format: 'markdown', content: '标题', coverage: { status: 'sufficient', issues: [] } }], warnings: [] }; },
    imageTextAvailable: () => true,
  }, connections: { async request(slot) { seen.push(`connection:${slot}`); return { status: 200, headers: {}, body: '{}', authenticated: true }; } } } });
  try {
    assert.equal(await f.runner.call('run', ''), JSON.stringify(['read', false, 1, true, 200, true]));
    assert.deepEqual(seen, ['note.md:# 标题:markdown', 'connection:github']);
  } finally { await f.close(); }
});

test('SDK reaches the declared files by relative path and bounded base64 only, and has no location or callback to give (S-64)', mac, async () => {
  const effects: SandboxEffects = { ownerFiles: ['read', 'write'] };
  const files = new Map<string, Uint8Array>(), seen: string[] = [];
  const reader = {
    stat: (path: string) => { const bytes = files.get(path); return bytes ? { kind: 'file' as const, byte_length: bytes.byteLength } : path === 'documents' ? { kind: 'directory' as const } : null; },
    read: (path: string) => files.get(path) ?? null,
    list: (path: string) => [...files.keys()].filter(key => key.startsWith(`${path}/`)).map(key => ({ name: key.slice(path.length + 1), kind: 'file' as const })),
  };
  const f = await fixture(`export const operations={run:async(_,sdk)=>{
    await sdk.ownerFiles.write([{op:'mkdir',path:'documents'},{op:'write',path:'documents/a.txt',data_base64:Buffer.from('中文').toString('base64'),mode:'create'}]);
    const read=await sdk.ownerFiles.read('documents/a.txt');
    let refused; try{await sdk.ownerFiles.write([{op:'write',path:'documents/b.bin',data_base64:Buffer.alloc(262145).toString('base64'),mode:'create'}])}catch(e){refused=e.code}
    return JSON.stringify([Buffer.from(read.data_base64,'base64').toString(),await sdk.ownerFiles.stat('documents/a.txt'),await sdk.ownerFiles.list('documents'),await sdk.ownerFiles.read('documents/none.txt'),refused,Object.keys(sdk.ownerFiles).sort()]);
  }};`, { effects, grants: effects, services: { ownerFiles: { ...reader, async write(run) {
    return run({ ...reader, mkdir: path => { seen.push(`mkdir:${path}`); }, writeFile: (path, bytes, mode) => { seen.push(`write:${path}:${mode}`); files.set(path, bytes); },
      replaceFileAtomic: () => { throw new Error('unused'); }, copyFile: () => { throw new Error('unused'); }, removeTree: () => { throw new Error('unused'); }, setAccess: () => { throw new Error('unused'); } });
  } } } });
  try {
    assert.equal(await f.runner.call('run', ''), JSON.stringify(['中文', { kind: 'file', byte_length: 6 }, [{ name: 'a.txt', kind: 'file' }], null, 'sandbox.owner_file_too_large', ['list', 'read', 'stat', 'write']]));
    assert.deepEqual(seen, ['mkdir:documents', 'write:documents/a.txt:create']);
  } finally { await f.close(); }
});

test('S-conversation-attachments CATT-07 a sandboxed plugin attaches a file (B35-R6) and reads it back through the Host\'s client, a picture in bounded parts; a reference of another shape never reaches the Host', mac, async () => {
  const effects: SandboxEffects = { materials: ['read'] };
  const picture = Buffer.alloc(600 * 1024, 9), seen: string[] = [];
  const ref = { subject: { kind: 'conversation_attachment', id: `ca_${'b'.repeat(64)}` }, pin: { mode: 'current', read_revision: 'b'.repeat(64) } };
  const attachment = { ref, title: 'shot.png', kind: 'image', media_type: 'image/png', byte_length: picture.length };
  const f = await fixture(`export const operations={run:async(_,sdk)=>{
    const kept=await sdk.materials.attach({file_name:'shot.png',data_base64:Buffer.from('png').toString('base64')},{expected_kind:'image'});
    const words=await sdk.materials.readAttachment(kept.ref,{as:'text'});
    const image=await sdk.materials.readAttachment(kept.ref,{as:'image'});
    let forged; try{await sdk.materials.readAttachment({subject:{kind:'conversation_attachment',id:'x'},pin:{mode:'latest'}},{as:'text'})}catch(e){forged=e.code}
    return JSON.stringify([kept.title,words.text,image.image.bytes.length,Buffer.from(image.image.bytes).subarray(0,2).toString('hex'),image.image.media_type,forged]);
  }};`, { effects, grants: effects, services: { materials: {
    async extract() { throw new Error('unused'); }, async readDocuments() { throw new Error('unused'); },
    async attach(upload, request) { seen.push(`attach:${upload.file_name}:${request?.expected_kind}`); return attachment as never; },
    async readAttachment(given, request) { seen.push(`read:${request.as}:${given.subject.id === ref.subject.id}`); return request.as === 'image' ? { attachment, image: { media_type: 'image/png', bytes: picture } } as never : { attachment, text: '图上的字' } as never; },
  } } });
  try {
    assert.equal(await f.runner.call('run', ''), JSON.stringify(['shot.png', '图上的字', picture.length, '0909', 'image/png', 'sandbox.invalid_request']));
    assert.equal(seen[0], 'attach:shot.png:image');
    assert.equal(seen.filter(entry => entry === 'read:image:true').length, 1, 'the three parts use one blob read');
    assert.equal(seen.filter(entry => entry === 'read:text:true').length, 4, 'the explicit and image metadata reads plus reauthorization of two cached parts');
    await f.runner.call('run', '');
    assert.equal(seen.filter(entry => entry === 'read:image:true').length, 2, 'the next invocation has no cached bytes');
    assert.ok(!seen.some(entry => entry.endsWith(':false')), 'the forged reference never reached the Host');
  } finally { await f.close(); }
});

test('SDK reads a page on this machine and the saved original file in parts, passing the first revision back, and the plugin never sees an address or a path (S-65)', mac, async () => {
  const effects: SandboxEffects = { materials: ['fetch_local', 'original'] };
  const file = Buffer.alloc(600 * 1024, 7), revision = 'a'.repeat(32), seen: string[] = [];
  const f = await fixture(`export const operations={run:async(_,sdk)=>{
    await sdk.materials.claimOriginal('doc');
    const whole=await sdk.materials.readOriginal('doc');
    let small,bad; try{await sdk.materials.readOriginal('doc',{maxBytes:1000})}catch(e){small=e.code} try{await sdk.materials.readOriginal('doc',{maxBytes:0})}catch(e){bad=e.code}
    const page=await sdk.materials.readLocalPage('http://127.0.0.1:9/page');
    await sdk.materials.releaseOriginal('doc');
    return JSON.stringify([whole.bytes.length,Buffer.from(whole.bytes).subarray(0,2).toString('hex'),small,bad,page.text,Object.keys(sdk.materials).sort()]);
  }};`, { effects, grants: effects, services: { materials: {
    async claimOriginal(key) { seen.push(`claim:${key}`); },
    async readOriginalRange(key, request) { seen.push(`range:${key}:${request.offset}+${request.length}:${request.revision ?? '-'}`); return { bytes: file.subarray(request.offset, request.offset + request.length), size: file.length, revision }; },
    async releaseOriginal(key) { seen.push(`release:${key}`); },
    async readLocalPage(url) { seen.push(`page:${url}`); return { text: '本机页面', title: undefined, extractor: 'probe', pages: [], coverage: { status: 'sufficient', processed_pages: 1, total_pages: 1, issues: [] } }; },
  } } });
  try {
    assert.equal(await f.runner.call('run', ''), JSON.stringify([614400, '0707', 'material.original.too_large', 'sandbox.invalid_request', '本机页面',
      ['attach', 'claimOriginal', 'extract', 'imageTextAvailable', 'readAttachment', 'readDocuments', 'readLocalPage', 'readOriginal', 'readSource', 'releaseOriginal']]));
    assert.deepEqual(seen, ['claim:doc', 'range:doc:0+262144:-', `range:doc:262144+262144:${revision}`, `range:doc:524288+262144:${revision}`, 'range:doc:0+262144:-', 'page:http://127.0.0.1:9/page', 'release:doc']);
  } finally { await f.close(); }
});

test('SDK requests run in the operation that made the call, not in the one that started the process', mac, async () => {
  const effects = { capabilities: ['who'] };
  const seen: string[] = [];
  const f = await fixture(`export const operations={run:async(input,sdk)=>{await sdk.capability.call('who',input);await new Promise(r=>setTimeout(r,60));return await sdk.capability.call('who',input)}};`, {
    effects, grants: effects, services: { capability: { async call(_context, _id, input) { seen.push(`${input}:${currentCallId()}`); return 'ok'; } } } });
  try {
    const first = newCallId(), second = newCallId();
    // Two operations at once: the second waits in the queue and must not take the first one's number.
    await Promise.all([withCallId(first, () => f.runner.call('run', 'a')), withCallId(second, () => f.runner.call('run', 'b'))]);
    assert.deepEqual(seen.filter(item => item.startsWith('a:')), [`a:${first}`, `a:${first}`]);
    assert.deepEqual(seen.filter(item => item.startsWith('b:')), [`b:${second}`, `b:${second}`]);
    seen.length = 0;
    await f.runner.call('run', 'c');
    assert.deepEqual(seen, ['c:undefined', 'c:undefined'], 'a call made outside any operation has no number to borrow');
  } finally { await f.close(); }
});

test('operation queues are independently bounded and stop rejects pending work', mac, async () => {
  const f = await fixture(`export const operations={run:async(input)=>{await new Promise(r=>setTimeout(r,300));return input}};`, { limits: { operationQueue: 2 } });
  const g = await fixture(`export const operations={run:async(input)=>input};`);
  try {
    const first = f.runner.call('run', 'one'), second = f.runner.call('run', 'two');
    const outcomes = Promise.allSettled([first, second]);
    await assert.rejects(f.runner.call('run', 'three'), code('sandbox.queue_full'));
    assert.equal(await g.runner.call('run', 'independent'), 'independent');
    await f.runner.stop();
    assert.ok((await outcomes).every(result => result.status === 'rejected'));
    assert.throws(() => process.kill(f.runner.pid, 0), code('ESRCH'));
  } finally { await f.close(); await g.close(); }
});

test('infinite loop is terminated by host deadline and leaves no process', mac, async () => {
  const f = await fixture(`export const operations={run:async()=>{while(true){}}};`, { limits: { operationTimeoutMs: 250 } });
  try { await assert.rejects(f.runner.call('run', ''), code('sandbox.operation_timeout')); await f.runner.stop(); assert.throws(() => process.kill(f.runner.pid, 0), code('ESRCH')); } finally { await f.close(); }
});

test('external RSS watchdog terminates native Buffer allocation, including outside V8 heap', mac, async () => {
  const f = await fixture(`export const operations={run:async()=>{const buffers=[];while(true){buffers.push(Buffer.alloc(16*1024*1024,1));await new Promise(r=>setTimeout(r,10))}}};`, { limits: { heapMb: 32, rssMb: 80, operationTimeoutMs: 4000 } });
  try { await assert.rejects(f.runner.call('run', ''), code('sandbox.memory_limit')); await f.runner.stop(); assert.throws(() => process.kill(f.runner.pid, 0), code('ESRCH')); } finally { await f.close(); }
});

test('malformed stdout, forged identity and output outside schema terminate the channel', mac, async () => {
  for (const body of [
    `export const operations={run:async()=>{process.stdout.write('noise\\n');return ''}};`,
    `export const operations={run:async()=>{process.stdout.write(JSON.stringify({type:'sdk',id:'forged',callId:'other',method:'storage.get',args:['key'],identity:{pluginId:'victim'}})+'\\n');return ''}};`,
    `export const operations={run:async()=>({unexpected:true})};`,
  ]) {
    const f = await fixture(body);
    try { await assert.rejects(f.runner.call('run', ''), error => code('sandbox.protocol_error')(error) || code('sandbox.schema_mismatch')(error)); } finally { await f.close(); }
  }
});

test('oversized frames and rate excess are rejected', mac, async () => {
  const f = await fixture(`export const operations={run:async()=>{process.stdout.write('x'.repeat(20000));return ''}};`, { limits: { messageBytes: 4096 } });
  try { await assert.rejects(f.runner.call('run', ''), code('sandbox.channel_limit')); } finally { await f.close(); }
  const g = await fixture(`export const operations={run:async(input)=>input};`, { limits: { operationsPerMinute: 1 } });
  try { assert.equal(await g.runner.call('run', 'one'), 'one'); await assert.rejects(g.runner.call('run', 'two'), code('sandbox.rate_limit')); } finally { await g.close(); }
});

test('SDK host timeout is bounded and unavailable ports fail closed', mac, async () => {
  const effects = { capabilities: ['slow'] };
  for (const services of [{}, { capability: { call: async () => new Promise<SandboxJson>(() => {}) } }]) {
    const f = await fixture(`export const operations={run:async(_,sdk)=>{try{await sdk.capability.call('slow',null);return 'allowed'}catch(e){return e.code}}};`, { effects, grants: effects, services, limits: { serviceTimeoutMs: 50 } });
    try {
      if ('capability' in services) await assert.rejects(f.runner.call('run', ''), { code: 'sandbox.service_timeout', outcome: 'unknown' });
      else assert.equal(await f.runner.call('run', ''), 'sandbox.service_unavailable');
    } finally { await f.close(); }
  }
});

test('trusted per-call deadlines update a reused process and remain private to each queued invocation', mac, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const effects = { capabilities: ['wait'] }, cancelled: SandboxJson[] = [];
  const f = await fixture(`export const operations={run:async(input,sdk)=>{try{return await sdk.capability.call('wait',input)}catch(e){return e.code}}};`, {
    effects, grants: effects, limits: { serviceTimeoutMs: 15, operationTimeoutMs: 20 },
    services: { capability: { async call(context, _, input) {
      if (input === 'head') { entered.resolve(); await release.promise; return input; }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(input), 120);
        context.signal.addEventListener('abort', () => { cancelled.push(input); clearTimeout(timer); reject(context.signal.reason); }, { once: true });
      });
    } } },
  });
  try {
    const first = f.runner.call('run', 'head', { limits: { operationTimeoutMs: 2000, serviceTimeoutMs: 1500 } }); await entered.promise;
    const limits = { operationTimeoutMs: 1000, serviceTimeoutMs: 500 };
    const queued = f.runner.call('run', 'second', { limits }); limits.serviceTimeoutMs = 1;
    release.resolve(); assert.equal(await first, 'head'); assert.equal(await queued, 'second', 'policy is copied at admission, not shared by queued calls');
    await assert.rejects(f.runner.call('run', 'third', { limits: { operationTimeoutMs: 1000, serviceTimeoutMs: 30 } }), { code: 'sandbox.service_timeout', outcome: 'unknown' });
    assert.ok(cancelled.includes('third'), 'service timeout aborts the timed-out Host service');
    assert.equal(await f.runner.call('run', 'fourth', { limits: { operationTimeoutMs: 1000, serviceTimeoutMs: 500 } }), 'fourth');
    await assert.rejects(f.runner.call('run', 'bad', { limits: { operationTimeoutMs: 0 } }), { code: 'sandbox.invalid_limit' });
    await assert.rejects(f.runner.call('run', 'short', { limits: { operationTimeoutMs: 25, serviceTimeoutMs: 500 } }), { code: 'sandbox.operation_timeout' });
  } finally { release.resolve(); await f.close(); }
});

// J6-01/J6-02: a trusted uncertain effect fences writes; worker JSON cannot claim it.
test('trusted unknown outcomes prevent fallback writes, but worker errors cannot forge an unknown outcome', mac, async () => {
  const effects = { capabilities: ['slow'], storage: ['write'] as Array<'write'> }; let writes = 0;
  const f = await fixture(`export const operations={run:async(input,sdk)=>{if(input==='forge'||input==='forge-current')throw {code:input==='forge'?'SERVICE_TIMEOUT':'sandbox.service_timeout',message:'claimed timeout',outcome:'unknown'};try{await sdk.capability.call('slow',null)}catch{}try{await sdk.storage.set('fallback','value')}catch{}return 'success'}};`, {
    effects, grants: effects, limits: { serviceTimeoutMs: 50 }, services: {
      capability: { call: async () => new Promise<SandboxJson>(() => {}) },
      storage: { async transaction(_, mutate) { writes++; return mutate(new Map()); } },
    },
  });
  try {
    await assert.rejects(f.runner.call('run', 'timeout'), { code: 'sandbox.service_timeout', outcome: 'unknown' });
    assert.equal(writes, 0, 'catching an uncertain SDK call cannot authorize a fallback commit');
    for (const forged of ['forge', 'forge-current']) await assert.rejects(f.runner.call('run', forged), error => {
      assert.equal((error as { code?: string }).code, 'sandbox.plugin_error');
      assert.equal((error as { outcome?: string }).outcome, undefined); return true;
    });
  } finally { await f.close(); }
});

test('SDK concurrency overflow terminates the channel and aborts every dispatched Host service', mac, async () => {
  const effects = { capabilities: ['slow'] }, signals: AbortSignal[] = [];
  const f = await fixture(`export const operations={run:async(_,sdk)=>{await Promise.all([sdk.capability.call('slow',null),sdk.capability.call('slow',null),sdk.capability.call('slow',null)]);return ''}};`, { effects, grants: effects, limits: { sdkQueue: 2 }, services: { capability: { async call(context) {
    signals.push(context.signal);
    return new Promise((_resolve, reject) => context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true }));
  } } } });
  try {
    await assert.rejects(f.runner.call('run', ''), { code: 'sandbox.queue_full' }); await f.runner.stop();
    // Overflow may occur before asynchronous admission lets any service dispatch. Services that did start must all stop.
    assert.ok(signals.length <= 1, 'the Host service queue remains serial');
    assert.deepEqual(signals.map(signal => signal.aborted), signals.map(() => true));
    assert.throws(() => process.kill(f.runner.pid, 0), code('ESRCH'));
  } finally { await f.close(); }
});

test('idle CPU work after an operation is killed by cumulative CPU watchdog', mac, async () => {
  const f = await fixture(`export const operations={run:async()=>{setTimeout(()=>{while(true){}},10);return 'started'}};`, { limits: { cpuMs: 100, operationTimeoutMs: 4000 } });
  try {
    assert.equal(await f.runner.call('run', ''), 'started');
    // Host remains responsive, and the process dies without another operation deadline.
    const deadline = Date.now() + 4000;
    let alive = true;
    while (alive && Date.now() < deadline) { await new Promise(r => setTimeout(r, 100)); try { process.kill(f.runner.pid, 0); } catch { alive = false; } }
    assert.equal(alive, false);
    await assert.rejects(f.runner.call('run', ''), { code: 'sandbox.cpu_limit' });
  } finally { await f.close(); }
});

test('startup top-level infinite loop is bounded before runner becomes callable', mac, async () => {
  await assert.rejects(fixture(`while(true){}; export const operations={run:async()=>''};`, { limits: { startupTimeoutMs: 200 } }), { code: 'sandbox.start_timeout' });
});

test('queued cancellation never executes or kills another call; running cancellation aborts the Host service', { ...mac, timeout: 10_000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const seen: string[] = []; let serviceSignal!: AbortSignal;
  const effects = { capabilities: ['hold'] };
  const f = await fixture(`export const operations={run:async(input,sdk)=>await sdk.capability.call('hold',input)};`, { effects, grants: effects,
    services: { capability: { async call(context, _, input) { seen.push(String(input)); serviceSignal = context.signal; entered.resolve(); await release.promise; return input; } } } });
  try {
    const first = f.runner.call('run', 'first'); await entered.promise;
    const cancelled = new AbortController(), pending = f.runner.call('run', 'cancelled', { signal: cancelled.signal });
    const rejected = assert.rejects(pending, { name: 'AbortError' }); cancelled.abort(); await rejected;
    assert.equal(serviceSignal.aborted, false);
    release.resolve(); assert.equal(await first, 'first');
    assert.equal(await f.runner.call('run', 'next'), 'next');
    assert.deepEqual(seen, ['first', 'next']);
  } finally { release.resolve(); await f.close(); }

  const started = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  const g = await fixture(`export const operations={run:async(input,sdk)=>await sdk.capability.call('hold',input)};`, { effects, grants: effects,
    services: { capability: { async call(context, _, input) { serviceSignal = context.signal; started.resolve(); await released.promise; return input; } } } });
  try {
    const cancelled = new AbortController(), pending = g.runner.call('run', 'running', { signal: cancelled.signal });
    const rejected = assert.rejects(pending, code('sandbox.cancelled')); await started.promise; cancelled.abort(); await rejected;
    assert.equal(serviceSignal.aborted, true); released.resolve(); await g.runner.stop();
    assert.throws(() => process.kill(g.runner.pid, 0), code('ESRCH'));
  } finally { released.resolve(); await g.close(); }
});

test('Host admission and final authority checks are bounded and runner stop releases an awaiting check', { ...mac, timeout: 10_000 }, async () => {
  for (const phase of ['admission', 'result', 'stop'] as const) {
    const entered = Promise.withResolvers<void>(); let checks = 0;
    const f = await fixture(`export const operations={run:async(input)=>input};`, { limits: { operationTimeoutMs: 300 } });
    try {
      const pending = f.runner.call('run', 'value', { beforeEffect: async () => {
        if (++checks === (phase === 'result' ? 2 : 1)) { entered.resolve(); await new Promise<void>(() => {}); }
      } });
      const rejected = assert.rejects(pending, code(phase === 'stop' ? 'sandbox.stopped' : 'sandbox.operation_timeout'));
      await entered.promise;
      if (phase === 'stop') await f.runner.stop();
      await rejected;
    } finally { await f.close(); }
  }
});

test('RAC2874 a dispatched call retains process ownership until its asynchronous final authority check settles', {...mac,timeout:10000},async()=>{
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let checks=0,current=true;
  const f=await fixture(`export const operations={run:async(input)=>input};`);
  try{
    const first=f.runner.call('run','A',{beforeEffect:async()=>{if(++checks===2){entered.resolve();await release.promise;if(!current)throw new Error('caller retired')}},
      assert_authority_current(){if(!current)throw new Error('caller retired')}});
    const refused=first.then(value=>({value}),error=>({error}));await entered.promise;
    const queued=f.runner.call('run','B').then(value=>({value}),error=>({error}));
    current=false;release.resolve();const outcomes=await Promise.all([refused,queued]);
    for(const outcome of outcomes){assert.ok('error' in outcome);assert.equal(outcome.error.code,'sandbox.cancelled')}
    assert.equal(f.runner.stopped,true,'the dispatched owner must retire before another queued call can run');
    const deadline=Date.now()+2000;
    while(true){try{process.kill(f.runner.pid,0)}catch(error){assert.equal((error as NodeJS.ErrnoException).code,'ESRCH');break}
      assert.ok(Date.now()<deadline,'the retired process exited');await new Promise(resolve=>setTimeout(resolve,20))}
  }finally{release.resolve();await f.close()}
});

test('102-2: concurrent sandbox runners share one batched /bin/ps monitor and stop polling once idle', { ...mac, timeout: 15_000 }, async t => {
  const psPidBatches: string[] = [];
  const realExecFile = childProcesses.execFile;
  const spied = t.mock.method(childProcesses, 'execFile', ((file: string, args: readonly string[] | undefined, ...rest: unknown[]) => {
    if (file === '/bin/ps' && Array.isArray(args)) {
      const pIndex = args.indexOf('-p');
      if (pIndex >= 0 && typeof args[pIndex + 1] === 'string') psPidBatches.push(args[pIndex + 1]!);
    }
    return (realExecFile as (...params: unknown[]) => unknown)(file, args, ...rest);
  }) as typeof childProcesses.execFile);
  syncBuiltinESMExports();
  const runners = await Promise.all([
    fixture(`export const operations={run:async(input)=>input};`),
    fixture(`export const operations={run:async(input)=>input};`),
    fixture(`export const operations={run:async(input)=>input};`),
  ]);
  try {
    const pids = runners.map(entry => String(entry.runner.pid));
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !psPidBatches.some(batch => pids.every(pid => batch.split(',').includes(pid)))) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(psPidBatches.some(batch => pids.every(pid => batch.split(',').includes(pid))),
      `expected one batched /bin/ps poll containing all 3 runner pids (${pids.join(',')}), saw: ${JSON.stringify(psPidBatches)}`);
    for (const entry of runners) await entry.close();
    const callsAfterStop = psPidBatches.length;
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(psPidBatches.length, callsAfterStop, 'shared monitor must stop polling once all runners exit');
  } finally {
    spied.mock.restore();
    syncBuiltinESMExports();
    for (const entry of runners) await entry.close().catch(() => undefined);
  }
});

test('102-2: process monitor parser rejects malformed ps durations and isolates callback failures across batched PIDs', async () => {
  assert.equal(parsePsCpuMs('0:01.25'), 1250);
  assert.equal(parsePsCpuMs('02:30'), 150_000);
  assert.equal(parsePsCpuMs('1:02:03'), 3_723_000);
  assert.equal(parsePsCpuMs('2-01:00:00.5'), (2 * 86_400 + 3600 + 0.5) * 1000);
  for (const malformed of ['', ':01', '1:', '1::2', '1:2:3:4', '-1:00', '1-a:00', '1.5:00', '0:01.2.3', 'abc']) {
    assert.ok(Number.isNaN(parsePsCpuMs(malformed)), `expected NaN for malformed ps time "${malformed}"`);
  }

  const parsed = parsePsBatchOutput([
    '  101  20480   0:01.50',
    '  102  40960   :01',
    '  -5   1024    0:01.00',
    '  103  8192    1:02:03',
    'garbage line',
  ].join('\n'));
  assert.deepEqual([...parsed.keys()], [101, 103]);
  assert.deepEqual(parsed.get(101), { rssKb: 20480, cpuMs: 1500 });
  assert.deepEqual(parsed.get(103), { rssKb: 8192, cpuMs: 3_723_000 });

  const tripped: string[] = [];
  const monitor = createBatchProcessMonitor({
    intervalMs: 15,
    sample: async pids => new Map(pids.map(pid => [pid, { rssKb: 99_999, cpuMs: 5000 }])),
  });
  const unwatchA = monitor.watch({
    pid: 1001,
    rssLimitKb: 1000,
    cpuLimitMs: 10_000,
    onExceeded(kind) {
      tripped.push(`1001:${kind}`);
      throw new Error('simulated callback failure');
    },
  });
  const unwatchB = monitor.watch({
    pid: 1002,
    rssLimitKb: 200_000,
    cpuLimitMs: 1000,
    onExceeded(kind) {
      tripped.push(`1002:${kind}`);
    },
  });
  try {
    const deadline = Date.now() + 1000;
    while (tripped.length < 2 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.deepEqual(tripped, ['1001:memory', '1002:cpu']);
  } finally {
    unwatchA();
    unwatchB();
  }
});

test('F-cf2-01 F-cf2-03 sandbox query refuses mutating network requests and materials.attach before reaching Host services', mac, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sandbox-query-guard-'));
  const bundlePath = join(directory, 'plugin.mjs');
  const queryEffects: SandboxEffects = { networkDomains: ['api.example.test'], materials: ['read'] };
  const queryContract: SandboxPluginContract = {
    version: 1,
    pluginId: 'test',
    revision: 'one',
    entities: [],
    pages: [],
    acceptance: [],
    operations: [{
      id: 'readOnly',
      kind: 'query',
      input: { type: 'string' },
      output: { type: 'string' },
      effects: queryEffects,
      errors: [],
      examples: [{ input: '', output: '' }],
    }],
  };
  const seen: string[] = [];
  await writeFile(bundlePath, `export const operations={readOnly:async(_,sdk)=>{
    const codes = [];
    for (const req of [
      { url: 'https://api.example.test/mutate', method: 'POST', body: '{}' },
      { url: 'https://api.example.test/item', method: 'DELETE' },
      { url: 'https://api.example.test/item', method: 'GET', body: 'payload' },
    ]) {
      try { await sdk.network.request(req); codes.push('allowed'); } catch (e) { codes.push(e.code); }
    }
    const ok = await sdk.network.request({ url: 'https://api.example.test/read', method: 'GET' });
    codes.push(ok.body);
    try {
      await sdk.materials.attach({ file_name: 'a.txt', data_base64: Buffer.from('x').toString('base64') });
      codes.push('attach-allowed');
    } catch (e) {
      codes.push(e.code);
    }
    return JSON.stringify(codes);
  }};`);
  const runner = await createSandboxRunner({
    bundlePath,
    contract: queryContract,
    identity,
    grants: queryEffects,
    services: {
      network: {
        async request(_context, req) {
          seen.push(`net:${req.method ?? 'GET'}`);
          return { status: 200, headers: {}, body: 'get-ok' };
        },
      },
      materials: {
        async extract() { throw new Error('unused'); },
        async readDocuments() { throw new Error('unused'); },
        async attach() { seen.push('attach'); throw new Error('must not be called'); },
      },
    },
  });
  try {
    assert.equal(
      await runner.call('readOnly', ''),
      JSON.stringify(['sandbox.not_authorized', 'sandbox.not_authorized', 'sandbox.not_authorized', 'get-ok', 'sandbox.not_authorized']),
    );
    assert.deepEqual(seen, ['net:GET']);
  } finally {
    await runner.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
