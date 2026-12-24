import type { PluginReviewCommitAs, PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsIdentity } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gitChanged, gitRefusal, gitText, vcsUnavailable } from "./errors.js";
import type { SigningChoice, SigningInput, SigningView } from "./signing-schemas.js";
import { folder, notRepository, optionalGit, runGit, type GitPlatform } from "./vcs.js";

/** This project's choice, in the installation's own storage: an installation belongs to one project. */
const SIGNING_KEY = "git-signing";
const DEFAULT: SigningChoice = { how: "git", identity: null };

/** What Git would do by itself here, as the person and the repository configured it. */
async function configuredAuthorship(vcs: PluginVcsClient, workspaceId: string) {
  const read = async (key: string) => (await optionalGit(vcs, folder(workspaceId), ["config", "--get", key], 1))?.trim() || null;
  const [identity, signs, format, key] = await Promise.all([vcs.commitIdentity({ directory: folder(workspaceId) }),
    optionalGit(vcs, folder(workspaceId), ["config", "--bool", "--get", "commit.gpgsign"], 1).then(value => value?.trim() === "true"), read("gpg.format"), read("user.signingkey")]);
  return { identity, signs, format: format ?? "openpgp", key };
}
/** Who a picked commit was first by: Git keeps that author when it is committed here. */
async function pickedAuthor(vcs: PluginVcsClient, workspaceId: string): Promise<string | null> {
  const picked = await optionalGit(vcs, folder(workspaceId), ["rev-parse", "-q", "--verify", "--end-of-options", "CHERRY_PICK_HEAD"], 1);
  return picked && (await runGit(vcs, folder(workspaceId), ["log", "-1", "--format=%an <%ae>", "--end-of-options", picked.trim()])).trim();
}
type Configured = Awaited<ReturnType<typeof configuredAuthorship>>;
const NOTHING: Configured = { identity: null, signs: false, format: "openpgp", key: null };

/** How a configured key is named to the person: a file by its name, a key in place by its kind, anything else as it is written. */
export function configuredKeyName({ format, key }: Pick<Configured, "format" | "key">): string {
  const kind = format === "ssh" ? "SSH" : format === "x509" ? "X.509" : "GPG";
  if (!key) return kind;
  const literal = /^(?:key::)?((?:ssh|ecdsa|sk)-\S+) /u.exec(key);
  return `${kind} ${literal ? literal[1]! : /[\\/]/u.test(key) ? key.split(/[\\/]/u).at(-1)! : key}`;
}

/** The operations that make a commit. */
const COMMITS: ReadonlySet<string> = new Set(["commit", "commit-push", "merge", "pull"]);
/** For what makes no commit: nothing to say and nothing to set. */
export const NO_AUTHORSHIP: Authorship = { fields: [], check: async () => {} };

/** The commits one operation makes: what the platform is to make of them, and what the review says of the part left to Git's configuration. */
export interface Authorship {
  /** What was chosen here: the platform writes it on the card and carries it out. */
  readonly commit_as?: PluginReviewCommitAs;
  readonly fields: readonly PluginReviewField[];
  /** Refuses when Git's own configuration no longer says what the review says. A key chosen here is checked by the platform as it runs. */
  check(vcs: PluginVcsClient): Promise<void>;
}

/** Characters nobody sees; the platform refuses them too. The two joiners stay: names are written with them. */
const UNSEEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u;
const written = ({ name, email }: PluginVcsIdentity): string => `${name} <${email}>`;

