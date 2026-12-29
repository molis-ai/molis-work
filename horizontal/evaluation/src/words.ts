import type { OwnedTextRef, TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Why a result came out as it did, as it is stored (decision 97): a key of the platform's dictionary and the facts it is written with. The page
 * writes the sentence in the reader's language; anything else reads the key and the arguments.
 */
export const words = (key: string, args?: TextArgs): OwnedTextRef => ({ owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) });
