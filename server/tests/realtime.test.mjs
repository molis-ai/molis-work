import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {realtimeUpstream} from '../../apps/sync-worker/fixtures/realtime-auth.mjs';
import {RealtimeRoom} from '../src/realtime/room.mjs';

// Exercise the DO event handlers with the compiled Rust authority and SQLite even
// in executors without loopback. The Worker integration suite supplies workerd.
test('room rechecks live Rust authority for admission, writes, delivery and idle readers', async t => {
  const {state,teamAuth} = realtimeUpstream();
  const origin = 'https://auth.example.test';
  const worker = await openWorker((input,init) => {
    const request = new Request(input,init);
    if (new URL(request.url).pathname !== '/api/v1/users/me') return teamAuth.member(request, Response);
    return Response.json({data:{user:{userId:request.headers.get('authorization').slice(7),issuer:origin},session:{applicationId:'work'}}});
  }, origin, 'work', {teamAuth});
  t.after(worker.close);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const OriginalResponse = globalThis.Response;
  class UpgradeResponse extends OriginalResponse {
    constructor(body, init) {
      if (init?.status === 101) return {status:101, webSocket:init.webSocket};
      super(body, init);
    }
  }
  class Socket extends EventTarget {
    constructor() { super(); this.frames = []; }
    accept() {}
    send(value) { this.partner.dispatchEvent(new MessageEvent('message', {data:value})); }
    close(code) { this.partner.code = code; this.dispatchEvent(new Event('close')); }
  }
  class Pair {
    constructor() {
      const client = this[0] = new Socket(), server = this[1] = new Socket();
      client.partner = server;
      server.partner = client;
      client.addEventListener('message', e => client.frames.push(JSON.parse(e.data)));
    }
  }
  globalThis.Response = UpgradeResponse;
  globalThis.WebSocketPair = Pair;
  t.after(() => {globalThis.Response = OriginalResponse; delete globalThis.WebSocketPair;});
  const tasks = new Set();
  const room = new RealtimeRoom({
    exports:{RealtimeAuthority:{fetch:req => worker.request(req.url, {headers:req.headers,method:req.method})}},
    storage:{setAlarm:async () => {}, sql:{exec(sql,...params) {
      const rows = db.prepare(sql).all(...params);
      return {toArray:() => rows};
    }}},
    waitUntil(work) {tasks.add(work); work.finally(() => tasks.delete(work));},
  });
  async function settle() {while (tasks.size) await Promise.all(tasks);}
  const connect = (user,after = 0) => room.fetch(new Request('https://sync.example.test/v1/realtime?channel=room&room=doc&after=' + after, {
    headers:{Authorization:'Bearer ' + user, 'X-Molis-Team-Id':'t', Upgrade:'websocket'},
  }));
  const ops = socket => socket.frames.filter(event => event.type === 'op');
  state.seats.delete('bob');
  assert.equal((await connect('bob')).status, 403);
  state.seats.add('bob');
  const alice = (await connect('alice')).webSocket, bob = (await connect('bob')).webSocket;
  alice.send(JSON.stringify({type:'presence',value:{cursor:2,selection:[2,4]}}));
  const left = {type:'op',id:'a',value:'left'};
  alice.send(JSON.stringify(left));
  bob.send(JSON.stringify({type:'op',id:'b',ai:true,value:'right'}));
  await settle();
  assert.deepEqual(ops(alice), ops(bob));
  assert.deepEqual(ops(alice).map(frame => frame.seq), [1,2]);
  assert.equal(ops(alice)[1].participant.initiator, 'bob');
  const replay = (await connect('alice',1)).webSocket;
  assert.deepEqual(replay.frames.map(frame => frame.type), ['op','presence','ready']);
  assert.deepEqual(ops(replay), [ops(bob)[1]]);
  alice.send(JSON.stringify(left));
  await settle();
  assert.equal(ops(alice).at(-1).seq, 1);
  assert.equal(ops(bob).length, 2);
  state.active = false;
  alice.send(JSON.stringify({type:'op',id:'c',value:'blocked'}));
  await settle();
  assert.equal(alice.frames.find(frame => frame.type === 'error').code, 'TEAM_SYNC_READ_ONLY');
  state.active = true;
  state.seats.delete('bob');
  alice.send(JSON.stringify({type:'op',id:'d',value:'secret'}));
  await settle();
  assert.equal(ops(alice).at(-1).seq, 3);
  assert.equal(ops(bob).length, 2);
  assert.equal(bob.frames.at(-1).code, 'TEAM_SEAT_REVOKED');
  alice.send(JSON.stringify({type:'presence',ai:true,value:'streaming'}));
  await settle();
  assert.equal(replay.frames.at(-1).value, 'streaming');
  state.allowAI = false;
  await room.alarm();
  await settle();
  assert.deepEqual([replay.frames.at(-1).value,replay.frames.at(-1).participant.kind], [null,'ai']);
  alice.send(JSON.stringify({type:'op',ai:true,id:'forbidden-ai',value:'blocked'}));
  alice.send(JSON.stringify({type:'op',id:'human',value:'ok'}));
  await settle();
  assert.deepEqual(alice.frames.find(frame => frame.id === 'forbidden-ai'),
    {type:'error',code:'TEAM_AI_DENIED',id:'forbidden-ai'});
  assert.deepEqual([ops(alice).at(-1).id,ops(alice).at(-1).seq], ['human',4]);
  state.sync = false;
  await room.alarm();
  await settle();
  assert.equal(alice.frames.at(-1).code, 'TEAM_POLICY_DENIED');
  assert.equal(alice.code, 4403);
});
