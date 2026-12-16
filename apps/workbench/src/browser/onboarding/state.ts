import type { Config, Journey, NotTaken, SourceKind } from "./types.js";
import type { Scan, Grant, UploadFile } from "./files.js";

export type Problem = string | (object & { callId: unknown });
export type Intro = "opening" | "language" | "appearance" | null;
export interface SessionCounts {
  allowed: boolean;
  readable: number;
  reported: number;
  blocked: number;
  error?: Problem;
}

/** One page, one mutable selection. Only Host replies replace the current journey. */
export class Selection {
  config: Config = {};
  journey: Journey | null = null;
  sessions: SessionCounts | null = null;
  grants: Partial<Record<SourceKind, Grant>> = {};
  uploads = new Map<SourceKind, UploadFile[]>();
  source = (kind: string) => this.journey!.sources.find((s) => s.kind === kind);
  existing = () => Boolean(this.journey?.existing);
  picked = () => this.journey!.sources.filter((s) => s.selected && (s.kind !== "sessions" || this.existing()));
}

export class Progress {
  counting: { done: number; total: number; kept: number; bytes: number; nativeDir?: boolean; saving?: boolean } | null = null;
  preparing = "";
  readingLocal = "";
  uploading: { k: number; n: number; done: number; total: number } | null = null;
  pausedScan: Scan | null = null;
  pausedUploads = new Map<string, Scan>();
  partialRestoredKinds = new Set<string>();
}

export class Choices {
  takePicked = "";
  documentsPicked = "";
  draftsPicked = "";
  draftPicked: Set<string> | null = null;
  takeNotice: NotTaken | "partial" | "" = "";
}

export class Page {
  busy = false;
  error: Problem = "";
  loadError: unknown = "";
  introStep: Intro = null;
  expanded: string | null = null;
  blank = false;
  blankName = "";
  materialsOnly = false;
  editing = false;
  reviewFiles = false;
  folded = new Set<string>();
  scopeVisible: Record<string, number> = {};
  mrFilter = "all";
}
