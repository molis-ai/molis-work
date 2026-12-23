import fs from "node:fs";
import path from "node:path";

/**
 * Every workspace package README carries a `## Development requirements` section (docs/system/DEVELOPMENT-REQUIREMENTS.md): what it
 * owns and does not, its public entry, its dependencies, the invariants a change must keep, the tests to run and the
 * handbooks to read. The check keeps that section true: dependencies match package.json, every listed test and link
 * exists. Wording stays with the people who own the package.
 */
export const DEV_REQUIREMENTS_HEADING = "## Development requirements";
const LABELS = ["Owns", "Does not own", "Public entry", "Depends on", "Invariants", "Run after a change", "Related handbooks"];
/** The words of the dependency line that say the package is a composition root (it depends on what it assembles). */
const COMPOSITION_ROOT = "composition root";
const WORKSPACE_NAME = /@molis-ai\/molis-work-[a-z0-9-]+/gu;
const TEST_PATH = /tests\/[^\s`,;)]+\.test\.(?:ts|mjs)/gu;
const LINK = /\]\(([^)\s]+)\)/gu;

export function devRequirementsSection(readme) {
  const start = readme.indexOf(`\n${DEV_REQUIREMENTS_HEADING}\n`);
  if (start < 0) return undefined;
  const body = readme.slice(start + DEV_REQUIREMENTS_HEADING.length + 2);
  const next = body.search(/^## /mu);
  return next < 0 ? body : body.slice(0, next);
}

/** The dependency line a package's section must carry, derived from its package.json. */
export function expectedDependencyNames(manifest) {
  return Object.keys(manifest.dependencies ?? {}).filter(name => name.startsWith("@molis-ai/molis-work-")).sort();
}

export function checkDevRequirements(repositoryRoot, item, readme, manifest) {
  const errors = [];
  const where = `${item.path}/README.md`;
  const section = devRequirementsSection(readme);
  if (section === undefined) return [`${where}: missing "${DEV_REQUIREMENTS_HEADING}" section`];
  const line = label => section.split("\n").find(text => text.startsWith(`- ${label}:`));
  for (const label of LABELS) if (!line(label)) errors.push(`${where}: development requirements missing "- ${label}:"`);
  const lines = section.split("\n"), at = lines.findIndex(text => text.startsWith("- Invariants:"));
  let invariants = 0;
  while (at >= 0 && lines[at + 1 + invariants]?.startsWith("  - ")) invariants++;
  if (at >= 0 && invariants === 0) errors.push(`${where}: development requirements list no invariant under "- Invariants:"`);
  if (line("Public entry") && !line("Public entry").includes(`\`${item.name}\``)) errors.push(`${where}: Public entry must name \`${item.name}\``);

  const dependencies = line("Depends on");
  if (dependencies) {
    const named = [...new Set(dependencies.match(WORKSPACE_NAME) ?? [])].sort();
    const actual = expectedDependencyNames(manifest);
    const stale = named.filter(name => !actual.includes(name));
    const missing = dependencies.includes(COMPOSITION_ROOT) ? [] : actual.filter(name => !named.includes(name));
    if (stale.length) errors.push(`${where}: Depends on names packages not in package.json: ${stale.join(", ")}`);
    if (missing.length) errors.push(`${where}: Depends on is missing ${missing.join(", ")}`);
  }

  const run = line("Run after a change");
  if (run && !(run.match(TEST_PATH)?.length)) errors.push(`${where}: Run after a change lists no test file`);
  for (const test of new Set(section.match(TEST_PATH) ?? [])) {
    if (!fs.existsSync(path.join(repositoryRoot, test))) errors.push(`${where}: development requirements name missing test ${test}`);
  }
  for (const [, target] of section.matchAll(LINK)) {
    if (/^[a-z]+:/u.test(target)) continue;
    const file = decodeURI(target.split("#")[0]);
    if (file && !fs.existsSync(path.resolve(repositoryRoot, item.path, file))) errors.push(`${where}: development requirements links missing ${target}`);
  }
  return errors;
}
