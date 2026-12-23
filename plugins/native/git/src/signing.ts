import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsIdentity, PluginVcsPreset } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gitChanged, gitRefusal, gitText } from "./errors.js";
import type { SigningChoice, SigningInput, SigningView } from "./signing-schemas.js";
import { folder, optionalGit, type GitPlatform } from "./vcs.js";

/** This project's choice, in the installation's own storage: an installation belongs to one project. */
const SIGNING_KEY = "git-signing";
const DEFAULT: SigningChoice = { how: "git", identity: null };

/** What Git would do by itself here: the person's and the repository's own configuration, `author.*` before `user.*` as Git reads it. */
async function configuredAuthorship(vcs: PluginVcsClient, workspaceId: string) {
  const read = async (key: string) => (await optionalGit(vcs, folder(workspaceId), ["config", "--get", key], 1))?.trim() || null;
  const [authorName, authorEmail, userName, userEmail, signs, format, key] = await Promise.all([read("author.name"), read("author.email"), read("user.name"), read("user.email"),
    optionalGit(vcs, folder(workspaceId), ["config", "--bool", "--get", "commit.gpgsign"], 1).then(value => value?.trim() === "true"), read("gpg.format"), read("user.signingkey")]);
  return { name: authorName ?? userName, email: authorEmail ?? userEmail, signs, format: format ?? "openpgp", key };
}
type Configured = Awaited<ReturnType<typeof configuredAuthorship>>;

/** How a configured key is named to the person: a file by its name, a key in place by its kind, anything else as it is written. */
export function configuredKeyName({ format, key }: Pick<Configured, "format" | "key">): string {
  const kind = format === "ssh" ? "SSH" : format === "x509" ? "X.509" : "GPG";
  if (!key) return kind;
  const literal = /^(?:key::)?((?:ssh|ecdsa|sk)-\S+) /u.exec(key);
  return `${kind} ${literal ? literal[1]! : /[\\/]/u.test(key) ? key.split(/[\\/]/u).at(-1)! : key}`;
}

/** The operations that make a commit. */
const COMMITS: ReadonlySet<string> = new Set(["commit", "merge", "pull"]);
/** For what makes no commit: nothing to say and nothing to set. */
export const NO_AUTHORSHIP: Authorship = { fields: [], presets: [], check: async () => {} };

/** The commits one operation makes: what its review says about who they are by and how they are signed, and the presets that make it so. */
export interface Authorship {
  readonly fields: readonly PluginReviewField[];
  readonly presets: readonly PluginVcsPreset[];
  /** Refuses when Git's own configuration no longer says what the review says. A key chosen here is checked by the platform as it runs. */
  check(vcs: PluginVcsClient): Promise<void>;
}

export function gitSigning(platform: GitPlatform) {
  const saved = (): SigningChoice => {
    const value = platform.services.storage?.get(SIGNING_KEY);
    return typeof value === "string" ? JSON.parse(value) as SigningChoice : DEFAULT;
  };
  const identityOf = (choice: SigningChoice, configured: Configured): PluginVcsIdentity | null =>
    choice.identity ?? (configured.name && configured.email ? { name: configured.name, email: configured.email } : null);

  return {
    async view(vcs: PluginVcsClient, workspaceId: string): Promise<SigningView> {
      const [configured, agent] = await Promise.all([configuredAuthorship(vcs, workspaceId), vcs.signingKeys()]);
      const choice = saved();
      return { how: choice.how, identity: choice.identity, key: choice.how === "ssh" ? { ...choice.key, held: agent.keys.some(key => key.public_key === choice.key.public_key) } : null,
        configured: { name: configured.name, email: configured.email, signs_with: configured.signs ? configuredKeyName(configured) : null }, keys: [...agent.keys], missing: agent.missing ?? null };
    },
    /** Keeps the choice for this project. A key is taken only from what the agent holds now, so its name is the agent's and not the page's. */
    async set(vcs: PluginVcsClient, input: SigningInput): Promise<void> {
      const identity = input.identity ? { name: input.identity.name.trim(), email: input.identity.email.trim() } : null;
      // Git drops these from an identity: what it kept would not be what the person wrote.
      if (identity && (!identity.name || !identity.email || /[<>\p{Cc}]/u.test(identity.name + identity.email) || !/^[^\s@]+@[^\s@]+$/u.test(identity.email))) throw gitRefusal("Commit identity is not usable", { key: "git.error.signing.identity" });
      if (input.how !== "ssh") { platform.services.storage!.set(SIGNING_KEY, JSON.stringify({ how: input.how, identity } satisfies SigningChoice)); return; }
      const key = (await vcs.signingKeys()).keys.find(one => one.public_key === input.public_key);
      if (!key) throw gitRefusal("The chosen signing key is not in ssh-agent", { key: "git.error.signing.key-missing" });
      platform.services.storage!.set(SIGNING_KEY, JSON.stringify({ how: "ssh", key: { public_key: key.public_key, name: key.name }, identity } satisfies SigningChoice));
    },
    async authorship(vcs: PluginVcsClient, workspaceId: string, action: string): Promise<Authorship> {
      if (!COMMITS.has(action)) return NO_AUTHORSHIP;
      const choice = saved(), configured = await configuredAuthorship(vcs, workspaceId), identity = identityOf(choice, configured), label = (key: string) => gitText(key);
      const signature: PluginReviewField = { label_text: label("git.review.field.signature"), value_text: choice.how === "ssh" ? gitText("git.review.value.signed-ssh", { key: choice.key.name || choice.key.public_key.split(" ")[0]! })
        : choice.how === "git" && configured.signs ? gitText("git.review.value.signed-git", { key: configuredKeyName(configured) }) : gitText("git.review.value.unsigned") };
      return {
        fields: [{ label_text: label("git.review.field.author"), ...(identity ? { value: `${identity.name} <${identity.email}>` } : { value_text: gitText("git.review.value.no-identity") }) }, signature],
        presets: [...(choice.identity ? [{ identity: choice.identity }] : []), ...(choice.how === "ssh" ? [{ ssh_signature: choice.key.public_key }] : choice.how === "none" ? ["no-signature" as const] : [])],
        async check(now) {
          if (JSON.stringify(await configuredAuthorship(now, workspaceId)) !== JSON.stringify(configured)) throw gitChanged("Git's identity or signing configuration changed during review", { key: "git.error.signing.changed" });
        },
      };
    },
  };
}
