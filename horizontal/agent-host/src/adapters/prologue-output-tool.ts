import { MODEL_SUBMIT_ANSWER_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { validateAgainst, type DynamicTool, type JsonSchema } from "@prologue/sdk";

/** A result travels as validated tool arguments only. The tool has no access to files, actions or persistent state. */
export function outputTool(schema: JsonSchema, timeoutMs: number, submit: (value: unknown) => void | Promise<void>): DynamicTool {
  return {
    registration: {
      name: MODEL_SUBMIT_ANSWER_TOOL,
      description: "Submit the final answer to this request using these structured fields. Call once when the answer is ready.",
      effectKind: "read",
      timeoutMs,
      parameters: schema,
    },
    async run({ args }) {
      const errors = validateAgainst(args, schema);
      if (errors.length) throw new Error(`Invalid answer fields: ${errors.map(error => error.path).join(", ")}`);
      await submit(structuredClone(args));
      return "Answer submitted.";
    },
  };
}
