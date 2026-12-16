/** Serializable execution facts from the shared inference service; absent counts remain unknown. */
export interface BoundedInferenceReceipt {
  readonly run_ref: { readonly kind: "run"; readonly id: string; readonly revision: number };
  readonly state: "completed" | "failed" | "cancelled" | "tripped";
  readonly configuredModel: string;
  readonly reportedModels: readonly string[];
  /** Every send in order. The outer reference identifies the final Run. A context retry starts a new Run. */
  readonly attempts?: readonly (Readonly<{
    run_ref: BoundedInferenceReceipt["run_ref"];
    callId: string;
    /** Dispatch role only, without the address or the connection. */
    target: "primary" | "fallback" | "indeterminate";
    /** The original sequence within the logical model call. */
    sequence: number;
    kind: "first" | "retry" | "fallback";
    protocol: string;
    model: string;
    reportedModel?: string;
    usage: BoundedInferenceReceipt["usage"][number];
  }> & (
    | { readonly outcome: "completed" | "cancelled" }
    | { readonly outcome: "failed"; readonly failure: Readonly<{
      code: string; status?: number; retryable: boolean; dispatched: boolean; unanswered: boolean;
    }> }
  ))[];
  readonly usage: readonly {
    readonly promptIncludesCache?: boolean;
    readonly input: InferenceTokenCount; readonly output: InferenceTokenCount;
    readonly cacheRead: InferenceTokenCount; readonly cacheWrite: InferenceTokenCount;
    readonly cost: { readonly source: InferenceUsageSource; readonly amount?: number; readonly currency?: string };
  }[];
}

export type InferenceUsageSource = "reported" | "estimated" | "unknown";

export interface InferenceTokenCount { readonly source: InferenceUsageSource; readonly tokens?: number }
