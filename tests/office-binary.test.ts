import assert from "node:assert/strict";
import test from "node:test";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { createMaterialExtractor, extractBinaryOffice } from "@molis-ai/molis-work-service-materials/testing";
import { biff, biffText, bytesOf, compoundFile, deck, office97, pptAtom, pptContainer, sprm, wordPieces, workbook, type Office97Sample } from "./fixtures/office-97.js";
import { odt, pptx, rtf, wordDocument, xlsx } from "./fixtures/office-files.js";

const { u16, u32 } = bytesOf;
const BAD = "workbench.material.error.bad-document", LOCKED = "workbench.material.error.office-locked";
const TOO_OLD = "workbench.material.error.office-too-old", TOO_LARGE = "workbench.material.error.split";
const CODES: Record<string, string> = { [BAD]: "material.invalid_document", [LOCKED]: "material.locked_office", [TOO_OLD]: "material.office_too_old", [TOO_LARGE]: "material.too_large" };
const refuses = (bytes: Buffer, text_key: string, limit?: number) => assert.throws(() => extractBinaryOffice(bytes, limit), { code: CODES[text_key], text_key });

test("a Word 97 document gives its headings, table, links' words and footnote, without what tracked changes deleted", () => {
  assert.equal(extractBinaryOffice(office97("report.doc")), [
    "# 第三季度复盘 Résumé",
    "收入比上季度多 12% — “引号”与 naïve café 😀。",
    // The file still holds the struck-out 已经删掉的旧报价, and the link's address in its field code.
    "报价改为一万二元。",
    "## 安排",
    "| 事项 | 负责人 |\n| --- | --- |\n| 发版 | 小林 |\n|  | 左边是空格 |",
    "表格之后，见链接文字结束。",
    "第一行\n第二行\t制表后",
    "脚注正文",
  ].join("\n\n"));
  assert.ok(office97("report.doc").includes(Buffer.from("旧报价", "utf16le")), "the deleted words are in the file");
  assert.match(extractBinaryOffice(office97("textutil.doc")), /^第三季度复盘 Résumé\n\n收入比上季度多 12% — “引号”与 naïve café。\n\n安排\n\n\| 事项 \| 负责人 \|\n\| --- \| --- \|\n\| 发版 \| 小林 😀 \|/u);
});

test("a long Word document keeps every paragraph in order", () => {
  assert.deepEqual(extractBinaryOffice(office97("long.doc")).split("\n\n"),
    Array.from({ length: 400 }, (_, index) => `第${index + 1}段：这是一份足够长的中文正文，用来跨越多个扇区与格式页。paragraph ${index + 1} café`));
});

test("a file too large for the header's own sector list is read to its end", () => {
  const line = "一份很大的文件，正文要跨过文件头列得下的扇区。\r", count = 200_000;
  const text = extractBinaryOffice(wordPieces([{ text: line.repeat(count), wide: true }, { text: "最后一行\r", wide: true }]));
  assert.equal(text.length, count * (line.length + 1) + 4);
  assert.ok(text.endsWith("扇区。\n\n最后一行"));
});

test("Word text in narrow and wide pieces reads as one text", () => {
  assert.equal(extractBinaryOffice(wordPieces([{ text: "It’s €5 caf\u00e9 ", wide: false }, { text: "，合计五元\r", wide: true }, { text: "Second\r", wide: false }])),
    "It’s €5 café ，合计五元\n\nSecond");
  // A field inside another field's code is code too; an unfinished one does not swallow the notes after the body.
  assert.equal(extractBinaryOffice(wordPieces([{ text: "a\u0013IF \u0013PAGE\u00141\u0015 x\u0014shown\u0015b\r", wide: false }])), "ashownb");
});

