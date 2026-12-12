// Decision 90 one-way veto: exact native tool identifiers and environment substitutions only add a native-runtime requirement.
const NATIVE_TOOL_SYNTAX = /(?:\bmcp__[a-z0-9_-]+__[a-z0-9_-]+\b|\$\{(?:CLAUDE|CODEX|CURSOR)_[a-z0-9_]+\})/iu;

/** The same resource and native tool checks for discovery and an installed, verified Skill. */
export function nativeSkill(body: string, resources: readonly { path: string; script?: boolean; binary?: boolean }[]): boolean {
  return resources.some(file => file.script || file.binary || !/\.(?:md|mdx|txt|json|jsonc|ya?ml|toml|csv|tsv|xml|svg)$/i.test(file.path))
    || NATIVE_TOOL_SYNTAX.test(body);
}
