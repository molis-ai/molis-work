import type { PluginManifest } from "./plugin.js";

export interface PluginPackageFile {
  path: string;
  content_base64: string;
}

/**
 * A method's body as its package ships it (`skills/<skill_id>/SKILL.md`), with the method's own `skill_id` as its id and its `summary`
 * as its purpose. Trust comes from the installation, not this text.
 */
export interface PluginAgentBody {
  entry_id: string;
  name: string;
  purpose: string;
  body: string;
  /** A method's declared translations (`AgentSkillDeclaration.locales`), by language. */
  body_by_locale?: Readonly<Record<string, string>>;
}

/** A content pack being assembled before its manifest file is written. */
export interface ContentPackageDraft {
  readonly manifest: Record<string, unknown>;
  readonly files: readonly PluginPackageFile[];
}

export interface PluginPackagePayload {
  manifest: Omit<PluginManifest, "version"> & { version?: string };
  files: PluginPackageFile[];
}

export interface PluginPackageBundle {
  payload: PluginPackagePayload;
}

/**
 * The code package format: one format for every plugin with code, official or not, and it runs in the ExtensionHost (113 X-2a). A
 * `PluginPackageBundle`'s `payload.files` hold these files, relative to the package root, plus one language file per language the
 * Manifest's `ui.locales.available` declares, at `locales/<language>.json`, and the bodies its Manifest's `methods` and `agent` block declare
 * (`skills/<skill_id>/SKILL.md`; `prompts/<prompt_id>.md`). It is what the plugin build writes (the studio's
 * `builds/<build_uuid>/`); a build's diagnostic report is not part of the package.
 */
export const PLUGIN_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`. */
  manifest: "manifest.json",
  /** The plugin's code: one self-contained ES module whose default export is its `PluginDefinition`; it runs only in the ExtensionHost. */
  entry: "index.mjs",
  /** Optional: the script of the plugin's pages, one self-contained ES module loaded into each page's `srcdoc` frame. */
  client: "client.mjs",
  /** The folder of the language files: `locales/<language>.json`, one per language `ui.locales.available` declares. */
  locales: "locales",
  /**
   * The folder of the Agent prompt bodies: one `prompts/<prompt_id>.md` for each prompt the Manifest's `agent.prompts` declares, and for a
   * child role's own prompt `prompts/<role_id>.md` when it has one, each optionally with `prompts/<id>.<language>.md` for a language
   * `ui.locales.available` declares, as a built-in plugin keeps its prompts.
   */
  prompts: "prompts",
} as const;

/**
 * The content package format: the package of a plugin with only declarations (Manifest `kind: "content"`,
 * specs/skill-packs/contract-design.md §3). `payload.files` hold exactly `manifest.json` and the bodies and resources the Manifest's
 * `methods` declare, no more and no fewer, each at a relative path without `..`; there is no code, contract, interface or prompts
 * file. The Host picks the content or the code package reading by the Manifest's `kind`.
 */
export const CONTENT_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`. */
  manifest: "manifest.json",
  /** The folder of every Skill: `skills/<skill_id>/`. */
  skills: "skills",
  /** A Skill's body inside its folder, so `skills/<skill_id>/SKILL.md`. */
  body: "SKILL.md",
} as const;
