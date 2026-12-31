import { readFileSync } from "node:fs";

export function lazyClientScript(path: string, base: string): () => string {
  let script: string | undefined;
  return () => script ??= readFileSync(new URL(path, base), "utf8");
}
