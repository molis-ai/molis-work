import {AccessChanged, commitContent, prepareParts, readParts} from '../team-content.mjs';
import {GatewayError, unavailable} from './bindings.mjs';

const cancelled = () => new GatewayError(409,'TEAM_AI_CANCELLED');

export function manifest(db, reference) {
  return db.prepare('SELECT reference AS payload,parts,model,truncated,cancelled FROM team_ai_results WHERE reference=?')
    .bind(reference).first();
}

export async function saveResult(db, state, result, signal) {
  const reference = state.referenceId;
  const parts = prepareParts(db, reference, new TextEncoder().encode(result.text).buffer);
  const model = typeof result.configuredModel === 'string' ? result.configuredModel : null;
  const receipt = db.prepare('INSERT INTO team_ai_results(reference,parts,model,truncated) VALUES(?,?,?,?)')
    .bind(reference,parts.length,model,result.truncated ? 1 : 0);
  if (signal.aborted) throw cancelled();
  let cancellation;
  const cancel = () => {
    cancellation = db.prepare('INSERT INTO team_ai_results(reference,cancelled) VALUES(?,1) ON CONFLICT DO NOTHING')
      .bind(reference).run();
    cancellation.catch(() => {});
  };
  signal.addEventListener('abort',cancel,{once:true});
  try {
    await commitContent(db,state.proof,[receipt,...parts]);
    if (signal.aborted) {
      await deleteResult(db, reference);
      throw cancelled();
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if (error instanceof AccessChanged) throw new GatewayError(403,error.message);
    // D1 may have committed before the response was lost. Recover by reference.
    const row = await manifest(db,reference);
    if (row?.cancelled) throw cancelled();
    if (!row) throw error;
    if (signal.aborted) {
      await deleteResult(db, reference);
      throw cancelled();
    }
  } finally {
    signal.removeEventListener('abort',cancel);
    await cancellation;
  }
}

export async function readResult(db, reference) {
  const row = await manifest(db,reference);
  if (!row || row.cancelled) throw unavailable();
  const text = await (await readParts(db,row)).text();
  return {text,...(row.model && {configuredModel:row.model}),...(row.truncated && {truncated:true})};
}

export async function deleteResult(db, reference) {
  await db.batch([
    db.prepare('DELETE FROM team_content_parts WHERE payload=?').bind(reference),
    db.prepare('DELETE FROM team_ai_results WHERE reference=?').bind(reference),
  ]);
}
