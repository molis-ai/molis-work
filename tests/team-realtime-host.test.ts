import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { LocalHost } from '@molis-ai/molis-work-app-local-host';
import { PersonalSync } from '@molis-ai/molis-work-module-sync-replication';
import { ensureStorageSpace, teamStorageSpace } from '@molis-ai/molis-work-storage';
import { watchTeamHints } from '../apps/local-host/dist/team-realtime-socket.js';
import { roomNamespace } from '../apps/local-host/dist/plugin-realtime.js';
import { syncRoundResponse } from './fixtures/sync-round.js';

// ws creates server-side sockets with null address and a third options argument.
function roomSocket(onSend: (data: string) => void = () => {}) {
  const socket: WebSocket = Reflect.construct(WebSocket, [null, [], {autoPong:true}]);
  let readyState: number = WebSocket.OPEN;
  Object.defineProperty(socket, 'readyState', {get: () => readyState});
  socket.pause = socket.resume = () => {};
  socket.terminate = () => {
    if (readyState === WebSocket.CLOSED) return;
    readyState = WebSocket.CLOSED;
    socket.emit('close');
  };
  socket.send = (data, callback) => {
    onSend(String(data));
    if (typeof callback === 'function') callback();
  };
  return socket;
}

test('room names distinguish project, installed plugin identity, and arbitrary plugin document keys', () => {
  const names = [
    roomNamespace('one', 'two', 'three/four'),
    roomNamespace('one', 'two/three', 'four'),
    roomNamespace('one/two', 'three', 'four'),
    roomNamespace('other', 'two', 'three/four'),
  ];
  assert.equal(new Set(names).size, names.length);
  assert.equal(names[0], roomNamespace('one', 'two', 'three/four'));
});

test('TCO-RT-02: a change hint schedules a coalesced incremental round on an opted-in team replica within 250ms', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const home = mkdtempSync(join(tmpdir(), 'team-hints-'));
  const space = teamStorageSpace('https://auth.test', 'work', 'team');
  const lease = { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const access = { endpoint: 'http://127.0.0.1:8788', teamId: 'team', lease };
  const socket = roomSocket();
  let subscriptions = 0;
  const requests: string[] = [];
  ensureStorageSpace(home, space);
  const sync = new PersonalSync({
    home, spaceId: space.spaceId, endpoint: access.endpoint, registrations: [], authority: lease,
    fetch: async input => {
      requests.push(new URL(String(input)).pathname);
      return syncRoundResponse({ spaceId: space.spaceId, revision: 1, selections: [] }, 0);
    },
    subscribeChanges(signal, wake) {
      watchTeamHints(access, signal, wake, async (_scope, channel, socketSignal) => {
        assert.deepEqual(channel, { channel: 'hints' });
        subscriptions++;
        socketSignal.addEventListener('abort', () => socket.terminate(), { once: true });
        return socket;
      });
    },
  });
  t.after(() => { sync.close(); rmSync(home, { recursive: true, force: true }); });
  sync.start();
  assert.equal(subscriptions, 0);
  await sync.setDevice(true);
  await sync.run();
  await setImmediate();
  assert.deepEqual(requests, ['/v1/round']);
  assert.equal(subscriptions, 1);
  for (let i = 0; i < 3; i++) socket.emit('message', Buffer.from('{"type":"change-hint"}'));
  t.mock.timers.tick(249);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(requests, ['/v1/round', '/v1/round']);
  socket.emit('message', Buffer.from('{"type":"error","code":"TEAM_MEMBERSHIP_REVOKED"}'));
  t.mock.timers.tick(250);
  await setImmediate();
  assert.deepEqual(requests, ['/v1/round', '/v1/round', '/v1/round']);
  await sync.setDevice(false);
  socket.emit('message', Buffer.from('{"type":"change-hint"}'));
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(requests.length, 3);
  assert.equal(subscriptions, 1);
});

