import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginVcsIdentity, PluginVcsSigningKey } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

/** How this project's commits are signed and who they are by. `git`: as the person's Git is set up; `ssh`: with a key their ssh-agent holds; `none`: unsigned. */
const text = { type: "string" } as const, flag = { type: "boolean" } as const, workspace_id = { type: "string", minLength: 1 } as const;
const identity = nullableSchema(objectSchema({ name: text, email: text }));
const how = { enum: ["git", "ssh", "none"] } as const;

export const signingReadInput = objectSchema({ workspace_id }, []);
export const signingSetInput = objectSchema({ workspace_id, how, public_key: text, identity }, ["how", "identity"]);
export type SigningInput = InferActionInput<typeof signingSetInput>;

const key = { public_key: text, name: text, fingerprint: text } as const;
export const signingOutput = objectSchema({ how, identity, key: nullableSchema(objectSchema({ ...key, held: flag })),
  configured: objectSchema({ identity, signs_with: nullableSchema(text) }),
  keys: arraySchema(objectSchema(key)), missing: nullableSchema({ enum: ["git-too-old", "no-agent"] }) });
export type SigningView = InferActionInput<typeof signingOutput>;

/** What is kept. The key's name is the one the agent gave when it was chosen. */
export type SigningChoice = { readonly how: "git" | "none"; readonly identity: PluginVcsIdentity | null } | { readonly how: "ssh"; readonly key: PluginVcsSigningKey; readonly identity: PluginVcsIdentity | null };

export const keyKnownInput = objectSchema({ public_key: { type: "string", minLength: 1 } });
/** `null` when GitHub could not be asked: no account chosen, or it cannot be reached. */
export const keyKnownOutput = objectSchema({ known: nullableSchema(flag) });
export type KeyKnown = InferActionInput<typeof keyKnownOutput>;
export const withdrawInput = objectSchema({ review_id: { type: "string", minLength: 1 } });
