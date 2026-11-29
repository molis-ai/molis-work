import { comparePluginVersions } from '@molis-ai/molis-work-plugin-sdk';
import { pluginErrors, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';

/**
 * A signed package replaces an installed plugin of its own publisher only as its upgrade (BL-623): a higher version whose Manifest says it can
 * be upgraded to from the installed one. The person's confirmation asks this before the publisher is pinned or the package is kept (S-84), and
 * the install lifecycle asks it again when it moves the version: one rule, two places.
 *
 * A Skill pack (a content package, no code) has no versions to be compatible with (user decision 2026-11-28): installing it again replaces the
 * installed one. A higher version in the same scope moves the installation as an upgrade without asking `upgrade_compatibility`; any other is a
 * replacement, which the install lifecycle makes by taking the installed one off and installing the new one (`isSkillPackReplacement`).
 */
export function assertUpgradeOf(next: Pick<PluginManifest, 'version' | 'upgrade_compatibility' | 'kind'>, installedVersion: string): void {
  const refusal = upgradeRefusal(next, installedVersion);
  if (refusal) throw refusal;
}

/** The same rule, answered rather than thrown: undefined when the package is the installed one's upgrade. */
export function upgradeRefusal(next: Pick<PluginManifest, 'version' | 'upgrade_compatibility' | 'kind'>, installedVersion: string): Error | undefined {
  if (comparePluginVersions(next.version, installedVersion) <= 0) return pluginErrors.upgrade_required('这个包的版本是 ' + next.version + '，不高于已装的 ' + installedVersion + '：不是升级');
  if (next.kind === 'content') return undefined;
  const { compatible_from_versions = [], migratable_from_versions = [] } = next.upgrade_compatibility ?? {};
  if (!compatible_from_versions.includes(installedVersion) && !migratable_from_versions.includes(installedVersion)) {
    return pluginErrors.upgrade_required('这个包的清单没有声明能从已装的 ' + installedVersion + ' 升级（upgrade_compatibility）');
  }
  return undefined;
}

/**
 * Whether installing this Skill pack replaces the installed one instead of upgrading it (user decision 2026-11-28): it changes scope (a project
 * and the person's own), it is an earlier version, or it is the same version installed again where it is already installed (`here`). The same
 * version installed into another partition is that one installation enabled there too (BL-b47), and a higher version in the same scope its
 * upgrade. A package with code is never replaced this way: it keeps its upgrade rules.
 */
export function isSkillPackReplacement(next: Pick<PluginManifest, 'version' | 'kind' | 'runtime'>, installed: { version: string; scope: 'home' | 'project'; here: boolean }): boolean {
  if (next.kind !== 'content') return false;
  const scope = next.runtime?.scope === 'home' ? 'home' : 'project', order = comparePluginVersions(next.version, installed.version);
  return scope !== installed.scope || order < 0 || (order === 0 && installed.here);
}
