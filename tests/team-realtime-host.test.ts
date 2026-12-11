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
      assert.deepEqual(channel, { channel: 'room', room: roomNamespace(page.project_id, page.plugin_id, 'doc'), after: 7 });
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
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }),
    () => false, async () => { throw new TeamRealtimeRefusal('TEAM_SEAT_REVOKED'); });
  const output = new ServerResponse(new IncomingMessage(new Socket()));
  const frames: string[] = [];
  t.mock.method(output, 'write', (data: string) => { frames.push(data); return true; });
  await rooms.open({ origin_page: 'page', project_id: 'project', plugin_id: 'plugin', signal, assertCurrent() {},
    beforeEffect: async () => {} }, 'stream', 'room', 0, output);
  assert.deepEqual(frames, ['data: {"type":"error","code":"TEAM_SEAT_REVOKED"}\n\n']);
  assert.equal(output.writableEnded, true);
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