export function gitSigning(platform: GitPlatform) {
  const saved = (): SigningChoice => {
    const value = platform.services.storage?.get(SIGNING_KEY);
    return typeof value === "string" ? JSON.parse(value) as SigningChoice : DEFAULT;
  };

  return {
    /** The choice is the project's own: it is there to read before the folder is made, or holds a repository. */
    async view(workspaceId: string): Promise<SigningView> {
      const vcs = platform.vcs(), made = (await platform.folderOf(workspaceId))?.state === "ok";
      if (!vcs) throw vcsUnavailable();
      const [configured, agent] = await Promise.all([made ? configuredAuthorship(vcs, workspaceId).catch((error: unknown) => { if (notRepository(error)) return NOTHING; throw error; }) : NOTHING, vcs.signingKeys()]);
      const choice = saved();
      return { how: choice.how, identity: choice.identity, key: choice.how === "ssh" ? { ...choice.key, held: agent.keys.some(key => key.public_key === choice.key.public_key) } : null,
        configured: { identity: configured.identity?.author ?? null, signs_with: configured.signs ? configuredKeyName(configured) : null }, keys: [...agent.keys], missing: agent.missing ?? null };
    },
    /** Keeps the choice for this project. A key is taken only from what the agent holds now, so its name is the agent's and not the page's. */
    async set(vcs: PluginVcsClient, workspaceId: string, input: SigningInput): Promise<void> {
      const identity = input.identity ? { name: input.identity.name.trim(), email: input.identity.email.trim() } : null;
      if (identity) {
        const kept = identity.name && !UNSEEN.test(identity.name + identity.email) && /^[^\s@]+@[^\s@]+$/u.test(identity.email) ? (await vcs.commitIdentity({ directory: folder(workspaceId), identity }))?.author : null;
        if (!kept) throw gitRefusal("Commit identity is not usable", { key: "git.error.signing.identity" });
        // Git drops some punctuation: what it would record is not what the person wrote, so they say what they want instead.
        if (written(kept) !== written(identity)) throw gitRefusal("Git would record another commit identity", { key: "git.error.signing.identity-kept", args: { kept: written(kept) } });
      }
      if (input.how !== "ssh") { platform.services.storage!.set(SIGNING_KEY, JSON.stringify({ how: input.how, identity } satisfies SigningChoice)); return; }
      const key = (await vcs.signingKeys()).keys.find(one => one.public_key === input.public_key);
      if (!key) throw gitRefusal("The chosen signing key is not in ssh-agent", { key: "git.error.signing.key-missing" });
      platform.services.storage!.set(SIGNING_KEY, JSON.stringify({ how: "ssh", key, identity } satisfies SigningChoice));
    },
    async authorship(vcs: PluginVcsClient, workspaceId: string, action: string): Promise<Authorship> {
      if (!COMMITS.has(action)) return NO_AUTHORSHIP;
      const choice = saved(), byGit = async (now: PluginVcsClient) => ({ ...await configuredAuthorship(now, workspaceId), picked: action === "commit" ? await pickedAuthor(now, workspaceId) : null });
      const configured = await byGit(vcs), { identity, picked } = configured;
      // A merge or a pull may need no new commit; a commit always does, and Git would refuse it after the person approved.
      if ((action === "commit" || action === "commit-push") && !choice.identity && !identity) throw gitRefusal("Git has no name and email for a commit", { key: "git.error.signing.no-identity" });
      const author: PluginReviewField = { label_text: gitText("git.review.field.author"), ...(!identity ? { value_text: gitText("git.review.value.no-identity") }
        : picked ? { value_text: gitText("git.review.value.picked-author", { author: picked, committer: written(identity.committer) }) }
        : written(identity.author) === written(identity.committer) ? { value: written(identity.author) } : { value_text: gitText("git.review.value.author-committer", { author: written(identity.author), committer: written(identity.committer) }) }) };
      const signature: PluginReviewField = { label_text: gitText("git.review.field.signature"), value_text: configured.signs ? gitText("git.review.value.signed-git", { key: configuredKeyName(configured) }) : gitText("git.review.value.unsigned") };
      return {
        ...(choice.identity || choice.how !== "git" ? { commit_as: { ...(choice.how === "git" ? {} : { signature: choice.how === "ssh" ? { ssh: choice.key.public_key } : "none" }), ...(choice.identity ? { identity: choice.identity } : {}) } } : {}),
        fields: [...(choice.identity ? [] : [author]), ...(choice.how === "git" ? [signature] : [])],
        async check(now) {
          if (JSON.stringify(await byGit(now)) !== JSON.stringify(configured)) throw gitChanged("Git's identity or signing configuration changed during review", { key: "git.error.signing.changed" });
        },
      };
    },
  };
}
