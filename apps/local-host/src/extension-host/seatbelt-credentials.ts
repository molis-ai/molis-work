import { CREDENTIAL_PATH_RULES } from "@molis-ai/molis-work-contracts/platform/credential-paths";

const separator = String.raw`[/\\]`;
const segment = String.raw`[^/\\]*`;
// isCredentialPath trims the whole path. Seatbelt matches UTF-8 bytes, so multi-byte whitespace characters are alternatives.
const space = `([ \t-\r]|${Array.from("\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff").join("|")})`;
const letterCases = (letter: string) => `${letter}${letter.toUpperCase()}`;
const fold = (word: string) => Array.from(word, letter => {
  if (letter === ".") return "\\.";
  if (letter === "k") return "([kK]|K)"; // Unicode lower-casing maps the Kelvin sign to k.
  return letter === letter.toUpperCase() ? letter : `[${letterCases(letter)}]`;
}).join("");

/** Match a segment that lacks a fixed prefix or suffix, using ERE constructs supported by Seatbelt. */
function withoutEdge(word: string, edge: "prefix" | "suffix"): string {
  const letters = Array.from(word);
  if (edge === "prefix") letters.reverse();
  let pattern = "";
  for (const letter of letters) {
    const mismatch = `[^/\\\\${letter === "." ? "." : letterCases(letter)}]`;
    const alternatives = edge === "prefix"
      ? [mismatch + segment, fold(letter) + pattern]
      : [segment + mismatch, pattern + fold(letter)];
    pattern = `(${(pattern ? alternatives : alternatives.slice(0, 1)).join("|")})?`;
  }
  return pattern;
}

const regex = (pattern: string) => `(regex #"${pattern}")`;
const allSegments = (allowed: string[], last = "") => regex(`^(${separator}(${allowed.join("|")}))*${last}$`);

/** C-03 applies to every path segment. An allowed template or certificate in one segment cannot exempt a credential in another. */
export function seatbeltCredentialDenials(): string {
  const { exact, suffixes, env, pem } = CREDENTIAL_PATH_RULES;
  const names = [...exact.map(fold), ...suffixes.map(suffix => segment + fold(suffix))];
  const envTemplates = segment + `(${env.templateSuffixes.map(fold).join("|")})`;
  const publicPem = `(${[...pem.publicNames.map(fold), segment + fold(pem.publicMarker) + segment + fold(pem.suffix)].join("|")})`;
  const envAllowed = allSegments([withoutEdge(env.prefix, "prefix"), envTemplates], `(${separator}${envTemplates}${space}+)?`);
  const pemAllowed = allSegments([withoutEdge(pem.suffix, "suffix"), publicPem]);
  return [
    "(deny file-read* file-write*",
    `  ${regex(`${separator}(${names.join("|")})(${separator}|${space}*$)`)}`,
    `  (require-all ${regex(separator + fold(env.prefix))} (require-not ${envAllowed}))`,
    `  (require-all ${regex(fold(pem.suffix) + `(${separator}|$)`)} (require-not ${pemAllowed}))`,
    `  (require-all ${regex(fold(pem.suffix) + space + "+$")} (require-not ${regex(separator + publicPem + space + "+$")})))`,
  ].join("\n");
}
