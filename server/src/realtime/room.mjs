import {accessRequest, participant} from './protocol.mjs';

// Credentials and presence exist only for the lifetime of an accepted socket.
// An isolate restart disconnects it; the durable ordered op log supports replay.
export class RealtimeRoom {
  constructor(ctx) {
    this.ctx = ctx;
    this.peers = new Set();
    this.tail = Promise.resolve();
  }

  // Serialize admissions, ordered replay and append/fanout across upstream awaits.
  enqueue(work) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  async access(peer, flags) {
    try {
      const response = await this.ctx.exports.RealtimeAuthority.fetch(accessRequest(peer.request, flags));
      return {status:response.status, ...await response.json()};
    } catch {
      return {status:503, error:'TEAM_AUTH_UNAVAILABLE'};
    }
  }

  send(peer, frame) {
    if (!this.peers.has(peer)) return;
    try { peer.socket.send(JSON.stringify(frame)); }
    catch { this.remove(peer); }
  }

  remove(peer) {
    if (!this.peers.delete(peer)) return;
    const participants = [participant(peer)];
    if (peer.presence.has('ai')) participants.push(participant(peer, true));
    this.ctx.waitUntil(this.enqueue(async () => {
      if (peer.channel === 'room') {
        for (const member of participants) await this.broadcast({type:'leave', participant:member});
      }
    }));
  }

  async checked(peer, flags, id) {
    const result = await this.access(peer, flags);
    if (!this.peers.has(peer)) return false;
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
        peer.socket.close(closeCode, code);
        this.remove(peer);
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
    if (peer.ready) this.send(peer, {type:'ready', readOnly, aiAllowed, participant:participant(peer)});
  }

  clearAI(peer) {
    if (peer.presence.delete('ai')) {
      const frame = {type:'presence', value:null, participant:participant(peer, true)};
      this.ctx.waitUntil(this.enqueue(() => this.broadcast(frame)));
    }
  }

  async broadcast(frame) {
    await Promise.all(Array.from(this.peers, async peer => {
      if (await this.checked(peer)) this.send(peer, frame);
    }));
  }

  async fetch(request) {
    return this.enqueue(async () => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/notify') {
        await this.broadcast({type:'change-hint'});
        return new Response(null, {status:204});
      }
      const url = new URL(request.url);
      const peer = {id:crypto.randomUUID(), request:accessRequest(request), channel:url.searchParams.get('channel'),
        presence:new Map()};
      const access = await this.access(peer);
      if (access.status !== 200) return Response.json({error:access.error}, {status:access.status});
      peer.userId = access.userId;
      peer.readOnly = access.readOnly;
      peer.aiAllowed = !access.readOnly && access.aiAllowed === true;
      const after = Number(url.searchParams.get('after') ?? 0);
      if (peer.channel === 'room') {
        this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS ops(seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, id TEXT NOT NULL, frame TEXT NOT NULL, UNIQUE(actor,id))');
        const [{head}] = this.ctx.storage.sql.exec('SELECT COALESCE(MAX(seq),0) AS head FROM ops').toArray();
        if (after > head) return Response.json({error:'INVALID_CURSOR'}, {status:400});
      }
      const [client, socket] = Object.values(new WebSocketPair());
      peer.socket = socket;
      socket.accept();
      socket.addEventListener('message', e => {
        this.ctx.waitUntil(this.enqueue(() => this.message(peer, e.data)).catch(() => {
          socket.close(4503, 'REALTIME_UNAVAILABLE');
          this.remove(peer);
        }));
      });
      socket.addEventListener('close', () => this.remove(peer));
      socket.addEventListener('error', () => this.remove(peer));
      this.peers.add(peer);
      if (this.peers.size === 1) await this.ctx.storage.setAlarm(Date.now() + 3000);
      if (peer.channel === 'room') {
        let cursor = after;
        for (;;) {
          const rows = this.ctx.storage.sql.exec('SELECT seq,frame FROM ops WHERE seq>? ORDER BY seq LIMIT 128', cursor).toArray();
          if (!rows.length || !await this.checked(peer)) break;
          for (const row of rows) this.send(peer, {...JSON.parse(row.frame), seq:row.seq});
          cursor = rows.at(-1).seq;
        }
        const present = Array.from(this.peers).filter(current => current.presence.size);
        await Promise.all(present.map(current => this.checked(current)));
        if (await this.checked(peer)) {
          for (const current of this.peers) {
            for (const frame of current.presence.values()) this.send(peer, frame);
          }
        }
      }
      peer.ready = true;
      this.send(peer, {type:'ready', readOnly:peer.readOnly, aiAllowed:peer.aiAllowed, participant:participant(peer)});
      return new Response(null, {status:101, webSocket:client});
    });
  }

  async alarm() {
    await this.enqueue(async () => {
      await Promise.all(Array.from(this.peers, peer => this.checked(peer)));
      if (this.peers.size) await this.ctx.storage.setAlarm(Date.now() + 3000);
    });
  }

  async message(peer, data) {
    if (!this.peers.has(peer)) return;
    let msg;
    try { msg = typeof data === 'string' && JSON.parse(data); } catch { /* invalid frame */ }
    if (peer.channel !== 'room' || !['presence','op'].includes(msg?.type) ||
        !Object.hasOwn(msg, 'value') || (msg.ai !== undefined && typeof msg.ai !== 'boolean') ||
        (msg.type === 'op' && (typeof msg.id !== 'string' || !msg.id.length))) {
      this.send(peer, {type:'error', code:'INVALID_REALTIME_FRAME'});
      return;
    }
    const ai = msg.ai === true;
    const write = msg.type === 'op' || (ai && msg.value !== null);
    if (!await this.checked(peer, {write, ai:ai && write}, msg.id)) return;
    const author = participant(peer, ai);
    if (msg.type === 'presence') {
      const frame = {type:'presence', value:msg.value, participant:author};
      if (msg.value === null) peer.presence.delete(author.kind);
      else peer.presence.set(author.kind, frame);
      await this.broadcast(frame);
      return;
    }
    const frame = {type:'op', id:msg.id, value:msg.value, participant:author};
    const sql = this.ctx.storage.sql;
    const stored = sql.exec('INSERT INTO ops(actor,id,frame) VALUES(?,?,?) ON CONFLICT(actor,id) DO NOTHING RETURNING seq',
      peer.userId, msg.id, JSON.stringify(frame)).toArray();
    if (stored.length) {
      await this.broadcast({...frame, seq:stored[0].seq});
    } else {
      const [original] = sql.exec('SELECT seq,frame FROM ops WHERE actor=? AND id=?', peer.userId, msg.id).toArray();
      this.send(peer, {...JSON.parse(original.frame), seq:original.seq});
    }
  }
}
