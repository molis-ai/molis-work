import type { PluginManifest } from "./plugin.js";
import type { SandboxJson } from "./plugin-sandbox.js";

export interface PluginPackageFile {
  path: string;
  content_base64: string;
}

/** A role material the signed app package declares (`agent`): a text resource, not executable Agent permissions. */
export interface SandboxAgentBodyDeclaration {
  name: string;
  purpose: string;
  body: string;
}

/**
 * Wire bytes are signed before the Host projects the role materials into a runtime Manifest. `methods` are the Manifest's own Skill
 * declarations (`PluginMethodDeclaration`), each with its body's path `skills/<skill_id>/SKILL.md` in the package; nothing is derived.
 */
export type SandboxPackageManifest = Omit<PluginManifest, "agent"> & {
  agent?: SandboxAgentBodyDeclaration[];
};
export type PluginPackageManifest = PluginManifest | SandboxPackageManifest;

/**
 * A decoded text resource with its identity: a role material's derived id, or a method's own `skill_id`, and a method's `summary` as
 * its purpose. Trust comes from the installation, not this text.
 */
export interface SandboxAgentBody {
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
 * The sandbox package format. A plugin that runs in the Host's sandbox (not in the Host's process) is installed from a
 * `PluginPackageBundle` whose `payload.files` hold exactly these files, relative to the package root. Any author can produce
 * one; the plugin studio is one author of it. The Host reads only this format: it checks the files against each other and against
 * the Manifest, and refuses a package that does not match before it writes anything (`plugin.declaration_invalid`).
 * The field-by-field description is in docs/platform/PLUGIN-DEVELOPMENT.md, “沙箱包格式”.
 */
export const SANDBOX_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`; the Host rebuilds it from the other files and refuses a package whose Manifest differs. */
  manifest: "manifest.json",
  /** The plugin's code, one self-contained ES module that exports its operations; it runs only in the sandbox process. */
  entrypoint: "plugin.mjs",
  /** The plugin's contract: its id, pages and regions, operations with schemas and the effects each one declares. */
  contract: "contract.json",
  /** The plugin's interface: see `SandboxPackageInterface`. */
  interface: "interface.json",
  /** What the plugin tells the model: an array of `SandboxPackagePrompt`. */
  prompts: "prompts.json",
} as const;

/**
 * The content package format: the package of a plugin with only declarations (Manifest `kind: "content"`,
 * specs/skill-packs/contract-design.md §3). `payload.files` hold exactly `manifest.json` and the bodies and resources the Manifest's
 * `methods` declare, no more and no fewer, each at a relative path without `..`; there is no code, contract, interface or prompts
 * file. The Host picks the content or the sandbox parse by the Manifest's `kind` and checks the signature the same way for both.
 */
export const CONTENT_PACKAGE_FILES = {
  /** The Manifest, the same object as `payload.manifest`. */
  manifest: "manifest.json",
  /** The folder of every Skill: `skills/<skill_id>/`. */
  skills: "skills",
  /** A Skill's body inside its folder, so `skills/<skill_id>/SKILL.md`. */
  body: "SKILL.md",
} as const;

/** One prompt a sandbox plugin declares; the Host registers it so the person sees and edits it with every other prompt. */
export interface SandboxPackagePrompt {
  id: string;
  title: string;
  purpose: string;
  body: string;
}

/**
 * `interface.json`. Its objects use the vocabulary of the UI catalog (`/__ui/catalog`), which the Host validates against
 * `contract.json`; a field the Host does not know is refused, not ignored.
 */
export interface SandboxPackageInterface {
  /** The parts of the plugin's pages: `{ id, pageId, regionId, intent, purpose, props, read?, submit? }` each. */
  parts: SandboxJson[];
  /** The same parts as assembled: each part plus `kind`, the UI catalog component chosen for it among the ones its data allows. */
  nodes: SandboxJson[];
  /** How the pages are laid out and each part looks: `{ version: 1, pages, parts }`. Without it the Host lays the parts out in order. */
  presentation?: SandboxJson;
  /** Browser checks the author ran; advisory, the Host does not run them. */
  acceptance?: SandboxJson[];
}
