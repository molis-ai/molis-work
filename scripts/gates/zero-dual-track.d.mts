// The G2 zero dual-track counts (zero-dual-track.mjs), typed for the tests that import them.
export declare const ZERO_DUAL_TRACK_RETIRED: readonly string[];
export declare const ZERO_DUAL_TRACK_PENDING: readonly string[];
export declare function countZeroDualTrack(file: string, text: string | null, which: "retired" | "pending"): number;
export declare function measureZeroDualTrack(snapshot: { readonly files: readonly string[]; read(file: string): string | null },
  isSource: (file: string) => boolean, which: "retired" | "pending"): Record<string, number>;
export declare function zeroDualTrackRetiredProblems(counts: Readonly<Record<string, number>> | null | undefined): string[];
