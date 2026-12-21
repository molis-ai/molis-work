import { declaresOnly } from '@molis-ai/molis-work-contracts/platform/plugin';
/**
 * The Skill packs that come with the system (用户 2026-11-14 定): packs under `plugins/content/` whose `pack-content.json`
 * writes `system`, packed by `pnpm build` into `system-skills/` in this package's build output. They are the Host's own content, as a
 * built-in plugin's methods are: nobody installs or removes one, each is in every Home's Skill catalog from the first start,
 * and each Skill is in the pack's `default_state` until the person changes it in the catalog. Nothing else names this folder; only a
 * test hands the Host another (`MolisWorkLocalHostOptions.systemSkillsDirectory`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginManifest, PluginAgentBody } from '@molis-ai/molis-work-contracts/platform/plugin';
import { pluginPackageDigest } from '@molis-ai/molis-work-plugin-runtime';
import { completeContentPackagePayload } from '@molis-ai/molis-work-plugin-sdk';
import { hostLog } from '@molis-ai/molis-work-host-base';
import { readKeptPackage, type KeptPackage } from '../plugin-package.js';

/** A system pack's place in a `SkillSelection`: there is no installation, so its id is the pack's. */
export const systemPackInstallId = (pluginId: string) => `system:${pluginId}`;

export interface SystemSkillPack {
  manifest: PluginManifest;
  digest: string;
  bodies: readonly PluginAgentBody[];
  localePacks: KeptPackage['localePacks'];
  default_state: 'auto' | 'manual';
  skill_default_states?: Readonly<Record<string, 'auto' | 'manual'>>;
  /** A declared resource's bytes, by its package path. */
  file(path: string): Uint8Array | undefined;
}

export function systemSkillsDirectory(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'system-skills');
}

const read = new Map<string, readonly SystemSkillPack[]>();

/** Every pack in the folder, read once per process: the folder is build output and does not change under a running Host. */
export function systemSkillPacks(directory = systemSkillsDirectory()): readonly SystemSkillPack[] {
  const held = read.get(directory);
  if (held) return held;
  const packs: SystemSkillPack[] = [];
  let names: string[] = [];
  try { names = readdirSync(directory).filter(name => name.endsWith('.json')).sort(); } catch { /* A build without system packs has no folder. */ }
  for (const name of names) {
    try {
      const { default_state, skill_default_states: rawOverrides, manifest: declared, files } = JSON.parse(readFileSync(path.join(directory, name), 'utf8')) as {
        default_state?: unknown; skill_default_states?: unknown; manifest: Record<string, unknown>; files: Array<{ path: string; content_base64: string }> };
      if (default_state !== 'auto' && default_state !== 'manual') throw new Error("Skill default_state must be auto or manual");
      let skill_default_states: Record<string, 'auto' | 'manual'> | undefined;
      if (rawOverrides !== undefined) {
        if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
          throw new Error("Skill skill_default_states must be an object");
        }
        skill_default_states = {};
        for (const [skillId, state] of Object.entries(rawOverrides as Record<string, unknown>)) {
          if (state !== 'auto' && state !== 'manual') throw new Error(`Skill default state for ${skillId} must be auto or manual`);
          skill_default_states[skillId] = state;
        }
      }
      const payload = completeContentPackagePayload({ manifest: declared, files }, { publisher_id: 'molis-work' });
      const kept = readKeptPackage(payload);
      if (!declaresOnly(kept.manifest) || name !== `${kept.manifest.plugin_uuid}.json`) throw new Error("Expected a content-only system skill pack named by plugin UUID");
      const bytes = new Map(files.map(file => [file.path, Buffer.from(file.content_base64, 'base64')]));
      packs.push({ manifest: kept.manifest, digest: pluginPackageDigest(payload), bodies: 'agentBodies' in kept ? kept.agentBodies : [], localePacks: kept.localePacks, default_state,
        ...(skill_default_states ? { skill_default_states } : {}), file: at => bytes.get(at) });
    } catch (error) { hostLog.warn('skills', 'system_pack_unreadable', error, { file: name }); }
  }
  read.set(directory, packs);
  return packs;
}