test("text a fast save or a style marks as deleted is told from text that only follows its style", () => {
  // Beside a piece: property 0x41 with its value, or an odd number for a list kept before the pieces.
  const short = (value: number) => 0x41 << 1 | value << 8;
  assert.equal(extractBinaryOffice(wordPieces([{ text: "kept ", wide: false }, { text: "struck ", wide: false, change: short(1) }, { text: "也删了", wide: true, change: 1 },
    { text: "as styled ", wide: false, change: short(0x80) }, { text: "bold ", wide: false, change: 3 }, { text: "end\r", wide: false }],
  { lists: [sprm(0x0800, 1), sprm(0x0835, 1)] })), "kept as styled bold end");
  assert.equal(extractBinaryOffice(wordPieces([{ text: "one two three four\r", wide: false }], { characters: [{ length: 4 }, { length: 4, list: sprm(0x0800, 0x81) },
    { length: 6, list: sprm(0x0800, 0x80) }, { length: 5, list: sprm(0x0800, 0) }] })), "one three four");
  // Rejecting a change and saving fast says "not deleted" beside the piece, over the mark its text still carries.
  const struck = { characters: [{ length: 5 }, { length: 9, list: sprm(0x0800, 1) }, { length: 4 }] };
  const restored = (change: number) => extractBinaryOffice(wordPieces([{ text: "keep ", wide: false }, { text: "restored ", wide: false, change }, { text: "end\r", wide: false }], { ...struck, lists: [sprm(0x0800, 0)] }));
  assert.equal(restored(0), "keep end");
  assert.equal(restored(short(0)), "keep restored end");
  assert.equal(restored(1), "keep restored end");
});

test("characters that only stand for a symbol or bound a tag are not read as words; fields among them still are fields", () => {
  const special = sprm(0x0855, 1), symbol = Buffer.concat([special, sprm(0x6a09, 0, 0, 0xfe, 0xf0)]);
  assert.equal(extractBinaryOffice(wordPieces([{ text: "( agree <name> \u0013PAGE\u00147\u0015 f(x)\r", wide: false }], { characters: [{ length: 1, list: symbol }, { length: 7 },
    { length: 1, list: special }, { length: 4 }, { length: 1, list: special }, { length: 1 }, { length: 1, list: special }, { length: 4 }, { length: 1, list: special }, { length: 1 },
    { length: 1, list: special }, { length: 6 }] })), "agree name 7 f(x)");
  // The mark can land on ordinary words and spaces, which Word shows.
  assert.equal(extractBinaryOffice(wordPieces([{ text: "plain (spec) words\r", wide: false }], { characters: [{ length: 6 }, { length: 7, list: special }, { length: 6 }] })), "plain (spec) words");
});

test("a table keeps its place and rows when a wide row's properties are in the Data stream, or do not say the row ended", () => {
  const cell = sprm(0x2416, 1), text = "a\u0007b\u0007\u0007c\u0007d\u0007\u0007after\r", runs = (end: Buffer) => [{ length: 2, list: cell }, { length: 2, list: cell },
    { length: 1, list: end }, { length: 2, list: cell }, { length: 2, list: cell }, { length: 1, list: end }, { length: 6 }];
  const table = "| a | b |\n| --- | --- |\n| c | d |\n\nafter", read = (end: Buffer, data?: Buffer) => extractBinaryOffice(wordPieces([{ text, wide: false }], { paragraphs: runs(end), data }));
  const stored = (list: Buffer) => Buffer.concat([u16(list.length), list]), end = Buffer.concat([cell, sprm(0x2417, 1)]);
  assert.equal(read(end), table);
  assert.equal(read(sprm(0x6646, 0, 0, 0, 0), stored(end)), table);
  // One place may point on to another, and a place that points to itself ends there.
  const second = stored(sprm(0x646b, 8, 0, 0, 0));
  assert.equal(read(sprm(0x6646, 0, 0, 0, 0), Buffer.concat([second, stored(end)])), table);
  for (const lost of [read(sprm(0x6646, 0, 0, 0, 0), stored(sprm(0x646b, 0, 0, 0, 0))), read(sprm(0x646b, 0xff, 0xff, 0, 0), stored(end)), read(cell)]) {
    assert.match(lost, /^\| a \| b \|.*\| c \| d \|/u, "every cell is there");
    assert.ok(lost.endsWith("\n\nafter"), "the text after the table stays after it");
  }
});

