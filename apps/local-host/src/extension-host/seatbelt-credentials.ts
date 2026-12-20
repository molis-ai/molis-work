import { CREDENTIAL_PATH_RULES } from "@molis-ai/molis-work-contracts/platform/credential-paths";

/**
 * A class of every byte except `chars`. Seatbelt mis-compiles a negated class that lists neighbouring bytes one by one: after a repeated
 * prefix `[^./]` also matches `.`. Neighbours are therefore written as a range (`[^.-/]`), which it compiles correctly.
 */
function notIn(chars: string): string {
  const codes = [...new Set(Array.from(chars, char => char.codePointAt(0)!))].sort((a, b) => a - b);
  const write = (code: number) => (code === 0x5c ? "\\\\" : String.fromCodePoint(code));
  const parts: string[] = [];
  for (let start = 0, end = 0; start < codes.length; start = ++end) {
    while (codes[end + 1] === codes[end]! + 1) end += 1;
    parts.push(end === start ? write(codes[start]!) : `${write(codes[start]!)}-${write(codes[end]!)}`);
  }
  return `[^${parts.join("")}]`;
}

const separator = String.raw`[/\\]`;
// isCredentialPath drops empty and `.` segments, which a name holding backslashes can still spell out.
const between = `${separator}(\\.?${separator})*`;
const segment = `${notIn("/\\")}*`;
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
    const mismatch = notIn(`/\\${letter === "." ? "." : letterCases(letter)}`);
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
  const { exact, nested, suffixes, env, pem } = CREDENTIAL_PATH_RULES;
  const names = [...exact.map(fold), ...nested.map(entry => entry.split("/").map(fold).join(between)), ...suffixes.map(suffix => segment + fold(suffix))];
  // Renaming a folder above an entry of several segments (`.config` to `c`) would take what is in it off the list: those folders stay put; a plain file of that name does not.
  const holders = [...new Set(nested.flatMap(entry => entry.split("/").map((_, index, parts) => parts.slice(0, index).map(fold).join(between))))].filter(Boolean);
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
    `(deny file-write-unlink (require-all (vnode-type DIRECTORY) ${regex(`${separator}(${holders.join("|")})$`)}))`,
  ].join("\n");
}
