// Commit authorization and all readable bytes in one D1 batch. The DO only
// schedules the work. A failed assertion must roll back receipts and sequence too.
export class AccessChanged extends Error {}

export async function commitContent(db, proof, statements) {
  try {
    const [, ...results] = await db.batch([
      db.prepare('INSERT INTO team_access_guard(proof) VALUES(?)').bind(JSON.stringify(proof)),
      ...statements,
    ]);
    return results;
  } catch (error) {
    const message = String(error) + ' ' + String(error.cause);
    for (const code of ['TEAM_ACCESS_CHANGED','TEAM_PROJECT_DENIED']) {
      if (message.includes(code)) throw new AccessChanged(code);
    }
    throw error;
  }
}

// Bound each D1 row well below a full 2 MiB frame. Split bytes, never UTF-16
// characters, so a chunk boundary cannot damage a surrogate pair.
const partBytes = 256 * 1024;
export function prepareParts(db, payload, data) {
  const statements = [];
  for (let offset = 0; offset < data.byteLength; offset += partBytes) {
    statements.push(db.prepare('INSERT INTO team_content_parts(payload,part,bytes) VALUES(?,?,?)')
      .bind(payload, statements.length, data.slice(offset, offset + partBytes)));
  }
  return statements;
}

export async function readParts(db, {payload, parts}) {
  const chunks = [];
  for (let part = 0; part < parts; part++) {
    const bytes = await db.prepare('SELECT bytes FROM team_content_parts WHERE payload=? AND part=?')
      .bind(payload, part).first('bytes');
    if (!bytes) throw new Error('Missing committed content');
    chunks.push(new Uint8Array(bytes));
  }
  return new Blob(chunks);
}

export function digestHex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Text(text) {
  return digestHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
