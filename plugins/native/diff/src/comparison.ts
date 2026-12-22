import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { ownedTextRef, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  parseChangeSet,
  parseFileSnapshot,
  pathLabel,
  type ChangeSet,
  type CodingChangeSet,
  type FileSnapshot,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import {
  compareChange,
  compareCodingChangeSet,
  emptyDiffView,
  type DiffPhase,
  type DiffSide,
  type DiffView as DiffViewOf,
} from "@molis-ai/molis-work-plugin-sdk/diff-view";

export type { DiffFileEntry, DiffMode, DiffPhase, DiffSide } from "@molis-ai/molis-work-plugin-sdk/diff-view";

export const DIFF_PLUGIN_ID = "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb";
export const DIFF_TEXT_PREFIX = "diff";

/** Diff's own translation keys for the SDK's comparison labels. */
export const DIFF_LABELS: DiffViewLabels = {
  before: "diff.sides.before",
  after: "diff.sides.after",
  pinned: "diff.sides.held-snapshots",
  mismatch: "diff.notice.mismatch",
  partial: "diff.notice.partial",
  coarse: "diff.notice.coarse",
  created: "diff.notice.created",
  removed: "diff.notice.removed",
  identical: "diff.notice.identical",
  comment_before: "diff.line.comment-before",
  comment_after: "diff.line.comment-after",
  insert: "diff.sign.insert",
  delete: "diff.sign.delete",
  same: "diff.sign.same",
  reveal: "diff.fold.reveal",
};

/**
 * One bounded projection behind every comparison surface.
 *
 * The dynamic view and each fixed, opened comparison go through this same
 * function, so a comparison cannot look different depending on how it was
 * reached. The view, the comparison and its drawing are the SDK's
 * (`/diff-view`); what each input group means is Diff's.
 */

/** Which interchangeable set of inputs is selected. */
export type DiffInputGroup = "snapshots" | "change-set" | "git-change-set";

/** One of the three kinds of input and whether there is something in it to compare: which of its ports hold a fixed version, and since when. */
export interface DiffSource {
  readonly group: DiffInputGroup;
  readonly ready: boolean;
  readonly pinned: readonly string[];
  readonly pinned_at?: string;
}

/**
 * Null `group` when the user has not chosen a group yet.
 *
 * A real state, not a placeholder: the Host deliberately never picks the
 * first group on somebody's behalf, so "nothing selected" has to be
 * something this view can say.
 */
export type DiffView = DiffViewOf<DiffInputGroup> & {
  readonly display?: { message?: OwnedTextRef; recovery?: OwnedTextRef; metadata?: readonly OwnedTextRef[] };
};

/** An input as the Host delivered it: the content plus where it came from. */
export interface DiffInputSnapshot {
  content: unknown;
  source_plugin_id: string;
  content_version: number;
}

type DiffWord = readonly [original: string, key: string, args?: Record<string, string>];
interface DiffWords { message?: DiffWord; recovery?: DiffWord; metadata?: readonly DiffWord[] }
// Lazily initialized so browser bundles importing DIFF_LABELS tree-shake server-only helpers cleanly.
let cachedOwner: ReturnType<typeof pluginTextOwner> | undefined;
const textOwner = () => (cachedOwner ??= pluginTextOwner({ plugin_uuid: DIFF_PLUGIN_ID, ui: { locales: { text_prefix: DIFF_TEXT_PREFIX } } }));

const waiting = {
  none: ["先选一组对比内容：两个已固定的文件版本、Coding 准备的改动，或 Git 未提交改动", "diff.waiting.choose-input"],
  "git-change-set": ["在 Git 里选一处改动，这里就会显示", "diff.waiting.git-change-set"],
  "change-set": ["Coding 准备好一轮变更后，这里会显示", "diff.waiting.change-set"],
  snapshots: ["先在侧栏「资料」阅读器里分别固定「对比前」和「对比后」，这里就会显示两者的差异", "diff.waiting.snapshots"],
} satisfies Record<DiffInputGroup | "none", DiffWord>;
const recovery = {
  none: ["在 Sources 里选一组输入", "diff.recovery.choose-input"],
  "git-change-set": ["回到 Git 重新选一处改动", "diff.recovery.git-change-set"],
  "change-set": ["让 Coding 再跑一轮", "diff.recovery.change-set"],
  snapshots: ["回到文件阅读区，重新固定对比前和对比后", "diff.recovery.snapshots"],
} satisfies Record<DiffInputGroup | "none", DiffWord>;

/** The view keeps its original facts. The page can translate these references after a round trip through JSON. */
function withDisplay(view: DiffView, words: DiffWords): DiffView {
  const owner = textOwner();
  const ref = ([, key, values]: DiffWord) => ownedTextRef({ key, ...(values ? {
    args: Object.entries(values).map(([name, text]) => ({ name, kind: "text" as const, text })),
  } : {}) }, owner);
  return { ...view, display: {
    ...(words.message ? { message: ref(words.message) } : {}),
    ...(words.recovery ? { recovery: ref(words.recovery) } : {}),
    ...(words.metadata ? { metadata: words.metadata.map(ref) } : {}),
  } };
}

export function waitingMessage(group: DiffInputGroup | null): string {
  return waiting[group ?? "none"][0];
}

export function recoveryMessage(group: DiffInputGroup | null): string {
  return recovery[group ?? "none"][0];
}

export function emptyDiff(
  group: DiffInputGroup | null,
  message?: string,
  phase: DiffPhase = "waiting",
  hint?: string,
): DiffView {
  if (message !== undefined) return emptyDiffView(group, message, phase, hint);
  const word = waiting[group ?? "none"];
  return withDisplay(emptyDiffView(group, word[0], phase, hint), { message: word });
}

export function chooseSnapshots(): DiffView {
  const message: DiffWord = ["请先选择两个已固定的文件版本进行对比", "diff.waiting.choose-snapshots"];
  return withDisplay(emptyDiffView<DiffInputGroup>(null, message[0]), { message });
}

function diffWithoutRows(group: DiffInputGroup, message: DiffWord, phase: DiffPhase): DiffView {
  const hint = recovery[group];
  return withDisplay(emptyDiffView(group, message[0], phase, hint[0]), { message, recovery: hint });
}

function sideOf(data: { workspace: { workspace_id: string; name: string }; path: readonly string[] }, input: DiffInputSnapshot): DiffSide {
  return {
    workspace_id: data.workspace.workspace_id,
    workspace_name: data.workspace.name,
    path: pathLabel(data.path),
    source_plugin_id: input.source_plugin_id,
    content_version: input.content_version,
  };
}

/** Two captured snapshots, compared line by line. */
export function compareSnapshots(inputs: readonly DiffInputSnapshot[]): DiffView {
  const group: DiffInputGroup = "snapshots";
  if (inputs.length !== 2) return emptyDiff(group);
  let first: FileSnapshot;
  let second: FileSnapshot;
  try {
    first = parseFileSnapshot(inputs[0]!.content);
    second = parseFileSnapshot(inputs[1]!.content);
  } catch {
    return diffWithoutRows(group, ["无法读取这两个已保存的文件版本", "diff.msg.snapshots-unreadable"], "unavailable");
  }
  const before = sideOf(first, inputs[0]!);
  const after = sideOf(second, inputs[1]!);
  if (before.workspace_id !== after.workspace_id) {
    // Refused rather than rendered: a line-by-line comparison across two
    // workspaces looks like a change somebody made, and nobody made it.
    const message: DiffWord = ["这两个文件版本来自不同的项目文件夹，无法直接对比", "diff.msg.snapshots-different-workspaces"], hint = recovery[group];
    return withDisplay({ ...emptyDiffView(group, message[0], "ready", hint[0]), mismatch: true, before, after }, { message, recovery: hint });
  }
  return compareChange(group, { before, after }, { before: first.text, after: second.text });
}

/** A single-file prepared change, from Git or any producer of this type. */
export function compareChangeSet(input: DiffInputSnapshot, group: DiffInputGroup = "git-change-set"): DiffView {
  let change: ChangeSet;
  try {
    change = parseChangeSet(input.content);
  } catch {
    return diffWithoutRows(group, ["读不了这次变更", "diff.msg.change-unreadable"], "unavailable");
  }
  const side = sideOf(change, input);
  const view = compareChange(group, {
    before: change.file_meta?.previous_path ? { ...side, path: pathLabel(change.file_meta.previous_path) } : side,
    after: { ...side },
  }, { before: change.before, after: change.after, created: !change.before_exists, removed: !change.after_exists });
  const metadata: DiffWord[] = [];
  if (view.before && view.after && view.before.path !== view.after.path) {
    const from = view.before.path, to = view.after.path;
    metadata.push([`重命名：${from} → ${to}`, "diff.msg.renamed", { from, to }]);
  }
  if (change.file_meta?.before_mode && change.file_meta.after_mode && change.file_meta.before_mode !== change.file_meta.after_mode) {
    metadata.push(change.file_meta.after_mode === "100755" ? ["文件权限：新增执行权限（100644 → 100755）", "diff.msg.mode-executable"]
      : ["文件权限：移除执行权限（100755 → 100644）", "diff.msg.mode-not-executable"]);
  }
  if (metadata.length) {
    if (view.identical) metadata.push(["正文未改变", "diff.msg.text-unchanged"]);
    return withDisplay({ ...view, identical: false, metadata_changes: metadata.map(([message]) => message) }, { metadata });
  }
  return view;
}

/**
 * A Run's change set: each write's original review, both ends of the file.
 *
 * `path` picks which file to show. Left out, the first file is shown — never a
 * merged view across files, which would put line numbers from different files
 * in one column.
 */
export function compareRunChangeSet(
  input: DiffInputSnapshot & { content: CodingChangeSet },
  path?: string,
  changeIndex?: number,
): DiffView {
  const empty: DiffWord = ["这一轮没有可读取的文本改动审查；命令及外部操作请查看执行记录", "diff.msg.no-readable-review"];
  const indexLabel = String(Number(changeIndex ?? 0) + 1);
  const missing: DiffWord = changeIndex !== undefined || path === undefined
    ? [`这一轮没有第 ${indexLabel} 个改动文件`, "diff.msg.no-change-at", { index: indexLabel }]
    : [`这一轮没有改动 ${path}`, "diff.msg.no-change-in", { path }];
  const hint = recovery["change-set"];
  const view = compareCodingChangeSet(input.content, input, changeIndex ?? path ?? 0, {
    empty: empty[0], missing: missing[0], recovery: hint[0],
  });
  return view.before ? view : withDisplay(view, { message: view.phase === "unavailable" ? missing : empty, recovery: hint });
}
