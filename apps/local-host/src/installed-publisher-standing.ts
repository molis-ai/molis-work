import { pluginErrors, type PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginConsentLedger } from '@molis-ai/molis-work-plugin-runtime';
import { consentRevision } from './consent-revision.js';
import type { PluginPlatform } from './plugin-platform.js';
import { repeatingFailure } from './host-log.js';
import type { RecoveryErrors } from './installed-recovery-errors.js';

/** What a person is told about an installation whose publisher they took back. */
export const PUBLISHER_REVOKED_MESSAGE = '这个插件的发布者已被你撤销信任：它不再运行，数据还在，可以卸载';

/**
 * Whether the publisher behind an installed package is still one the person trusts (ac-trust T5b, BL-559, S-87). A package installation
 * holds the key it was signed with (`publisher_signature`) and may run only while the Home's ledger has that key pinned and not taken
 * back. What the ledger says is kept until the person next changes an agreement in this process (`consentRevision`: pinning and taking
 * back both count), so it is asked once between changes and not on every call. A ledger that cannot be read trusts nobody: the
 * installation stays denied rather than running on a guess.
 */
export function publisherStanding(ledger: Pick<PluginConsentLedger, 'publishers'>) {
  let at = -1, live = new Set<string>();
  // Each standing's own: a ledger it cannot read is written when it starts failing, and again only once it has been read since.
  const ledgerFailures = repeatingFailure('plugins', 'publisher_ledger_unreadable');
  const pinned = (): ReadonlySet<string> => {
    if (at === consentRevision()) return live;
    try { live = new Set(ledger.publishers().filter(pin => !pin.revoked_at).map(pin => pin.key_id)); at = consentRevision(); ledgerFailures.worked('ledger'); }
    catch (error) { live = new Set(); at = -1; ledgerFailures.failed('ledger', error); }
    return live;
  };
  return { trusted: (record: Pick<PluginInstanceRecord, 'publisher_trust' | 'publisher_signature'>): boolean =>
    record.publisher_trust !== 'pinned' || pinned().has(record.publisher_signature) };
}

/**
 * Stopping the installations whose publisher the person took back, their data kept. `suspend` does it to one (startup does, before it
 * would start them); `reconcile` does it to all of a project's once the person has changed an agreement since it last looked, which is
 * when the project is next asked about its plugins. Each project does its own: an installation is already denied at its next effect.
 */
export function publisherStops(c: { standing: ReturnType<typeof publisherStanding>; platformFor(pluginId: string): Pick<PluginPlatform, 'supervisor' | 'runtime'>;
  recoveryErrors: RecoveryErrors; withdraw(pluginId: string): void; records(): PluginInstanceRecord[] }) {
  const suspend = async (record: PluginInstanceRecord) => {
    c.recoveryErrors.set(record.plugin_id, pluginErrors.publisher_revoked(PUBLISHER_REVOKED_MESSAGE));
    c.withdraw(record.plugin_id); c.platformFor(record.plugin_id).supervisor.revoke(record.plugin_id);
    // A start finds the installation `installed` (its running state is each partition instance's, in memory, batch 109-3): stopped here too, it
    // reads `disabled` in this partition, as before the restart, and the Home's install row is left as it is.
    try { if (record.state === 'running' || record.state === 'installed') await c.platformFor(record.plugin_id).runtime.stop(record.install_id); }
    catch (error) { c.recoveryErrors.set(record.plugin_id, pluginErrors.publisher_revoked(PUBLISHER_REVOKED_MESSAGE + '（停用没有完成：' + (error instanceof Error ? error.message : String(error)) + '）')); }
  };
  let reconciledAt = consentRevision(), stopping: Promise<void> = Promise.resolve();
  const stopUntrusted = async () => { for (const record of c.records()) if (!c.standing.trusted(record)) await suspend(record); };
  // A reader that comes while an earlier one's stops are still going waits for them, or it would read an installation as running that is being stopped.
  const reconcile = (): Promise<void> => {
    if (reconciledAt !== consentRevision()) {
      reconciledAt = consentRevision();
      stopping = stopping.catch(() => undefined).then(stopUntrusted).catch(error => {
        reconciledAt = -1;
        throw error;
      });
    }
    return stopping;
  };
  return { suspend, reconcile };
}
