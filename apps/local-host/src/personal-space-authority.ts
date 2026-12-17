import { realpathSync } from 'node:fs';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';

/** A live Host surface owns this admission. It is not an identity stored in a plugin or a database. */
const surfaces = new Map<string, {spaceId: string; assertCurrent(): void}>();
export function bindPersonalSpaceAuthority(home: string, spaceId: string, assertCurrent: () => void): () => void {
  const key = realpathSync(home), authority = {spaceId, assertCurrent};
  if (surfaces.has(key)) throw new ActionError('actions.forbidden', 'Personal space authority already active', { text_key: 'common.error.forbidden' });
  surfaces.set(key, authority);
  return () => { if (surfaces.get(key) === authority) surfaces.delete(key); };
}
/** Local retained snapshots are account content, even when cloud synchronization is not selected. */
export function assertPersonalSpaceAuthority(home: string, spaceId: string): void {
  const authority = surfaces.get(realpathSync(home));
  if (!authority || authority.spaceId !== spaceId) throw new ActionError('actions.forbidden', 'No active account authority for personal space', { text_key: 'common.error.forbidden' });
  authority.assertCurrent();
}