test('a room stream owns its page grant, fences writes on downgrade, and ends on page withdrawal', async t => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  const pageLife = new AbortController();
  const lease = { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const page = {
    origin_page: 'frame-one', project_id: 'project-one', plugin_id: 'plugin-one',
    signal: pageLife.signal, assertCurrent: () => pageLife.signal.throwIfAborted(), async beforeEffect() { this.assertCurrent(); },
  };
  let readOnly = false;
  const sent: unknown[] = [];
  const socket = roomSocket(data => sent.push(JSON.parse(data)));
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }), () => readOnly,
    async (_access, channel, signal) => {
      assert.deepEqual(channel, { channel: 'room', project: page.project_id, plugin: page.plugin_id, room: roomNamespace(page.project_id, page.plugin_id, 'doc'), after: 7 });
      signal.addEventListener('abort', () => socket.terminate(), { once: true });
      return socket;
    });
  const output = new ServerResponse(new IncomingMessage(new Socket()));
  const frames: string[] = [];
  t.mock.method(output, 'write', (data: string) => { frames.push(data); return true; });
  const serving = rooms.open(page, 'stream', 'doc', 7, output);
  await setImmediate();
  socket.emit('message', Buffer.from('{"type":"ready","readOnly":false}'), false);
  socket.emit('message', Buffer.from('{"type":"op","seq":8}'), false);
  await setImmediate();
  assert.deepEqual(frames, ['data: {"type":"ready","readOnly":false}\n\n', 'data: {"type":"op","seq":8}\n\n']);
  const op = { type: 'op', id: 'one', value: 'edit' };
  await assert.rejects(rooms.send({ ...page, origin_page: 'different-frame' }, 'stream', op), {code: 'actions.forbidden'});
  await rooms.send(page, 'stream', op);
  readOnly = true;
  assert.deepEqual(await rooms.send(page, 'stream', op), { code: 'TEAM_SYNC_READ_ONLY' });
  const presence = { type: 'presence', value: 3 };
  await rooms.send(page, 'stream', presence);
  await rooms.send(page, 'stream', { ...presence, ai: true });
  assert.deepEqual(sent, [op, presence]);
  pageLife.abort();
  await serving;
  await assert.rejects(rooms.send(page, 'stream', presence), {code: 'actions.forbidden'});
});

test('the iframe receives a typed denial before disconnect if its room admission was revoked', async t => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  const { TeamRealtimeRefusal } = await import('../apps/local-host/dist/team-realtime-socket.js');
  const signal = new AbortController().signal;
  const lease = { signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const noticed: string[] = [];
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }),
    () => false, async () => { throw new TeamRealtimeRefusal('TEAM_SEAT_REVOKED'); }, code => noticed.push(code));
  const output = new ServerResponse(new IncomingMessage(new Socket()));
  const frames: string[] = [];
  t.mock.method(output, 'write', (data: string) => { frames.push(data); return true; });
  await rooms.open({ origin_page: 'page', project_id: 'project', plugin_id: 'plugin', signal, assertCurrent() {},
    beforeEffect: async () => {} }, 'stream', 'room', 0, output);
  assert.deepEqual(frames, ['data: {"type":"error","code":"TEAM_SEAT_REVOKED"}\n\n']);
  assert.deepEqual(noticed, ['TEAM_SEAT_REVOKED']);
  assert.equal(output.writableEnded, true);
});

test('T7 an open room reports a definitive revocation and fences its writes without waiting for the socket to close', async t => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  const signal = new AbortController().signal;
  const lease = { signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const notices: string[] = [], sent: unknown[] = [];
  const socket = roomSocket(data => sent.push(JSON.parse(data)));
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }),
    () => false, async () => socket, code => notices.push(code));
  const output = new ServerResponse(new IncomingMessage(new Socket()));
  const frames: string[] = [];
  t.mock.method(output, 'write', (data: string) => { frames.push(data); return true; });
  const page = { origin_page: 'page', project_id: 'project', plugin_id: 'plugin', signal, assertCurrent() {}, beforeEffect: async () => {} };
  const serving = rooms.open(page, 'stream', 'room', 0, output);
  try {
    await setImmediate();
    socket.emit('message', Buffer.from('{"type":"error","code":"TEAM_SYNC_READ_ONLY"}'), false);
    await setImmediate();
    assert.deepEqual(notices, [], 'a retained seat in read-only mode does not signal revocation');
    socket.emit('message', Buffer.from('{"type":"error","code":"TEAM_MEMBERSHIP_REVOKED"}'), false);
    socket.emit('message', Buffer.from('{"type":"op","seq":1,"value":"never delivered"}'), false);
    await serving;
    assert.deepEqual(notices, ['TEAM_MEMBERSHIP_REVOKED']);
    assert.deepEqual(frames, ['data: {"type":"error","code":"TEAM_SYNC_READ_ONLY"}\n\n',
      'data: {"type":"error","code":"TEAM_MEMBERSHIP_REVOKED"}\n\n']);
    await assert.rejects(rooms.send(page, 'stream', { type: 'op', id: 'late', value: 'late' }), { code: 'actions.forbidden' });
    assert.deepEqual(sent, []);
  } finally { socket.terminate(); }
});

