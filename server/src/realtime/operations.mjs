import {commitContent, prepareParts, readParts} from '../team-content.mjs';

const encoder = new TextEncoder();

async function pack(frame) {
  const bytes = encoder.encode(JSON.stringify(frame));
  if (bytes.byteLength >= 1024) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    const packed = await new Response(stream).arrayBuffer();
    if (packed.byteLength < bytes.byteLength) return {compressed:1, data:packed};
  }
  return {compressed:0, data:bytes.buffer};
}

async function unpack(db, row) {
  const blob = await readParts(db,row);
  const text = row.compressed
    ? await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : await blob.text();
  return {...JSON.parse(text),seq:row.seq};
}

export async function roomHead(db, room) {
  return db.prepare('SELECT COALESCE(MAX(seq),0) AS head FROM team_room_ops WHERE room=?').bind(room).first('head');
}

export async function replayPage(db, room, cursor) {
  const {results} = await db.prepare('SELECT seq,payload,compressed,parts FROM team_room_ops WHERE room=? AND seq>? ORDER BY seq LIMIT 16')
    .bind(room,cursor).all();
  return Promise.all(results.map(row => unpack(db,row)));
}

export async function prepareOperation(frame) {
  const key = encoder.encode(JSON.stringify([frame.participant.userId,frame.id]));
  const digest = await crypto.subtle.digest('SHA-256',key);
  const operation = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
  return {operation,...await pack(frame)};
}

// The room object serializes attempts. The unique key is also enforced in D1
// so a competing instance can never allocate two receipts for one operation.
export async function commitOperation(db, room, permit, frame, {operation,compressed,data}) {
  const {proof,project,plugin,epoch} = permit;
  const guard = db.prepare('INSERT INTO team_room_guard(space,project,plugin,epoch) VALUES(?,?,?,?)')
    .bind(proof.space,project,plugin,epoch);
  const prior = await db.prepare('SELECT seq,payload,compressed,parts FROM team_room_ops WHERE room=? AND operation=?')
    .bind(room,operation).first();
  if (prior) {
    const event = await unpack(db,prior);
    await commitContent(db,proof,[guard]);
    return {event, replay:true};
  }
  const payload = crypto.randomUUID();
  const chunks = prepareParts(db,payload,data);
  const insert = db.prepare(`INSERT INTO team_room_ops(room,seq,operation,payload,compressed,parts)
    SELECT ?,COALESCE(MAX(seq),0)+1,?,?,?,? FROM team_room_ops WHERE room=? RETURNING seq`)
    .bind(room,operation,payload,compressed,chunks.length,room);
  const [, stored] = await commitContent(db,proof,[guard,insert,...chunks]);
  return {event:{...frame,seq:stored.results[0].seq}, replay:false};
}
