import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";

type Step = Record<string, unknown> & { phase: string; expected_version?: number };
type Row = { by: unknown; steps: Record<string, Step> };
const rowOf = (ledger: MemoryLedgerPort, actor: string, operation: string) => ledger.task("operation", actor, operation)?.body as Row | undefined;
const stepsOf = (ledger: MemoryLedgerPort, actor: string, operation: string) =>
  ({ ...ledger.recordedSteps(actor, operation) as Record<string, Step>, ...rowOf(ledger, actor, operation)?.steps });

/** `id` is `<operation>:<step>`; an operation's own id may hold colons too. */
function split(ledger: MemoryLedgerPort, actor: string, id: string): [string, string] | undefined {
  for (let at = id.lastIndexOf(":"); at > 0; at = id.lastIndexOf(":", at - 1))
    if (id.slice(at + 1) in stepsOf(ledger, actor, id.slice(0, at))) return [id.slice(0, at), id.slice(at + 1)];
  return undefined;
}

/** What one step of an operation has written down, under way or finished. */
export function operationStep(ledger: MemoryLedgerPort, actor: string, id: string): { at: string; body: Step } | null {
  const found = split(ledger, actor, id);
  if (!found) return null;
  const step = stepsOf(ledger, actor, found[0])[found[1]]!;
  return { at: String(step.at), body: step };
}

/** Every step of one operation, under way or finished. */
export function operationSteps(ledger: MemoryLedgerPort, actor: string, operation: string): Record<string, Step> { return stepsOf(ledger, actor, operation); }

/** Puts a step in place of the one written down (`null`: takes it away), as damage or an earlier attempt would have left it. */
export function saveOperationStep(ledger: MemoryLedgerPort, actor: string, operation: string, key: string, body: object | null): void {
  const steps: Record<string, object> = stepsOf(ledger, actor, operation), at = new Date().toISOString(), row = rowOf(ledger, actor, operation);
  if (body) steps[key] = { operation_id: `${operation}:${key}`, at, ...body }; else delete steps[key];
  ledger.transaction(() => {
    // A finished operation keeps its steps with the changes it recorded; there is only one place to look after this.
    for (const change of ledger.changes(actor, -1)) if (change.operation_id === operation && change.steps) { const { steps: _steps, ...rest } = change; ledger.saveChange(rest); }
    ledger.saveTask("operation", actor, operation, { by: row?.by ?? "person", steps }, at);
  });
}
