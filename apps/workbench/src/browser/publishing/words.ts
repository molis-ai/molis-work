import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";

type Versioned = { readonly version: AssetRef };
/** A version inside a sentence: its number, or the day it was fixed where its owner gives none. */
export const versionName = ({ version: { snapshot } }: Versioned): string =>
  snapshot.ordinal ? globalThis.t.text("workbench.publishing.version", { n: snapshot.ordinal }) : globalThis.t.text("workbench.publishing.version-of", { at: dateArg(snapshot.at, "month-day") });
/** The same, where it stands first or alone. */
export const versionHeading = ({ version: { snapshot } }: Versioned): string =>
  snapshot.ordinal ? globalThis.t.text("workbench.publishing.version-heading", { n: snapshot.ordinal }) : globalThis.t.text("workbench.publishing.version-of-heading", { at: dateArg(snapshot.at, "month-day") });
export const day = (at: string): string => globalThis.t.text("workbench.publishing.day", { at: dateArg(at, "month-day") });
