import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const directories = process.argv.slice(2);
if (directories.length === 0 || directories.some(name => name !== "prompts" && name !== "methods")) {
  throw new Error("Pass the native package's prompts and/or methods directories");
}

const files = Object.fromEntries(directories.flatMap(directory =>
  readdirSync(directory, { withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith(".md"))
    .map(({ name }) => {
      const path = directory + "/" + name;
      return ["/" + path, readFileSync(path, "utf8")];
    })));

// Native releases archive the factory's module graph. Include these bytes in that graph
// so restoring an old factory does not look for its Markdown beside the current build.
// A prompt has one body: `prompts/<prompt_id>.md`, read as a package's own files are (`readPackagedPrompts`).
const promptBodies = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("/prompts/"))
  .map(([path, text]) => [path.slice("/prompts/".length, -".md".length), text.trimEnd()]));

const methodBodies = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("/methods/"))
  .map(([path, text]) => {
    if (!text.trim()) throw new Error("Empty method: " + path);
    return [path.slice("/methods/".length, -".md".length), text];
  }));

writeFileSync("dist/native-markdown.js", `export const promptBodies = Object.freeze(${JSON.stringify(promptBodies)});
const methods = ${JSON.stringify(methodBodies)};
export function methodBody(id) {
  if (!Object.hasOwn(methods, id)) throw new Error("Missing bundled method: " + id);
  return methods[id];
}
`);
