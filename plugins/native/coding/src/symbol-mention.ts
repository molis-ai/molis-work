import type { WorkspaceDocumentSymbol } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

/** R8: @ mention syntax (F4) and UTF-8 percent-encoding. Keep names readable in the composer. Escape punctuation and spaces which would end a mention. */
function symbolToken(name: string) {
  return name.replace(/[^\p{L}\p{M}\p{N}_$-]/gu, char => Array.from(new TextEncoder().encode(char), byte => "%" + byte.toString(16).padStart(2, "0")).join(""));
}

export function symbolMentionNames(symbols: readonly WorkspaceDocumentSymbol[]) {
  const counts = new Map<string, number>();
  for (const symbol of symbols) counts.set(symbol.name, (counts.get(symbol.name) ?? 0) + 1);
  return symbols.map(symbol => {
    const start = symbol.range.start;
    const token = symbolToken(symbol.name) + (counts.get(symbol.name)! > 1 ? `:${start.line + 1}:${start.character + 1}` : "");
    return { ...symbol, token };
  });
}