test("an Excel 97 workbook gives each sheet's rows with dates, errors and formula results", () => {
  assert.equal(extractBinaryOffice(office97("ledger.xls")), [
    "# 三月 台账",
    "日期\t客户\t金额\t比例\t时间\t记录",
    "2024-03-15\t上海分公司\t1234.5\t0.15\t08:30\t2024-03-15 08:30",
    "\tCafé Łódź 😀\t0.1\t1",
    "合计\t\t1234.6\t\t#DIV/0!\t-3",
    "多行\t第一行\n第二行\t12345678901\t1e-7\t100",
    "",
    "# English",
    "Item\tQty",
    "Bolt\t7",
  ].join("\n"));
});

test("shared strings that run over record breaks stay whole", () => {
  const lines = extractBinaryOffice(office97("customers.xls")).split("\n");
  assert.equal(lines.shift(), "# 大表");
  assert.deepEqual(lines, Array.from({ length: 700 }, (_, index) => {
    const id = index + 1;
    return `客户编号${id}的名称比较长用来跨越记录边界${id % 3 ? "é" : "Ω漢"}\tplain ascii value ${id}\t${id * 1.25}`;
  }));
  // The rest of a string restates its width after a break: here it starts narrow and goes on wide.
  const split = workbook([biff(0x00fc, u32(1, 1), u16(4), Buffer.from([0]), Buffer.from("ab")), biff(0x003c, Buffer.from([1]), Buffer.from("漢字", "utf16le"))],
    [{ name: "S", cells: [biff(0x00fd, u16(0, 0, 0), u32(0))] }]);
  assert.equal(extractBinaryOffice(split), "# S\nab漢字");
});

test("every kind of Excel cell is read, and a number's format decides whether it is a date", () => {
  const double = (value: number) => { const out = Buffer.alloc(8); out.writeDoubleLE(value); return out; };
  const formats = [biff(0x041e, u16(164), biffText('yyyy"年"m"月"d"日"')), biff(0x041e, u16(165), biffText("[h]:mm")), biff(0x041e, u16(166), biffText('0.0"days"'))];
  const cellFormats = [0, 14, 164, 165, 166, 22].map(id => biff(0x00e0, u16(0, id), Buffer.alloc(16)));
  const at = (row: number, column: number, format = 0) => u16(row, column, format);
  const cells = [
    biff(0x0204, at(0, 0), biffText("旧标签")), biff(0x0205, at(0, 1), Buffer.from([1, 0])), biff(0x0205, at(0, 2), Buffer.from([0x2a, 1])),
    // A formula's text comes in the next record; its truth value and its error are in the formula itself.
    biff(0x0006, at(1, 0), Buffer.from([0, 0, 0, 0, 0, 0, 0xff, 0xff]), Buffer.alloc(6)), biff(0x0207, biffText("共两笔")),
    biff(0x0006, at(1, 1), Buffer.from([1, 0, 1, 0, 0, 0, 0xff, 0xff]), Buffer.alloc(6)), biff(0x0006, at(1, 2), Buffer.from([2, 0, 7, 0, 0, 0, 0xff, 0xff]), Buffer.alloc(6)),
    biff(0x00bd, u16(2, 0, 0), u32((7 << 2 | 2) >>> 0), u16(0), u32((-150 << 2 | 3) >>> 0), u16(1)),
    biff(0x0203, at(3, 0, 1), double(45366)), biff(0x0203, at(3, 1, 2), double(60)), biff(0x0203, at(3, 2, 3), double(1.5)), biff(0x0203, at(3, 3, 4), double(2.5)),
    biff(0x0203, at(3, 4, 5), double(45366.25)), biff(0x0203, at(3, 5), double(0.1 + 0.2)),
    // A chart on the sheet brings records of its own.
    biff(0x0809, u16(0x0600, 0x20, 0, 0), u32(0, 0)), biff(0x0203, at(9, 9), double(1)), biff(0x000a), biff(0x0203, at(4, 0), double(8)),
  ];
  const text = extractBinaryOffice(workbook([...formats, ...cellFormats], [{ name: "单元格", cells }]));
  assert.equal(text, "# 单元格\n旧标签\tTRUE\t#N/A\n共两笔\tTRUE\t#DIV/0!\n7\t-1.5\n2024-03-15\t1900-02-29\t36:00\t2.5\t2024-03-15 06:00\t0.3\n8");
  const macDates = workbook([biff(0x0022, u16(1)), biff(0x00e0, u16(0, 14), Buffer.alloc(16))], [{ name: "Mac", cells: [biff(0x0203, at(0, 0), double(43904))] }]);
  assert.equal(extractBinaryOffice(macDates), "# Mac\n2024-03-15");
});

