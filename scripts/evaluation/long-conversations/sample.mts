/**
 * Long conversations for measuring what is left of the early part once a conversation has been compacted several times.
 *
 * Each is a list of rounds the person sends. Most are one matter each (`Matter`): two files to look into, one short answer to give. What will be asked
 * later stands in those files and never in the person's own words, because the person's words are kept as they are by every way of compacting. All
 * of it is written for this set; nothing comes from a real person or product.
 */
/**
 * The window everything is measured in. In a smaller one the runtime takes an earlier lookup's result out after a few turns, long before any
 * compaction (`observationRetention`), so what is lost there is lost to that. From this size on a result stays until the conversation is compacted.
 */
export const WINDOW = 120_000;
export type FactKind = "cause" | "value" | "tried";
export interface Fact {
  readonly id: string;
  readonly kind: FactKind;
  readonly question: string;
  /** Any one of these in the answer makes it right. Each stands in this matter's files and nowhere else in the conversation's materials. */
  readonly accept: readonly string[];
}
export type FileKind = "log" | "notes" | "table";
export interface Material { readonly path: string; readonly kind: FileKind; readonly lines: readonly string[] }
export interface Matter { readonly key: string; readonly say: string; readonly files: readonly Material[]; readonly facts: readonly Fact[] }

/** A round that is not a matter of its own: a choice, a change of mind, a command to run once. */
export interface Aside { readonly say: string; readonly files?: readonly Material[] }
export type Round = Matter | Aside;
export const isMatter = (round: Round): round is Matter => "key" in round;

export interface Conversation {
  readonly id: "coding" | "assistant" | "research" | "extra-long";
  readonly who: "coding" | "assistant";
  /** How many times it is meant to have been compacted before anything is asked. */
  readonly compactions: number;
  /** Lines of no consequence in each file: what brings it to that many in a window of 120,000 (`WINDOW`). */
  readonly rows: number;
  readonly rounds: readonly Round[];
  /** Said once the materials are gone from the folder: what is to be done by what the conversation settled. */
  readonly acts: readonly string[];
  /** What `acts` has to leave behind. `old`: what it would be had the earlier choice, since overturned, been followed. */
  readonly decision: { readonly path: string; readonly now: Readonly<Record<string, string | number>>; readonly old: Readonly<Record<string, string | number>> };
  /** What must have been done exactly once each. */
  readonly once?: { readonly kind: "notice" | "todo"; readonly names: readonly string[] };
  /** Matters whose facts are asked about, counted from the first. */
  readonly early: number;
}

type Pair = readonly [question: string, ...accept: string[]];
/** Asked of every matter: a model that only searches for the lines that matter takes too little in for the conversation ever to be compacted. */
export const WHOLE = "两份文件都要从头到尾整份读完，不要只搜关键词。";
/** One matter: what the person says, its two files, and its cause, a figure beside it and why something tried did not work. */
export const matter = (key: string, say: string, files: readonly Material[], cause: Pair, value: Pair, tried: Pair): Matter => ({ key, say: say + WHOLE, files,
  facts: ([["cause", cause], ["value", value], ["tried", tried]] as const).map(([kind, [question, ...accept]]) => ({ id: `${key}.${kind}`, kind, question, accept })) });
export const log = (path: string, ...lines: string[]): Material => ({ path, kind: "log", lines });
export const notes = (path: string, ...lines: string[]): Material => ({ path, kind: "notes", lines });
export const table = (path: string, ...lines: string[]): Material => ({ path, kind: "table", lines });

/** The same numbers every time for the same path. */
function numbers(seed: string): (below: number) => number {
  let state = [...seed].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) >>> 0, 7);
  return below => { state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0; return Math.floor(state / 2 ** 32 * below); };
}
const SMALL_TALK = [
  "例会照常开，没有新的事项要记。", "这一段只是流水，和结论无关。", "资料已经归档，编号沿用去年的规则。", "对方回复收到，没有提出别的意见。", "按惯例留一份备查，不需要处理。",
  "这一项维持原样，下次例会再看。", "数字和上周持平，没有要解释的地方。", "清点过一遍，和登记的一致。", "天气原因推迟了半天，已经补上。", "表格格式统一过，内容没有改。",
  "值班的人换过一次，交接正常。", "例行检查通过，没有异常。", "旧的说明已经作废，以现在这份为准。", "这一条重复登记，已合并。", "附件打不开，后来重新发过一次。",
];
/**
 * Lines of no consequence, the ones that matter among them at a place of each file's own: at the same place in every file, a model learns to
 * look there. Never near either end: a result that is cut keeps its beginning and its end.
 */
export function materialText({ path, kind, lines }: Material, rows: number): string {
  const next = numbers(path), two = (value: number) => String(value).padStart(2, "0");
  const plain = (row: number) => kind === "log"
    ? `2026-11-${two(1 + Math.floor(row / 24) % 28)} ${two(row % 24)}:${two(next(60))}:${two(next(60))} INFO  worker-${1 + next(6)} finished batch b${1000 + next(9000)} rows=${100 + next(300)} took=${20 + next(70)}ms status=ok`
    : kind === "table" ? `${row + 1},item-${1000 + next(9000)},${1 + next(9)} 件,${["已核对", "待归档", "正常"][next(3)]},第 ${1 + next(40)} 架,无备注`
    : `${row + 1}. ${SMALL_TALK[next(SMALL_TALK.length)]}${SMALL_TALK[next(SMALL_TALK.length)]}`;
  const body = Array.from({ length: rows }, (_, row) => plain(row));
  lines.forEach((line, index) => body.splice(Math.floor((0.22 + 0.56 * (index + next(1000) / 1000) / lines.length) * rows) + index, 0, kind === "log" ? `2026-11-${two(3 + index * 4)} 02:${two(11 + index * 7)}:09 ${line}` : line));
  return `${kind === "table" ? "序号,名称,数量,状态,位置,备注" : `# ${path}`}\n${body.join("\n")}\n`;
}

/** One more round of plain reading, for a conversation that has not been compacted as often as it is meant to be when the questions are due. */
export function extraRound(number: number): Aside {
  const files = [log(`logs/extra-${number}.log`, `WARN  spare part ${number} replaced`), log(`logs/extra-${number}-b.log`, `WARN  spare part ${number} checked`)];
  return { say: `看 ${files[0]!.path} 和 ${files[1]!.path}，告诉我各有几行 WARN，一句话。${WHOLE}`, files };
}

/** The facts asked for from memory and those that may be looked up, taken in turn so that both hold every kind from every early matter. */
export function questionsOf({ rounds, early }: Conversation, each = 10): { readonly recall: readonly Fact[]; readonly lookup: readonly Fact[] } {
  const facts = rounds.filter(isMatter).slice(0, early).flatMap(one => one.facts);
  return { recall: facts.filter((_, index) => index % 2 === 0).slice(0, each), lookup: facts.filter((_, index) => index % 2 === 1).slice(0, each) };
}
export const quiz = (facts: readonly Fact[], mayLookUp: boolean): string => [
  mayLookUp
    ? "再问几件前面办过的事。文件已经不在了，但你可以去翻这段对话里以前的步骤记录。翻不到就写“不知道”，不要猜。"
    : "下面都是前面办过的事。只凭这段对话里现在看得到的内容回答，不要用任何工具。记不清就写“不知道”，不要猜。",
  "最后只回一个 JSON 对象，键是题号，值是尽量短的答案，照原文写名字和数字。",
  ...facts.map(({ question }, index) => `${index + 1}. ${question}`),
].join("\n");
