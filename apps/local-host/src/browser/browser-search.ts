import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "@molis-ai/molis-work-storage";
import { browserErrors } from "./errors.js";
import { readErrorWord } from "../ui-error-words.js";

// R8 catalog data (Q8): public address-bar search templates. Only an explicit selection enables one.
const engines = [
  { id: "bing", name: "Bing", template: "https://www.bing.com/search?q={query}" },
  { id: "google", name: "Google", template: "https://www.google.com/search?q={query}" },
  { id: "duckduckgo", name: "DuckDuckGo", template: "https://duckduckgo.com/?q={query}" },
  { id: "brave", name: "Brave Search", template: "https://search.brave.com/search?q={query}" },
];

export class BrowserSearch {
  private readonly file: string;
  readonly choices = engines.map(({ id, name }) => ({ id, name }));

  constructor(directory: string) { this.file = join(directory, "search-engine"); }

  selected() {
    try {
      const saved = readFileSync(this.file, "utf8");
      return engines.find(engine => engine.id === saved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  select(id: unknown): void {
    const engine = engines.find(candidate => candidate.id === id);
    if (!engine) throw browserErrors.load_failed(readErrorWord("common.error.invalid"));
    atomicWriteFileSync(this.file, engine.id, { durable: true });
  }

  resolve(query: string): { url: string } | { query: string } {
    const engine = this.selected();
    return engine ? { url: engine.template.replace("{query}", () => encodeURIComponent(query)) } : { query };
  }
}