test("a PowerPoint 97 deck gives each slide's text and its notes, under the slide's own number", () => {
  assert.equal(extractBinaryOffice(office97("deck.ppt")),
    "## Slide 1\n季度评审 Résumé\n第一点\n第二点 😀\n讲稿：先说结论\n\n## Slide 2\nPlain ASCII title\nLine one\nLine two");

  const wide = (text: string) => pptAtom(0x0fa0, Buffer.from(text, "utf16le")), header = pptAtom(0x0f9f, u32(0));
  const box = (...records: Buffer[]) => pptContainer(0x040c, [pptContainer(0xf00d, records)]);
  const slide = (...records: Buffer[]) => pptContainer(0x03ee, records);
  const listed = (persist: number, id: number) => pptAtom(0x03f3, u32(persist, 0, 0, id, 0));
  // PowerPoint keeps a placeholder's text in the slide list and only refers to it from the slide.
  const document = pptContainer(0x03e8, [
    pptContainer(0x0ff0, [listed(9, 900)], 1),
    pptContainer(0x0ff0, [listed(3, 257), header, wide("第二张先放"), listed(2, 256), header, header, pptAtom(0x0fa8, Buffer.from("Outline body"))], 0),
    pptContainer(0x0ff0, [listed(4, 0)], 2),
  ]);
  const first = { 1: document, 2: slide(box(pptAtom(0x0f9e, u32(1)))), 3: slide(box(header, wide("旧内容"))), 4: pptContainer(0x03f0, [pptAtom(0x03f1, u32(256, 0)), box(header, wide("第 * 页备注 *"), pptAtom(0x0fd8, u32(2)))]) };
  const second = { 3: slide(box(pptAtom(0x0f9e, u32(0)), header, wide("改过的\u000b两行"))) };
  assert.equal(extractBinaryOffice(deck([first, second])), "## Slide 1\n第二张先放\n改过的\n两行\n\n## Slide 2\nOutline body\n第  页备注 *",
    "the latest save counts; only the slide number's own mark is dropped");

  // A slide or a page of notes the file no longer holds does not cost the rest of the deck.
  const gaps = pptContainer(0x03e8, [pptContainer(0x0ff0, [listed(2, 256), header, wide("只剩大纲"), listed(3, 257)], 0), pptContainer(0x0ff0, [listed(8, 0)], 2)]);
  assert.equal(extractBinaryOffice(deck([{ 1: gaps, 3: slide(box(header, wide("还在"))) }])), "## Slide 1\n只剩大纲\n\n## Slide 2\n还在");
});

test("a locked or older file says so, and one that holds no document is refused", () => {
  refuses(wordPieces([{ text: "secret\r", wide: false }], { flags: 0x100 }), LOCKED);
  refuses(workbook([biff(0x002f, u16(1, 1, 1))], [{ name: "S", cells: [] }]), LOCKED);
  refuses(deck([{ 1: pptContainer(0x03e8, []) }], 0xf3d1c4df), LOCKED);
  refuses(compoundFile({ EncryptionInfo: Buffer.alloc(64), EncryptedPackage: Buffer.alloc(64) }), LOCKED);
  refuses(wordPieces([{ text: "1995\r", wide: false }], { ident: 0xa5dc, version: 0x68 }), TOO_OLD);
  refuses(compoundFile({ Book: Buffer.concat([biff(0x0809, u16(0x0500, 5, 0, 0)), biff(0x000a)]) }), TOO_OLD);
  refuses(compoundFile({ PP40: Buffer.alloc(64) }), TOO_OLD);
  refuses(compoundFile({ Unrelated: Buffer.from("not a document") }), BAD);
  refuses(compoundFile({}), BAD);
});

