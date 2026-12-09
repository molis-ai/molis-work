/** Serializable execution facts from the shared inference service; absent counts remain unknown. */
export interface BoundedInferenceReceipt {
  readonly actorUserId?: string;
  readonly label?: string;
  readonly run_ref: { readonly kind: "run"; readonly id: string; readonly revision: number };
  readonly state: "completed" | "failed" | "cancelled" | "tripped";
  readonly configuredModel: string;
  readonly reportedModels: readonly string[];
  readonly usage: readonly {
    readonly input: InferenceTokenCount; readonly output: InferenceTokenCount;
    readonly cacheRead: InferenceTokenCount; readonly cacheWrite: InferenceTokenCount;
    readonly cost: { readonly source: InferenceUsageSource; readonly amount?: number; readonly currency?: string };
  }[];
}

export type InferenceUsageSource = "reported" | "estimated" | "unknown";

export interface InferenceTokenCount { readonly source: InferenceUsageSource; readonly tokens?: number }
