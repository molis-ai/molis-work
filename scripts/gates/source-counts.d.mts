// The source counts (source-counts.mjs), typed for the tests that import them.
type Snapshot = { readonly files: readonly string[]; read(file: string): string | null };
type FileCounts = { emptyCatchesInScripts: number; oldNames: number; scriptConstants: number; directEllipsisCuts: number; curveLiterals: number };

export declare function countPackedStatements(file: string, text: string): number;
export declare function oldNamesWantsText(file: string): boolean;
export declare function countNonTsOldNames(file: string, text: string | null): number;
export declare function findStringAssertMatchers(file: string, text: string | null): string[];
export declare function testAssertMatcherProblems(snapshot: Snapshot): string[];
export declare function countFile(file: string, text: string, options?: { inSource?: boolean }): FileCounts;
export declare function pluginIdsOf(files: readonly string[], read?: (file: string) => string | null): { plugins: string[]; integrations: string[]; uuids: string[] };
export declare function countPlatformPluginNames(file: string, text: string | null, ids: { plugins: readonly string[]; integrations: readonly string[]; uuids?: readonly string[] }): number;
export declare function countPartitionPathScans(file: string, text: string | null): number;
export declare function countPartitionProjectIdSql(file: string, text: string | null): number;
export declare const SOURCE_COUNT_RULES: ReadonlyArray<{
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly what: string;
  readonly hint: string;
  measure(snapshot: Snapshot, scope: { isSource(file: string): boolean }): Record<string, number> | undefined;
  absolute?(counts: Readonly<Record<string, number>> | undefined): string[];
}>;