test("a stream is found whatever the case of its name", () => {
  const book = workbook([], [{ name: "S", cells: [biff(0x0204, u16(0, 0, 0), biffText("大小写"))] }]);
  const directory = 512 * (book.readUInt32LE(48) + 1);
  book.write("WORKBOOK", directory + 128, "utf16le");
  assert.equal(extractBinaryOffice(book), "# S\n大小写");
});

test("an embedded document is not taken for the file's own", () => {
  const bytes = compoundFile({ Unrelated: Buffer.from("x"), WordDocument: Buffer.alloc(64) });
  // Hang the second entry below the first, the way an embedded object keeps its streams, instead of beside it.
  const directory = 512 * (bytes.readUInt32LE(48) + 1);
  bytes[directory + 128 + 66] = 1;
  bytes.writeUInt32LE(0xffffffff, directory + 128 + 72);
  bytes.writeUInt32LE(2, directory + 128 + 76);
  refuses(bytes, BAD);
});

test("hostile files stop: chains that loop, parts that overlap and text that multiplies", () => {
  const looped = Buffer.from(office97("long.doc")), fat = 512 * (looped.readUInt32LE(76) + 1);
  for (let sector = 0; sector < 128; sector += 1) if (looped.readUInt32LE(fat + sector * 4) === sector + 1) looped.writeUInt32LE(sector, fat + sector * 4);
  refuses(looped, BAD);

  const cells = Array.from({ length: 200 }, (_, row) => biff(0x0204, u16(row, 0, 0), biffText("same rows")));
  refuses(workbook([], Array.from({ length: 50 }, (_, index) => ({ name: `S${index}`, cells: index ? [] : cells, at: 0 }))), BAD);

  const fanOut = workbook([biff(0x00fc, u32(1, 1), biffText("x".repeat(4000)))],
    [{ name: "S", cells: Array.from({ length: 500 }, (_, row) => biff(0x00fd, u16(row, 0, 0), u32(0))) }]);
  refuses(fanOut, TOO_LARGE, 1_000_000);
  assert.equal(extractBinaryOffice(fanOut).length, 500 * 4001 + 3, "within the limit the same file is read");

});

test("PowerPoint charges repeated speaker notes against the output limit", () => {
  // PowerPoint speaker notes reused across slides sharing one slideId still count against the output budget.
  const wide = (text: string) => pptAtom(0x0fa0, Buffer.from(text, "utf16le")), header = pptAtom(0x0f9f, u32(0));
  const box = (...records: Buffer[]) => pptContainer(0x040c, [pptContainer(0xf00d, records)]);
  const listed = (persist: number, id: number) => pptAtom(0x03f3, u32(persist, 0, 0, id, 0));
  const notesDeck = deck([{
    1: pptContainer(0x03e8, [
      pptContainer(0x0ff0, Array.from({ length: 8 }, (_, index) => listed(10 + index, 256)), 0),
      pptContainer(0x0ff0, [listed(3, 0)], 2),
    ]),
    3: pptContainer(0x03f0, [pptAtom(0x03f1, u32(256, 0)), box(header, wide("N".repeat(2_000)))]),
    ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [10 + index, pptContainer(0x03ee, [box(header, wide("s"))])])),
  }]);
  refuses(notesDeck, TOO_LARGE, 5_000);
  assert.equal(extractBinaryOffice(notesDeck, 30_000).split("N".repeat(2_000)).length - 1, 8);

});

test("Word counts empty table cells and Markdown separators", () => {
  // Word tables with dense empty cells charge Markdown framing against the output budget before expansion.
  const denseTable = wordPieces([{ text: "\u0007".repeat(400), wide: false }], {
    paragraphs: [{ length: 400, list: sprm(0x2416, 1) }],
  });
  refuses(denseTable, TOO_LARGE, 500);

});

