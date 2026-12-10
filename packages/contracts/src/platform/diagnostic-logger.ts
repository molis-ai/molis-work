/**
 * The optional diagnostic port of platform packages (BL-812, decision 86 W0-A). A package under `horizontal/`, `modules/` or `packages/`
 * cannot import the host's logger; it takes this port instead. An event carries a stable code, the module that saw it and redacted
 * structured facts (counts, ids, states) — never the person's words, file contents, paths on this machine or secrets. The host injects its
 * redacting logger; a package given none records nothing.
 */
export type DiagnosticValue = string | number | boolean | null;
export interface DiagnosticEvent {
  /** Stable machine code, such as `sync.replica_apply_failed`. */
  readonly code: string;
  /** The package or module that saw it, such as `modules/sync-replication`. */
  readonly module: string;
  readonly meta?: Readonly<Record<string, DiagnosticValue>>;
}
export interface DiagnosticLogger {
  error(event: DiagnosticEvent): void;
  warn(event: DiagnosticEvent): void;
}
export const NOOP_DIAGNOSTIC_LOGGER: DiagnosticLogger = Object.freeze({ error() {}, warn() {} });
