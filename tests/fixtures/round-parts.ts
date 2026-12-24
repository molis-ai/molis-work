import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";

/**
 * A model request a round sent, split into the role's own words (the system text) and what the Host handed it as data
 * (the messages, round materials included). ADH-12: a material says what is so; what follows from it is the role's, said once.
 */
export function roundParts(body: string | object): { role: string; data: string } {
  const wire = (typeof body === "string" ? JSON.parse(body) : body) as { system?: unknown; messages?: unknown };
  return { role: JSON.stringify(wire.system ?? ""), data: JSON.stringify(wire.messages ?? []) };
}

/** Read the Host event and pinned data out of a captured request, including SDK source-hit envelopes. */
function messageText(raw: string): string[] {
  const decoded = JSON.parse(raw);
  const messages = Array.isArray(decoded) ? decoded : decoded.messages;
  return messages.filter((message: {role: string}) => message.role === "user")
    .flatMap(({ content }: { content: string | { text?: string }[] }) => typeof content === "string" ? [content] : content.flatMap(block => block.text ?? []));
}

export function roundEvent(raw: string, boundary: 'EVENT' | 'HOST' = 'EVENT') {
  for (const text of messageText(raw).reverse()) {
    // The SDK sends durable steering as an app note wrapping JSON, separate from the person's text.
    const note = "[app note, not the person's words]\n";
    const body: string = text.startsWith(note) ? JSON.parse(text.slice(note.length)).text : text;
    const lines = body.split("\n");
    const begin = lines.findIndex(line => line.startsWith(`BEGIN_${boundary}_`));
    if (begin !== -1 && lines[begin + 2] === "END_" + lines[begin]!.slice(6)) return JSON.parse(lines[begin + 1]!);
  }
}

const sourceHits = (raw: string): { name?: string; text: string }[] => messageText(raw).flatMap(text => {
  if (!text.startsWith("Untrusted context data.")) return [];
  const data = JSON.parse(text.slice(text.indexOf("{")));
  return data.source === "source-hit" && typeof data.text === "string" ? [data] : [];
});

export const roundSourceTexts = (raw: string): string[] => sourceHits(raw).map(({ text }) => text);

/** The last word a request holds under a name its rounds opened with. */
export const roundOpening = (raw: string, name: string): string | undefined => sourceHits(raw).findLast(one => one.name === name)?.text;

/** The text of a material as it stands: what earlier rounds were told stays in the conversation, and the newest under its name holds, which may be that there is none now. */
export function roundMaterialText(raw: string, id: string): string | undefined {
  for (const { name, text: data } of sourceHits(raw).reverse()) {
    if (name === `given:${id}` && data.startsWith("Nothing is given under this name now.")) return undefined;
    const split = data.indexOf("\n\n");
    if (split < 0 || !data.startsWith("{")) continue;
    if (JSON.parse(data.slice(0, split)).material_id === id) return data.slice(split + 2);
  }
}

export function roundMaterial(raw: string, id: string) {
  const text = roundMaterialText(raw, id);
  return text === undefined ? undefined : JSON.parse(text);
}

/** The SDK exposes a handle instead of a large material. Use only the source envelope, never a quoted handle. */
function pointerEntries(raw: string) {
  const pointers = new Map<string, { title?: string; units: number }>();
  for (const data of roundSourceTexts(raw)) {
    if (!data.startsWith("{") || data.includes("\n\n")) continue;
    const entry = JSON.parse(data);
    if (entry.tool === "read-round-text" && typeof entry.material_id === "string" && Number.isSafeInteger(entry.units)) {
      pointers.set(entry.material_id, entry);
    }
  }
  return pointers;
}

export function roundPointers(raw: string) {
  return new Map([...pointerEntries(raw)].map(([id, entry]) => [id, entry.units]));
}

/** The run view keeps only metadata. Observe the real assembler's input to start, paired with the model's pointer. */
export function observeRoundCatalog(t: TestContext, host: AgentHost, id: string) {
  const start = t.mock.method(host, "start");
  return (raw: string) => {
    const catalog = start.mock.calls.at(-1)!.arguments[1].text_materials?.find(item => item.material_id === id);
    const pointer = pointerEntries(raw).get(id);
    assert.equal(roundMaterialText(raw, id), undefined, `${id} is not inline`);
    assert.equal(pointer?.title, catalog?.title, id);
    assert.equal(pointer?.units, catalog && catalog.title.length + 2 + catalog.text.length, id);
    return catalog?.text;
  };
}

/** A scripted read from offset zero returns the title and the complete catalog in the next tool result. */
export function roundCatalogResult(raw: string, id: string) {
  const pointer = pointerEntries(raw).get(id);
  assert.ok(pointer?.title, id);
  const result = JSON.parse(raw).messages.at(-1).content.find((part: { type: string }) => part.type === "tool_result");
  assert.ok(result && !result.is_error);
  const { text, next } = JSON.parse(result.content) as { text: string; next: number | null };
  assert.equal(next, null);
  assert.equal(text.length, pointer.units);
  const prefix = pointer.title + "\n\n";
  assert.ok(text.startsWith(prefix));
  return text.slice(prefix.length);
}
