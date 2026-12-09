import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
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

test('a change hint schedules a coalesced incremental round on an opted-in team replica within 250ms', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const home = mkdtempSync(join(tmpdir(), 'team-hints-'));
  const space = teamStorageSpace('https://auth.test', 'work', 'team');
  const lease = { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const access = { endpoint: 'http://127.0.0.1:8788', teamId: 'team', lease };
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1, resume() {}, terminate() { socket.emit('close'); },
  });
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
        return socket as unknown as Awaited<ReturnType<typeof import('../apps/local-host/dist/team-realtime-socket.js').teamRealtimeSocket>>;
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
  await sync.setDevice(false);
  socket.emit('message', Buffer.from('{"type":"change-hint"}'));
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(requests.length, 2);
  assert.equal(subscriptions, 1);
});

test('a room stream owns its page grant, fences writes on downgrade, and ends on page withdrawal', async () => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  const { PassThrough } = await import('node:stream');
  const pageLife = new AbortController();
  const lease = { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const page = {
    origin_page: 'frame-one', project_id: 'project-one', plugin_id: 'plugin-one',
    signal: pageLife.signal, assertCurrent: () => pageLife.signal.throwIfAborted(), async beforeEffect() { this.assertCurrent(); },
  };
  let readOnly = false;
  const sent: unknown[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1, CLOSED: 3, OPEN: 1, pause() {}, resume() {},
    terminate() { if (socket.readyState === 3) return; socket.readyState = 3; socket.emit('close'); },
    send(data: string, done: () => void) { sent.push(JSON.parse(data)); done(); },
  });
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }), () => readOnly,
    async (_access, channel, signal) => {
      assert.deepEqual(channel, { channel: 'room', room: roomNamespace(page.project_id, page.plugin_id, 'doc'), after: 7 });
      signal.addEventListener('abort', () => socket.terminate(), { once: true });
      return socket as unknown as Awaited<ReturnType<typeof import('../apps/local-host/dist/team-realtime-socket.js').teamRealtimeSocket>>;
    });
  const output = Object.assign(new PassThrough(), {
    headersSent: false, writeHead() { this.headersSent = true; }, flushHeaders() {},
  });
  const frames: string[] = [];
  output.on('data', data => frames.push(String(data)));
  const serving = rooms.open(page, 'stream', 'doc', 7, output as unknown as import('node:http').ServerResponse);
  await setImmediate();
  socket.emit('message', Buffer.from('{"type":"ready","readOnly":false}'), false);
  socket.emit('message', Buffer.from('{"type":"op","seq":8}'), false);
  await setImmediate();
  assert.deepEqual(frames, ['data: {"type":"ready","readOnly":false}\n\n', 'data: {"type":"op","seq":8}\n\n']);
  const op = { type: 'op', id: 'one', value: 'edit' };
  await assert.rejects(rooms.send({ ...page, origin_page: 'different-frame' }, 'stream', op));
  await rooms.send(page, 'stream', op);
  readOnly = true;
  assert.deepEqual(await rooms.send(page, 'stream', op), { code: 'TEAM_SYNC_READ_ONLY' });
  const presence = { type: 'presence', value: 3 };
  await rooms.send(page, 'stream', presence);
  await rooms.send(page, 'stream', { ...presence, ai: true });
  assert.deepEqual(sent, [op, presence]);
  pageLife.abort();
  await serving;
  await assert.rejects(rooms.send(page, 'stream', presence));
});

test('the iframe receives a typed denial before disconnect if its room admission was revoked', async () => {
  const { PluginRealtimeRooms } = await import('../apps/local-host/dist/plugin-realtime.js');
  const { TeamRealtimeRefusal } = await import('../apps/local-host/dist/team-realtime-socket.js');
  const { PassThrough } = await import('node:stream');
  const signal = new AbortController().signal;
  const lease = { signal, assertCurrent() {}, accessToken: async () => 'fixture' };
  const rooms = new PluginRealtimeRooms(() => ({ endpoint: 'https://fixture.test', lease, teamId: 'tenant' }),
    () => false, async () => { throw new TeamRealtimeRefusal('TEAM_SEAT_REVOKED'); });
  const output = Object.assign(new PassThrough(), {
    headersSent: false, writeHead() { this.headersSent = true; },
  });
  const frames: string[] = [];
  output.on('data', data => frames.push(String(data)));
  await rooms.open({ origin_page: 'page', project_id: 'project', plugin_id: 'plugin', signal, assertCurrent() {},
    beforeEffect: async () => {} }, 'stream', 'room', 0, output as unknown as import('node:http').ServerResponse);
  assert.deepEqual(frames, ['data: {"type":"error","code":"TEAM_SEAT_REVOKED"}\n\n']);
  assert.equal(output.writableEnded, true);
});
