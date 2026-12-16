import type { PluginContribution, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';

/** Missing implementations are unavailable, but undeclared or malformed implementations cannot activate. */
export function syncContributionProblems(manifest: PluginManifest, contribution: PluginContribution): string[] {
  if (contribution.sync === undefined) return [];
  if (!Array.isArray(contribution.sync)) return ['Sync bindings must be an array'];
  const declared = new Set(manifest.sync?.collections.map(collection => collection.id) ?? []);
  const seen = new Set<string>(), problems: string[] = [];
  for (const binding of contribution.sync) {
    if (!binding || !declared.has(binding.collection_id) || seen.has(binding.collection_id)) {
      problems.push('Undeclared or duplicate sync collection'); continue;
    }
    seen.add(binding.collection_id);
    if(binding.hasReference!==undefined&&typeof binding.hasReference!=='function')problems.push('Sync reference check must be a function');
    const replica = binding.replica;
    if (!replica || typeof replica !== 'object' || ['next', 'acknowledge', 'receive', 'cursor', 'counts', 'conflicts', 'resolve'].some(name =>
      typeof Reflect.get(replica, name) !== 'function')) problems.push('Missing incremental sync implementation');
    if (binding.content && (typeof binding.content.encode !== 'function' || typeof binding.content.decode !== 'function')) problems.push('Incomplete sync attachment codec');
  }
  return problems;
}
