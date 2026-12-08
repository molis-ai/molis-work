import type { ActionCallContext, ActionClient, ActionDefinition, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";

/** Narrowly adds ActionDefinition<Input, Output> inference to an ActionClient/ActionService invoke() in tests without changing runtime behavior. */
export type TypedActionClient<Base extends Pick<ActionClient, "invoke"> = ActionClient> = Omit<Base, "invoke"> & {
  invoke<Input, Output>(caller: ActionCallContext, reference: ActionDefinition<Input, Output>, input: Input): Promise<Output>;
  invoke(caller: ActionCallContext, reference: ActionReference, input: unknown): Promise<unknown>;
};

export function typedActionClient<Base extends Pick<ActionClient, "invoke">>(client: Base): TypedActionClient<Base> {
  return client as TypedActionClient<Base>;
}