test("Compound file readers respect mini streams and allocation bounds", () => {
  // CFB header/mini-stream structural bounds: invalid mini cutoff, looping DIFAT, looping miniFAT, and 0-length stream.
  const badMiniCutoff = Buffer.from(office97("report.doc"));
  badMiniCutoff.writeUInt32LE(8192, 56);
  refuses(badMiniCutoff, BAD);

  const loopedDifat = Buffer.from(compoundFile({ WordDocument: Buffer.alloc(64) }));
  loopedDifat.writeUInt32LE(0, 68);
  loopedDifat.writeUInt32LE(0, 512 + 508);
  refuses(loopedDifat, BAD);

  // Build a minimal CFB whose Root Entry hosts a mini-stream and whose miniFAT sector 0 loops to itself.
  const miniHost = Buffer.from(compoundFile({ MiniData: Buffer.alloc(128), MiniFat: u32(0, 0xfffffffe), WordDocument: Buffer.alloc(64) }));
  const miniDir = 512 * (miniHost.readUInt32LE(48) + 1);
  miniHost.writeUInt32LE(4096, 56); // miniLimit = 4096
  miniHost.writeUInt32LE(1, 60); // miniFat starts at sector 1 (MiniFat)
  miniHost.writeUInt32LE(0, miniDir + 116); // Root Entry mini-stream starts at sector 0 (MiniData)
  miniHost.writeUInt32LE(128, miniDir + 120); // Root Entry mini-stream length = 128
  miniHost.writeUInt32LE(0, miniDir + 3 * 128 + 116); // WordDocument starts at mini-sector 0
  refuses(miniHost, BAD);

  // A zero-length stream returns empty immediately without following its start sector.
  const zeroData = Buffer.from(wordPieces([{ text: "still readable\r", wide: false }], { data: Buffer.alloc(0) }));
  const zeroDir = 512 * (zeroData.readUInt32LE(48) + 1);
  for (let entry = 1; entry * 128 < 512; entry += 1) {
    const at = zeroDir + entry * 128;
    const len = zeroData.readUInt16LE(at + 64);
    if (len >= 2 && zeroData.toString("utf16le", at, at + len - 2).toUpperCase() === "DATA") {
      zeroData.writeUInt32LE(999_999, at + 116);
      zeroData.writeUInt32LE(0, at + 120);
    }
  }
  assert.equal(extractBinaryOffice(zeroData), "still readable");

});

test("Excel dates outside its calendar and non-finite cells are handled without losing good rows", () => {
  // Excel non-finite numbers, year-10000 date rounding edge, and Workbook without BOF never throw RangeError or accept non-BIFF8.
  const double = (value: number) => { const out = Buffer.alloc(8); out.writeDoubleLE(value); return out; };
  const edgeExcel = workbook([biff(0x00e0, u16(0, 14), Buffer.alloc(16))], [{
    name: "Edge",
    cells: [
      biff(0x0203, u16(0, 0, 0), double(Number.NaN)),
      biff(0x0203, u16(0, 1, 0), double(Number.POSITIVE_INFINITY)),
      biff(0x0203, u16(0, 2, 0), double(2_958_465.999999)),
      biff(0x0203, u16(1, 0, 0), double(45366)),
    ],
  }]);
  assert.equal(extractBinaryOffice(edgeExcel), "# Edge\n\t\t2958465.999999\n2024-03-15");

  const missingBof = compoundFile({ Workbook: Buffer.concat([biff(0x0085, u32(0), Buffer.from([0, 0]), biffText("S", { short: true })), biff(0x000a)]) });
  refuses(missingBof, BAD);
});

test("long runs of spaces and brackets are read in the time their length takes", () => {
  const spaces = " ".repeat(300_000);
  assert.equal(extractBinaryOffice(wordPieces([{ text: `a${spaces}b\u0007\u0007`, wide: false }], { paragraphs: [{ length: spaces.length + 3, list: sprm(0x2416, 1) }, { length: 1, list: Buffer.concat([sprm(0x2416, 1), sprm(0x2417, 1)]) }] })),
    `| a${spaces}b |\n| --- |`);
  const format = "[".repeat(60_000), parts = [Buffer.concat([u16(164), biffText(format.slice(0, 8000))]), ...Array.from({ length: 6 }, () => Buffer.concat([Buffer.from([0]), Buffer.from("[".repeat(8000))]))];
  parts[0]!.writeUInt16LE(56_000, 2);
  const cells = Array.from({ length: 200 }, (_, row) => biff(0x027e, u16(row, 0, row), u32(5 << 2 | 2)));
  const text = extractBinaryOffice(workbook([biff(0x041e, parts[0]!), ...parts.slice(1).map(part => biff(0x003c, part)), ...cells.map(() => biff(0x00e0, u16(0, 164), Buffer.alloc(16)))], [{ name: "S", cells }]));
  assert.equal(text, `# S\n${"5\n".repeat(200).trim()}`);
  // Saves that all name one long directory would have it read again each time.
  const objects = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [index + 1, pptContainer(0x03e8, [])]));
  const shared = deck([objects, ...Array.from({ length: 100 }, () => ({ 1: pptContainer(0x03e8, []) }))]), long = shared.indexOf(u16(0, 0x1772));
  for (let at = shared.indexOf(u16(0, 0x0ff5)); at >= 0; at = shared.indexOf(u16(0, 0x0ff5), at + 1)) shared.writeUInt32LE(long - 512, at + 20);
  refuses(shared, BAD);
});

