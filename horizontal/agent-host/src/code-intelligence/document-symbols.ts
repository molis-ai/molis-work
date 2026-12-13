import type { WorkspaceDocumentSymbol } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { fileUri, type LspClient, type LanguageServerSpec } from "./lsp-client.js";

/** R8: LSP documentSymbol has two wire shapes, DocumentSymbol and SymbolInformation.
 * Flat locations must designate the document actually supplied to the server. */
interface SymbolReply {
  name: string;
  range?: WorkspaceDocumentSymbol["range"];
  location?: { uri: string; range: WorkspaceDocumentSymbol["range"] };
  children?: SymbolReply[];
}

export async function documentSymbols(
  client: LspClient,
  spec: LanguageServerSpec,
  document: { path: string; text: string; languageId: string },
  options?: { readonly signal?: AbortSignal },
): Promise<WorkspaceDocumentSymbol[]> {
  const uri = fileUri(document.path);
  const reqOptions = options?.signal ? { signal: options.signal } : undefined;
  await client.request("initialize", {
    processId: null, rootUri: null, workspaceFolders: null,
    capabilities: { textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true } } },
    initializationOptions: spec.initializationOptions,
  }, reqOptions);
  client.notify("initialized", {});
  client.openDocument(document);
  const reply = await client.request<SymbolReply[] | null>("textDocument/documentSymbol", { textDocument: { uri } }, reqOptions);
  const symbols: WorkspaceDocumentSymbol[] = [];
  const lines = document.text.split(/\r\n|\r|\n/u);
  const valid = (pos?: { line: number; character: number }) => pos && Number.isInteger(pos.line) && Number.isInteger(pos.character)
    && pos.line >= 0 && pos.line < lines.length && pos.character >= 0 && pos.character <= lines[pos.line]!.length;
  const pending = [...(reply ?? [])].reverse();
  while (pending.length) {
    const item = pending.pop()!;
    const range = item.location ? item.location.uri === uri && item.location.range : item.range;
    if (range && typeof item.name === "string" && item.name && valid(range.start) && valid(range.end)
      && (range.start.line < range.end.line || (range.start.line === range.end.line && range.start.character <= range.end.character))) {
      symbols.push({ name: item.name, range });
    }
    if (item.children) for (let i = item.children.length - 1; i >= 0; i--) pending.push(item.children[i]!);
  }
  return symbols;
}
