import { readFileSync } from "node:fs";
/**
 * 08's Skill parts (docs/design/skill-packs): the three states, the facts, a package's Skills in an install review, choosing their states
 * after installing, importing from a local Agent, and one Skill's detail. The 「能力包」 page (settings-kit.ts) draws a Skill with
 * `detail`; the plugin install review with `preview` and `enable`.
 */
export const SKILL_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-skills-client.js", import.meta.url), "utf8").trim();