for (const exit of ['project close', 'page revocation']) test(`TCO-RT-01: an idle room survives renewal until ${exit}`, async t => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-12T00:00:00Z') });
  const idle = 10 * 60_000;
  const host = new LocalHost({ instanceId: 'room-activity', runtimeFactory: { open: reference => reference, close() {} } });
  t.after(() => host.close());
  const project = { project_id: 'project', storage_key: 'memory:project' };
  const other = { project_id: 'other', storage_key: 'memory:other' };
  for (const reference of [project, other]) await host.withRuntime(reference, () => undefined);
  const pageLife = new AbortController();
  const page = { origin_page: 'page', project_id: project.project_id, plugin_id: 'plugin', signal: pageLife.signal,
    assertCurrent: () => pageLife.signal.throwIfAborted(), async beforeEffect() { this.assertCurrent(); } };
  const lease = { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'test' };
  const handshake = Promise.withResolvers<void>();
  const sent: unknown[] = [], sockets: WebSocket[] = [], lifetimes: AbortSignal[] = [];
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }), () => false,
    async (_scope, _channel, signal) => {
      const socket = roomSocket(data => sent.push(JSON.parse(data)));
      sockets.push(socket);
      lifetimes.push(signal);
      signal.addEventListener('abort', () => socket.terminate(), { once: true });
      if (sockets.length === 1) await handshake.promise;
      return socket;
    });
  const open = (origin: string) => rooms.open(page, origin, 'doc', 0,
    new ServerResponse(new IncomingMessage(new Socket())), lifetime => host.observeProjectActivity(project, lifetime));
  const canSleep = (key: string) => host.sleepIfIdle(key, idle, async () => false);
  const serving = open('before-renewal');
  await setImmediate();
  try {
    t.mock.timers.tick(idle + 1);
    assert.equal(await canSleep(project.storage_key), false, 'admitted handshake counts as live use');
    assert.equal(await canSleep(other.storage_key), true, 'unrelated projects can still sleep');
    assert.equal(host.isProjectBusy(project.storage_key), false, 'the room does not block catalog lifecycle operations');
    await host.projectUnused(project.storage_key);
  } finally { handshake.resolve(); }
  await setImmediate();
  t.mock.timers.tick(idle + 1);
  assert.equal(await canSleep(project.storage_key), false, 'an idle editor still uses its project');
  const edit = { type: 'op', id: 'edit', value: 'new words' };
  await rooms.send(page, 'before-renewal', edit);
  sockets[0]!.terminate();
  await serving;
  t.mock.timers.tick(5000);
  assert.equal(await canSleep(project.storage_key), false, 'disconnect leaves the existing idle window for renewal');

  const renewed = open('after-renewal');
  await setImmediate();
  assert.equal(lifetimes[1]!.aborted, false);
  await rooms.send(page, 'after-renewal', edit);
  if (exit === 'project close') assert.equal(await host.closeProject(project.storage_key), true);
  else pageLife.abort();
  await renewed;
  assert.equal(lifetimes[1]!.aborted, true);
  await assert.rejects(rooms.send(page, 'after-renewal', edit), { code: 'actions.forbidden' });
  await assert.rejects(open('stale-frame'), exit === 'project close'
    ? { code: 'host.project_closing' } : { name: 'AbortError' });
  assert.equal(sockets.length, 2, 'the stale frame cannot open another room');
  assert.deepEqual(sent, [edit, edit], 'the terminated room sends no later operation');
  if (exit === 'page revocation') {
    t.mock.timers.tick(idle);
    assert.equal(await canSleep(project.storage_key), true, 'no liveness remains after revocation');
  }
});

test('TCO-RT-01: an open room refreshes the rejected bearer and projects only an ended login as terminal', async t => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  const signal = new AbortController().signal;
  const attempts: string[] = [];
  const rotations: Array<string | undefined> = [];
  let token = 'old';
  let logout = false;
  const server = createServer();
  const upstream = new WebSocketServer({ server });
  server.listen(0, '127.0.0.1');
  t.after(() => {
    for (const socket of upstream.clients) socket.terminate();
    upstream.close();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const lease = {
    signal, assertCurrent() {},
    async accessToken(rejected?: string) {
      rotations.push(rejected);
      if (logout && rejected === 'new') throw new ActionError('account.login_required', 'test session ended');
      if (rejected === 'old') token = 'new';
      return token;
    },
  };
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'http://127.0.0.1:' + address.port, lease, teamId: 'tenant' }),
    () => false);
  const page = { origin_page: 'page', project_id: 'project', plugin_id: 'plugin', signal, assertCurrent() {},
    beforeEffect: async () => {} };
  upstream.on('connection', (socket, request) => {
    attempts.push(request.headers.authorization ?? '');
    const after = new URL(request.url ?? '', 'https://local.test').searchParams.get('after');
    assert.equal(after, attempts.length === 1 ? '0' : '7');
    socket.send(JSON.stringify({ type: 'error', code: 'UNAUTHORIZED' }));
    socket.close(4403);
  });
  async function open(after: number) {
    const output = new ServerResponse(new IncomingMessage(new Socket()));
    const frames: string[] = [];
    t.mock.method(output, 'write', (data: string) => { frames.push(data); return true; });
    await rooms.open(page, 'stream', 'room', after, output);
    return frames;
  }
  assert.deepEqual(await open(0), ['data: {"type":"error","code":"UNAUTHORIZED"}\n\n']);
  assert.deepEqual(rotations, [undefined, 'old']);
  logout = true;
  assert.deepEqual(await open(7), ['data: {"type":"error","code":"SESSION_EXPIRED"}\n\n']);
  assert.deepEqual(attempts, ['Bearer old', 'Bearer new']);
  assert.deepEqual(rotations, [undefined, 'old', undefined, 'new']);
});
