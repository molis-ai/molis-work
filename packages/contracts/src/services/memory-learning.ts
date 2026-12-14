import { inputSchemaFor } from "../platform/action-input.js";
import type { ActionDefinition } from "../platform/actions.js";

/** References only: canonical bodies remain with their existing Session owner. */
export interface MemoryLearningRequest { session_id: string; run_id: string }
export interface MemoryLearningTaskRequest extends MemoryLearningRequest { task_key: string }
export interface MemoryLearningResult { outcome: "completed" | "skipped" }
export interface MemoryLearningEnqueued { outcome: "queued" | "skipped"; task_key: string | null }
export type MemoryLearningOwnedSource = Readonly<{ event_id: string; version: string; session_id: string }>;

const ref = { type: "string", minLength: 1, maxLength: 200 } as const;
const taskRef = { type: "string", minLength: 1, maxLength: 2000 } as const;
const request = { type: "object", properties: { session_id: ref, run_id: ref }, required: ["session_id", "run_id"] } as const;
const task = { ...request, properties: { ...request.properties, task_key: taskRef }, required: ["session_id", "run_id", "task_key"] } as const;
const result = { type: "object", properties: { outcome: { enum: ["completed", "skipped"] } }, required: ["outcome"] };
const command = { scope: "project", kind: "operation", effect: "local_write", audiences: ["plugin"], permissions: [], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" } } as const;

/** Admission, current source owner invocation, and formation share the original memory.learn runner. */
export const memoryLearningActions = {
  enqueue: { capability_id: "memory.learning.enqueue", operation: "command", action: { ...command,
    title: "Queue memory learning for completed work", description: "Accept only complete references to the person's originals from a finished run in this installation. Durable queueing does not mean extraction is complete.", input_schema: inputSchemaFor<MemoryLearningRequest>()(request),
    output_schema: { type: "object", properties: { outcome: { enum: ["queued", "skipped"] }, task_key: { anyOf: [taskRef, { type: "null" }] } }, required: ["outcome", "task_key"] } } } as ActionDefinition<MemoryLearningRequest, MemoryLearningEnqueued>,
  run: { capability_id: "memory.learning.run", operation: "command", action: { ...command,
    title: "Run memory learning in the source owner", description: "Keep the source owner's current synchronous business checks in force until the original formation and accounting finish.", input_schema: inputSchemaFor<MemoryLearningTaskRequest>()(task), output_schema: result } } as ActionDefinition<MemoryLearningTaskRequest, MemoryLearningResult>,
  form: { capability_id: "memory.learning.form", operation: "command", action: { ...command,
    title: "Form memories for accepted work", description: "Use the original SDK formation and promotion path only while the current source owner's call is still active.", input_schema: inputSchemaFor<MemoryLearningTaskRequest>()(task), output_schema: result } } as ActionDefinition<MemoryLearningTaskRequest, MemoryLearningResult>,
};
