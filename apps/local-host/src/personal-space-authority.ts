import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { homeBinding } from './home-tables.js';

/** A live Host surface owns this admission. It is not an identity stored in a plugin or a database. */
const surfaces = homeBinding<{spaceId: string; assertCurrent(): void}>('personal-space-authority');
export function bindPersonalSpaceAuthority(home: string, spaceId: string, assertCurrent: () => void): () => void {
  if (surfaces.get(home)) throw new ActionError('actions.forbidden', 'Personal space authority already active', { text_key: 'common.error.forbidden' });
  return surfaces.bind(home, {spaceId, assertCurrent});
}
/** Local retained snapshots are account content, even when cloud synchronization is not selected. */
export function assertPersonalSpaceAuthority(home: string, spaceId: string): void {
  const authority = surfaces.get(home);
  if (!authority || authority.spaceId !== spaceId) throw new ActionError('actions.forbidden', 'No active account authority for personal space', { text_key: 'common.error.forbidden' });
  authority.assertCurrent();
}