test("a damaged file is read or refused, never an unknown failure", () => {
  let seed = 1244;
  const random = (below: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * below); };
  const outcomes = new Set<string>();
  const attempt = (bytes: Buffer, label: string) => {
    try { outcomes.add(typeof extractBinaryOffice(bytes, 4_000_000)); }
    catch (error) {
      const { code, text_key } = error as { code?: string; text_key?: string };
      assert.ok(code && code.startsWith("material.") && text_key, `${label}: ${String(error)}`);
      outcomes.add(code);
    }
  };
  for (const name of ["report.doc", "ledger.xls", "deck.ppt"] satisfies Office97Sample[]) {
    const whole = office97(name);
    for (let cut = 0; cut < 60; cut += 1) attempt(whole.subarray(0, Math.floor(whole.length * cut / 60)), `${name} cut ${cut}`);
    for (let round = 0; round < 400; round += 1) {
      const bytes = Buffer.from(whole);
      for (let change = 0; change <= round % 8; change += 1) bytes[random(Math.min(bytes.length, 24_000))] = [0, 0xff, random(256)][random(3)]!;
      attempt(bytes, `${name} round ${round}`);
    }
  }
  assert.deepEqual([...outcomes].sort(), ["material.invalid_document", "string"]);
});

test("the extractor reads old Office files in its worker, by what they hold and not by their suffix", async () => {
  const extract = createMaterialExtractor();
  const read = async (file_name: string, bytes: Uint8Array) => extract({ file_name, blob: blobFromBytes(bytes) });
  const [word, sheet, slides] = await Promise.all([read("复盘.DOC", office97("report.doc")), read("台账.xls", office97("ledger.xls")), read("评审.ppt", office97("deck.ppt"))]);
  assert.match(word.text, /报价改为一万二元。/u);
  assert.match(sheet.text, /上海分公司\t1234\.5/u);
  assert.match(slides.text, /讲稿：先说结论/u);
  assert.equal(word.coverage.status, "sufficient");
  // Word and WPS save RTF under .doc, and a newer file is often only renamed.
  assert.match((await read("说明.doc", rtf("退款说明", "七天内退回"))).text, /七天内退回/u);
  assert.match((await read("方案.doc", wordDocument("新版正文"))).text, /新版正文/u);
  assert.match((await read("价目.xls", xlsx([["型号"], ["TP-2"]]))).text, /TP-2/u);
  assert.match((await read("评审.ppt", pptx("Renamed deck"))).text, /Renamed deck/u);
  assert.match((await read("旧文.docx", office97("report.doc"))).text, /一万二元/u);
  assert.match((await read("制度.odt", odt("值班", "夜班轮换"))).text, /夜班轮换/u);

  await assert.rejects(read("加密.docx", compoundFile({ EncryptedPackage: Buffer.alloc(64) })), { code: "material.locked_office", text_key: LOCKED });
  await assert.rejects(read("网页.xls", Buffer.from("<html><table><tr><td>1</td></tr></table></html>")), { text_key: BAD });
  const stopped = new AbortController(), reading = extract({ file_name: "停.doc", blob: blobFromBytes(office97("long.doc")) }, { signal: stopped.signal });
  stopped.abort();
  await assert.rejects(reading, { name: "AbortError" });
});
