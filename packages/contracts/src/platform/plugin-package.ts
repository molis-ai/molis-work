import type { PluginManifest } from "./plugin.js";

export interface PluginPackageFile {
  path: string;
  content_base64: string;
}

/** A role material the signed app package declares (`agent`): a text resource, not executable Agent permissions. */
export interface PluginAgentBodyDeclaration {
  name: string;
  purpose: string;
  body: string;
}

/**
 * Wire bytes are signed before the Host projects the role materials into a runtime Manifest. `methods` are the Manifest's own Skill
 * declarations (`PluginMethodDeclaration`), each with its body's path `skills/<skill_id>/SKILL.md` in the package; nothing is derived.
 */
export type PluginAgentPackageManifest = Omit<PluginManifest, "agent"> & {
  agent?: PluginAgentBodyDeclaration[];
};

/** What a package's `manifest.json` holds: a plain Manifest, or one whose `agent` lists role bodies. */
export type PluginPackageManifest = PluginManifest | PluginAgentPackageManifest;

/**
 * A decoded text resource with its identity: a role material's derived id, or a method's own `skill_id`, and a method's `summary` as
 * its purpose. Trust comes from the installation, not this text.
 */
export interface PluginAgentBody {
  kind: "role" | "method";
  entry_id: string;
  prompt_id?: string;
  name: string;
  purpose: string;
  body: string;
  /** A method's declared translations (`AgentSkillDeclaration.locales`), by language. */
  body_by_locale?: Readonly<Record<string, string>>;
}

export interface PluginPackagePayload {
  manifest: PluginPackageManifest;
  files: PluginPackageFile[];
}

export interface PluginPackageBundle {
  payload: PluginPackagePayload;
  signature: null | { algorithm: "ed25519"; value_base64: string };
  /**
   * The public key that checks `signature`, as DER SPKI in base64. The Host never takes it on the package's word: it must hash to the
   * Manifest's `publisher.signature` and to a publisher the person pinned (ac-trust). Null exactly when `signature` is null; the
   * signed bytes cover the payload only.
   */
  publisher_key: null | { algorithm: "ed25519"; spki_base64: string };
}

/** Implemented by the trusted publishing environment, never by Plugin application code. */
export interface PluginPackageSigner {
  readonly publisher_identity: string;
  /** The public half of the signing key, DER SPKI in base64: it goes into the signed package so the Host can check the signature. */
  readonly public_key_spki_base64: string;
  sign(payload: Uint8Array): Uint8Array;
}

/**
 * The code package format: one format for every plugin with code, official or not, and it runs in the ExtensionHost (113 X-2a). A
 * `PluginPackageBundle`'s `payload.files` hold these files, relative to the package root, plus one language file per language the
 * Manifest's `ui.locales.available` declares, at `locales/<language>.json`. It is what the plugin build writes (the studio's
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
} as const;

/**
 * The content package format: the package of a plugin with only declarations (Manifest `kind: "content"`,
 * specs/skill-packs/contract-design.md §3). `payload.files` hold exactly `manifest.json` and the bodies and resources the Manifest's
 * `methods` declare, no more and no fewer, each at a relative path without `..`; there is no code, contract, interface or prompts
 * file. The Host picks the content or the code package reading by the Manifest's `kind` and checks the signature the same way for both.
 */
export const CONTENT_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`. */
  manifest: "manifest.json",
  /** The folder of every Skill: `skills/<skill_id>/`. */
  skills: "skills",
  /** A Skill's body inside its folder, so `skills/<skill_id>/SKILL.md`. */
  body: "SKILL.md",
} as const;
