/** Made-up words for a scale Home. The same seed gives the same text on every machine; nothing comes from a real person or product. */

/** A small repeatable generator (mulberry32) seeded by a name, so one space's content does not depend on how much another one got. */
export function seeded(name: string) {
  let state = 2_166_136_261;
  for (const unit of Buffer.from(name)) state = Math.imul(state ^ unit, 16_777_619) >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, 1 | state);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) / 4_294_967_296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return { below, one: <T,>(from: readonly T[]): T => from[below(from.length)]!, chance: (share: number) => next() < share };
}
export type Seeded = ReturnType<typeof seeded>;

const WHO = ["林溪", "周岚", "陈默", "许知远", "何苗", "Dana", "Marco", "佐藤", "仓库组", "财务组", "客服组"] as const;
const THING = ["报价单", "季度计划", "合同附件", "样品照片", "盘点表", "发布说明", "培训材料", "搬迁清单", "访谈记录", "预算表", "接口文档", "退货流程"] as const;
const VERB = ["核对", "整理", "寄出", "更新", "确认", "归档", "翻译", "复查", "补齐", "准备"] as const;
const PLACE = ["二楼会议室", "老仓库", "线上", "客户现场", "图书馆", "南门咖啡店"] as const;
const SENTENCE = [
  "上次说好的时间改到了周四下午，地点不变。", "先把能确定的部分写下来，剩下的等对方回信。", "数字和上个月对过，差额来自两笔退款。",
  "这一版只改了顺序，没有删内容。", "需要两个人都看过才算定稿。", "照片已经放进共享文件夹，文件名带日期。", "如果周五前没有回音，就按第二个方案走。",
  "The supplier confirmed the new address but not the delivery window.", "Keep the old form until every branch has switched.",
  "次回までに見積もりの前提を確認しておく。", "写真は差し替え済み、本文はそのままで問題ない。",
] as const;

const WRITE_EN = ["Send the revised quote to Marco", "Book the meeting room for the review", "Renew the domain before it lapses", "Check the translated labels"] as const;
const WRITE_JA = ["見積書を佐藤さんに送る", "会議室を予約する", "翻訳したラベルを確認する"] as const;

/** A short title: mostly Chinese, one in ten English and one in twenty Japanese, each with its number so that rows can be told apart. */
export function title(random: Seeded, index: number): string {
  const kind = random.below(20), number = `#${index + 1}`;
  return kind < 2 ? `${random.one(WRITE_EN)} ${number}` : kind === 2 ? `${random.one(WRITE_JA)} ${number}` : `${random.one(VERB)}${random.one(WHO)}的${random.one(THING)} ${number}`;
}

export const place = (random: Seeded) => random.one(PLACE);
export const person = (random: Seeded) => random.one(WHO);

export function paragraph(random: Seeded, sentences: number): string {
  return Array.from({ length: sentences }, () => random.one(SENTENCE)).join("");
}

/** A document with headings, lists, a table and code: what the reading and editing surfaces have to lay out. */
export function markdown(random: Seeded, sections: number): string {
  return Array.from({ length: sections }, (_, index) => [
    `## ${index + 1}. ${random.one(VERB)}${random.one(THING)}`, "", paragraph(random, 3 + random.below(4)), "",
    ...Array.from({ length: 3 }, () => `- ${random.one(WHO)}：${random.one(SENTENCE)}`), "",
    ...(index % 4 === 1 ? ["| 项目 | 负责人 | 数量 |", "| --- | --- | --- |", ...Array.from({ length: 4 }, () => `| ${random.one(THING)} | ${random.one(WHO)} | ${random.below(900) + 10} |`), ""] : []),
    ...(index % 5 === 2 ? ["```ts", ...code(random, 12), "```", ""] : []),
  ].join("\n")).join("\n");
}

/** Lines of TypeScript that parse and highlight; no two blocks are the same. */
export function code(random: Seeded, lines: number): string[] {
  const made: string[] = [];
  while (made.length < lines) {
    const name = `${random.one(["count", "merge", "collect", "label", "route"])}${random.one(["Order", "Stock", "Batch", "Ticket", "Shelf"])}${random.below(10_000)}`;
    made.push(`export function ${name}(rows: readonly number[], limit = ${random.below(500) + 1}): number {`,
      `  // ${random.one(SENTENCE)}`, `  const kept = rows.filter(row => row > ${random.below(90)} && row < limit * ${random.below(9) + 2});`,
      `  return kept.reduce((sum, row) => sum + row, ${random.below(20)});`, "}", "");
  }
  return made.slice(0, lines);
}

const DAY = 86_400_000;
/** The civil day `offset` days from `anchor` (YYYY-MM-DD). */
export const dayFrom = (anchor: string, offset: number): string => new Date(Date.parse(`${anchor}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10);
