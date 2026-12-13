import type { ShelfExecutionControl } from "./contract.js";

export async function beforeShelfEffect(control?: ShelfExecutionControl): Promise<void> {
  control?.signal?.throwIfAborted();
  control?.assertCurrent?.();
  await control?.beforeEffect?.();
  control?.signal?.throwIfAborted();
  control?.assertCurrent?.();
}
