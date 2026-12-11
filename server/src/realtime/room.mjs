import {accessRequest, participant} from './protocol.mjs';

const idleCheckMs = 30_000;
const hintDelayMs = 200;
// Match the host's existing body envelope and bound parsing/memory in a direct socket.
const maxFrameBytes = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function storeFrame(frame) {
  if (frame.length < 1024) return frame;
  const bytes = encoder.encode(frame);
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  const packed = await new Response(stream).arrayBuffer();
  return packed.byteLength < bytes.byteLength ? packed : frame;
}

async function loadOp(row) {
  const frame = typeof row.frame === 'string' ? row.frame : await new Response(
    new Blob([row.frame]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return {...JSON.parse(frame), seq:row.seq};
}

export class RealtimeRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.peers = new Map();
    this.tail = Promise.resolve();
    for (const socket of ctx.getWebSockets()) {
      const state = socket.deserializeAttachment();
      if (state?.ready) this.peers.set(socket, {...state, socket, presence:new Map()});
      else socket.close(4503, 'REALTIME_UNAVAILABLE');
    }
  }

  // Serialize sequence assignment, delivery and replay cursors across upstream awaits.
  enqueue(work) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  async credentialKey() {
    if (this.key) return this.key;
    const secret = this.env.AUTH_INTERNAL_SECRET;
    if (!secret) throw new Error('Missing realtime authority secret');
    const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
    this.key = await crypto.subtle.deriveKey({
      name:'HKDF', hash:'SHA-256', salt:encoder.encode('molis-work/realtime'),
      info:encoder.encode('socket-credential/v1'),
    }, material, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
    return this.key;
  }

  credentialScope(peer, iv) {
    return {name:'AES-GCM', iv, additionalData:encoder.encode(JSON.stringify([
      this.ctx.id.toString(), peer.id, peer.userId, peer.channel, peer.tenant,
    ]))};
  }

  async sealCredential(peer, authorization) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(this.credentialScope(peer, iv),
      await this.credentialKey(), encoder.encode(authorization));
    return {iv, data};
  }

  async peerRequest(peer, flags) {
    const {iv, data} = peer.credential;
    const value = await crypto.subtle.decrypt(this.credentialScope(peer, iv), await this.credentialKey(), data);
    return accessRequest(new Request('https://realtime.internal', {headers:{
      Authorization:decoder.decode(value), 'X-Molis-Team-Id':peer.tenant,
    }}), flags);
  }

  async access(request) {
    try {
      const response = await this.ctx.exports.RealtimeAuthority.fetch(await request());
      return {status:response.status, ...await response.json()};
    } catch {
      return {status:503, error:'TEAM_AUTH_UNAVAILABLE'};
    }
  }

  save(peer) {
    const {id, userId, channel, tenant, credential, readOnly, aiAllowed, ready, aiPresent} = peer;
    peer.socket.serializeAttachment({id, userId, channel, tenant, credential, readOnly, aiAllowed, ready, aiPresent});
  }

  send(peer, frame) {
    if (!this.peers.has(peer.socket)) return;
    try { peer.socket.send(JSON.stringify(frame)); }
    catch { this.remove(peer); }
  }

  remove(peer) {
    if (!this.peers.delete(peer.socket) || peer.channel !== 'room' || !peer.ready) return;
    const participants = [participant(peer)];
    if (peer.aiPresent) participants.push(participant(peer, true));
    this.ctx.waitUntil(this.enqueue(() => this.broadcast(
      participants.map(member => ({type:'leave', participant:member})))));
  }

  close(peer, code, reason) {
    this.remove(peer);
    try { peer.socket.close(code, reason); }
    catch { /* The socket may have closed while awaiting authority. */ }
  }

  async checked(peer, flags, id) {
    const result = await this.access(() => this.peerRequest(peer, flags));
    if (!this.peers.has(peer.socket)) return false;
    if (result.status !== 200 || result.userId !== peer.userId) {
      const code = result.error ?? 'TEAM_ACCESS_DENIED';
      this.send(peer, {type:'error', code, id});
      if (['TEAM_SYNC_READ_ONLY', 'SYNC_READ_ONLY'].includes(code)) {
        this.permission(peer, true, false);
        this.clearAI(peer);
      } else if (code === 'TEAM_AI_DENIED') {
        this.permission(peer, peer.readOnly, false);
        this.clearAI(peer);
      } else {
        const closeCode = [401,403].includes(result.status) ? 4403 : 4503;
        this.close(peer, closeCode, code);
      }
      return false;
    }
    this.permission(peer, result.readOnly, result.aiAllowed);
    if (result.readOnly || !result.aiAllowed) this.clearAI(peer);
    return true;
  }

  permission(peer, readOnly, aiAllowed) {
    aiAllowed = !readOnly && aiAllowed === true;
    if (peer.readOnly === readOnly && peer.aiAllowed === aiAllowed) return;
    peer.aiAllowed = aiAllowed;
    peer.readOnly = readOnly;
    this.save(peer);
    if (peer.ready) this.sendReady(peer);
  }

  sendReady(peer) {
    this.send(peer, {type:'ready', readOnly:peer.readOnly, aiAllowed:peer.aiAllowed, participant:participant(peer)});
  }

  clearAI(peer) {
    if (!peer.aiPresent) return;
    peer.aiPresent = false;
    peer.presence.delete('ai');
    this.save(peer);
    const frame = {type:'presence', value:null, participant:participant(peer, true)};
    this.ctx.waitUntil(this.enqueue(() => this.broadcast([frame])));
  }

  async broadcast(frames, alreadyChecked) {
    // The authority has no push-based revocation feed. An older permit cannot
    // authorize delivery of a new document operation or presence frame.
    await Promise.all([...this.peers.values()].filter(peer => peer.ready && peer !== alreadyChecked).map(async peer => {
      if (await this.checked(peer)) for (const frame of frames) this.send(peer, frame);
    }));
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/notify') {
      await this.enqueue(async () => {
        if (!this.peers.size || await this.ctx.storage.get('hintPending')) return;
        await Promise.all([
          this.ctx.storage.put('hintPending', true),
          this.ctx.storage.setAlarm(Date.now() + hintDelayMs),
        ]);
      });
      return new Response(null, {status:204});
    }
    const after = Number(url.searchParams.get('after') ?? 0);
    const admission = await this.enqueue(async () => {
      const access = await this.access(() => accessRequest(request));
      if (access.status !== 200) return {response:Response.json({error:access.error}, {status:access.status})};
      const channel = url.searchParams.get('channel');
      const peer = {id:crypto.randomUUID(), userId:access.userId, channel,
        tenant:request.headers.get('X-Molis-Team-Id'), readOnly:access.readOnly,
        aiAllowed:!access.readOnly && access.aiAllowed === true, ready:channel === 'hints',
        aiPresent:false, presence:new Map()};
      if (channel === 'room') {
        this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS ops(seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, id TEXT NOT NULL, frame TEXT NOT NULL, UNIQUE(actor,id))');
        const [{head}] = this.ctx.storage.sql.exec('SELECT COALESCE(MAX(seq),0) AS head FROM ops').toArray();
        if (after > head) return {response:Response.json({error:'INVALID_CURSOR'}, {status:400})};
      }
      try { peer.credential = await this.sealCredential(peer, request.headers.get('Authorization')); }
      catch { return {response:Response.json({error:'TEAM_AUTH_UNAVAILABLE'}, {status:503})}; }
      const [client, socket] = Object.values(new WebSocketPair());
      peer.socket = socket;
      if (channel === 'room' && !this.peers.size) await this.ctx.storage.setAlarm(Date.now() + idleCheckMs);
      this.ctx.acceptWebSocket(socket);
      this.peers.set(socket, peer);
      this.save(peer);
      if (peer.ready) this.sendReady(peer);
      return {peer, client};
    });
    if (admission.response) return admission.response;
    const {peer, client} = admission;
    if (!peer.ready) this.ctx.waitUntil(this.replay(peer, after).catch(() => this.close(peer, 4503, 'REALTIME_UNAVAILABLE')));
    return new Response(null, {status:101, webSocket:client});
  }

  async replay(peer, cursor) {
    while (this.peers.has(peer.socket) && !peer.ready) {
      const next = await this.enqueue(async () => {
        if (!this.peers.has(peer.socket)) return;
        const rows = this.ctx.storage.sql.exec(
          'SELECT seq,frame FROM ops WHERE seq>? ORDER BY seq LIMIT 16', cursor).toArray();
        if (rows.length) {
          const frames = await Promise.all(rows.map(loadOp));
          if (!await this.checked(peer)) return;
          for (const frame of frames) this.send(peer, frame);
          return rows.at(-1).seq;
        }
        const present = [...this.peers.values()].filter(current => current.presence.size);
        await Promise.all(present.map(current => this.checked(current)));
        if (!await this.checked(peer)) return;
        for (const current of this.peers.values()) {
          for (const frame of current.presence.values()) this.send(peer, frame);
        }
        if (!this.peers.has(peer.socket)) return;
        peer.ready = true;
        this.save(peer);
        this.sendReady(peer);
      });
      if (next === undefined) return;
      cursor = next;
    }
  }

  async alarm() {
    await this.enqueue(async () => {
      if (await this.ctx.storage.get('hintPending')) {
        await this.broadcast([{type:'change-hint'}]);
        await this.ctx.storage.delete('hintPending');
        return;
      }
      const editors = [...this.peers.values()].filter(peer => peer.channel === 'room');
      await Promise.all(editors.map(peer => this.checked(peer)));
      if ([...this.peers.values()].some(peer => peer.channel === 'room')) {
        await this.ctx.storage.setAlarm(Date.now() + idleCheckMs);
      }
    });
  }

  async webSocketMessage(socket, data) {
    const peer = this.peers.get(socket);
    if (!peer?.ready) return;
    try {
      await this.enqueue(() => this.message(peer, data));
    } catch {
      this.close(peer, 4503, 'REALTIME_UNAVAILABLE');
    }
  }

  webSocketClose(socket) {
    const peer = this.peers.get(socket);
    if (peer) this.remove(peer);
  }

  webSocketError(socket) {
    const peer = this.peers.get(socket);
    if (peer) this.close(peer, 4503, 'REALTIME_UNAVAILABLE');
  }

  async message(peer, data) {
    if (!this.peers.has(peer.socket)) return;
    let msg;
    try {
      if (typeof data === 'string' && data.length <= maxFrameBytes && encoder.encode(data).byteLength <= maxFrameBytes)
        msg = JSON.parse(data);
    } catch { /* invalid frame */ }
    if (peer.channel !== 'room' || !['presence','op'].includes(msg?.type) ||
        !Object.hasOwn(msg, 'value') || (msg.ai !== undefined && typeof msg.ai !== 'boolean') ||
        (msg.type === 'op' && (typeof msg.id !== 'string' || !msg.id.length))) {
      this.send(peer, {type:'error', code:'INVALID_REALTIME_FRAME'});
      return;
    }
    const ai = msg.ai === true;
    const write = msg.type === 'op' || (ai && msg.value !== null);
    const author = participant(peer, ai);
    if (msg.type === 'presence') {
      if (!await this.checked(peer, {write, ai:ai && write})) return;
      const frame = {type:'presence', value:msg.value, participant:author};
      if (msg.value === null) peer.presence.delete(author.kind);
      else peer.presence.set(author.kind, frame);
      if (ai && peer.aiPresent !== (msg.value !== null)) {
        peer.aiPresent = msg.value !== null;
        this.save(peer);
      }
      this.send(peer, frame);
      await this.broadcast([frame], peer);
      return;
    }
    const frame = {type:'op', id:msg.id, value:msg.value, participant:author};
    const body = await storeFrame(JSON.stringify(frame));
    if (!await this.checked(peer, {write, ai}, msg.id)) return;
    const sql = this.ctx.storage.sql;
    const stored = sql.exec('INSERT INTO ops(actor,id,frame) VALUES(?,?,?) ON CONFLICT(actor,id) DO NOTHING RETURNING seq',
      peer.userId, msg.id, body).toArray();
    if (stored.length) {
      const event = {...frame, seq:stored[0].seq};
      this.send(peer, event);
      await this.broadcast([event], peer);
    } else {
      const [original] = sql.exec('SELECT seq,frame FROM ops WHERE actor=? AND id=?', peer.userId, msg.id).toArray();
      const event = await loadOp(original);
      if (await this.checked(peer)) this.send(peer, event);
    }
  }
}
