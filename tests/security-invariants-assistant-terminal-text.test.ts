import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { TerminalScreen } from "../apps/local-host/dist/terminal-text.js";

// Made up, and put together here so that no scanner takes them for real ones.
const edge = (word: string) => `-----${word} OPENSSH ${"PRIVATE"} KEY-----`;
const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const screen = (output: string, cols = 40, rows = 10) => { const made = new TerminalScreen(cols, rows); made.print(output); return made; };
async function take(from: TerminalScreen) { const news = await from.read(); news?.taken(); return news; }

test("a terminal's words are what its screen shows, not the bytes that drew it", async () => {
  assert.deepEqual((await screen("\u001b[31mred\u001b[0m plain\r\n10%\r55%\r100%\r\n中文宽字\r\n$ ").read())!.lines, ["red plain", "100%", "中文宽字", "$ "]);
});

test("only the lines since the last reading are given, and one that was not taken is given again", async () => {
  const one = screen("$ first\r\none\r\n$ ");
  assert.deepEqual((await take(one))!.lines, ["$ first", "one", "$ "]);
  assert.equal(await one.read(), null, "nothing was printed since");
  one.print("second\r\ntwo\r\n$ ");
  assert.deepEqual((await one.read())!.lines, ["$ second", "two", "$ "]);
  assert.deepEqual((await take(one))!.lines, ["$ second", "two", "$ "], "the message it was for never went out");
});

for (const [how, clear] of [["clear", "\u001b[H\u001b[2J\u001b[3J"], ["Ctrl+L", "\u001b[H\u001b[2J"], ["zsh's own", "\u001b[H\u001b[J"]] as const) test(`after ${how} the new screen is read from its top`, async () => {
  const one = screen(Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\r\n") + "\r\n$ "); await take(one);
  one.print(`${clear}$ npm test\r\nFAIL gate\r\n1 failed\r\n$ `);
  assert.deepEqual((await take(one))!.lines, ["$ npm test", "FAIL gate", "1 failed", "$ "]);
  one.print("ls\r\nREADME.md\r\n$ ");
  assert.deepEqual((await one.read())!.lines, ["$ ls", "README.md", "$ "]);
});

test("a secret split over two rows is whole when it is looked for, also at another width and across two readings", async () => {
  // As zsh draws a long command line: the row filled to its edge, then the next one begun with a space, a return and an erase.
  const typed = `$ export NAME=x ${TOKEN}`, at = 30, wrapped = typed.slice(0, at) + " \r\u001b[K" + typed.slice(at) + "\r\n$ ";
  const narrow = screen(wrapped, at), seen = (await narrow.read())!;
  assert.ok(!seen.lines.join("").includes(TOKEN.slice(20)), JSON.stringify(seen.lines)); assert.equal(seen.secrets, 1);
  for (const cols of [90, 22]) {
    const resized = screen(wrapped, at); resized.resize(cols, 10); resized.print("ls\r\na\r\n$ ");
    assert.ok(!(await resized.read())!.lines.join("").includes(TOKEN.slice(20)), `at ${cols}`);
  }
  const key = screen(`$ cat id_rsa\r\n${edge("BEGIN")}\r\nc2VjcmV0LW9uZQ\r\n`), first = (await take(key))!;
  assert.ok(!first.lines.join("").includes("c2VjcmV0LW9uZQ"));
  key.print(`c2VjcmV0LXR3bw\r\n${edge("END")}\r\n$ done\r\n`);
  const rest = (await key.read())!;
  assert.ok(!rest.lines.join("").includes("c2VjcmV0LXR3bw") && rest.lines.includes("$ done"), JSON.stringify(rest.lines));
});

const LONG = "sk-ant-api03-" + "Ab9_".repeat(24);
/** As a shell draws a line longer than the window: a row filled to its edge, the next one begun anew. */
const drawn = (text: string, cols: number) => text.match(new RegExp(`.{1,${cols}}`, "gu"))!.join(" \r\u001b[K") + "\r\n$ ";
const clean = (lines: readonly string[], secret: string) => { const all = lines.join("").replaceAll(" ", ""); for (let at = 0; at + 12 <= secret.length; at++) assert.ok(!all.includes(secret.slice(at, at + 12)), JSON.stringify(lines)); };

test("a long key is taken out at every width it is drawn at and every width it is read at", async () => {
  for (const drawnAt of [110, 80, 46, 30]) for (const readAt of [110, 80, 50, 38, 22]) {
    const one = screen(drawn(`$ export ANTHROPIC_API_KEY=${LONG}`, drawnAt), drawnAt); one.resize(readAt, 10); one.print("ls\r\nREADME.md\r\n$ ");
    const seen = (await one.read())!; clean(seen.lines, LONG); assert.ok(seen.lines.includes("README.md") && seen.secrets >= 1, `${drawnAt} to ${readAt}: ${JSON.stringify(seen)}`);
  }
});

test("a key beside a line that only fills the width is taken out", async () => {
  const cols = 50, full = "a".repeat(cols), access = "AKIA" + "ABCDEFGHIJ234567";
  for (const [secret, output] of [["hunter2hunter2zz", `${full}\r\nAPI_KEY=hunter2hunter2zz\r\nok\r\n`], [TOKEN, `${full}\r\n${TOKEN}\r\nok\r\n`],
    [access, `${"x ".repeat(15)}${access}\r\nletters\r\nok\r\n`], [LONG, `${full}\r\n${drawn(LONG, cols)}\r\nok\r\n`]] as const) {
    const seen = (await screen(output, cols).read())!; clean(seen.lines, secret); assert.ok(seen.lines.includes("ok"));
  }
});

test("a full-screen program's key is taken out after its window is made narrower, and behind a margin", async () => {
  const one = screen(`\u001b[?1049h\u001b[H${drawn(`KEY=${LONG}`, 80)}`, 80); one.resize(50, 10);
  clean((await one.read())!.lines, LONG);
  const paged = screen(`\u001b[?1049h\u001b[H      1 KEY=${LONG.slice(0, 28)}\r\n        ${LONG.slice(28, 60)}\r\n        ${LONG.slice(60)}\r\n`, 40);
  clean((await paged.read())!.lines, LONG);
});

test("a private key whose first line is gone is withheld from the top", async () => {
  const rows = Array.from({ length: 1200 }, () => "c2VjcmV0LWxpbmU"), one = screen([edge("BEGIN"), ...rows, edge("END"), "$ after"].join("\r\n"));
  const seen = (await one.read())!; assert.ok(!seen.lines.join("").includes("c2VjcmV0")); assert.equal(seen.lines.at(-1), "$ after");
});

test("what is printed while a reading is under way is new for the next one, and a reset screen is read from its top", async () => {
  const one = screen("$ first\r\n$ "), reading = one.read(); one.print("late\r\nerror: gate\r\n$ "); (await reading)!.taken();
  assert.ok((await one.read()) !== null, "it counts as printed since");
  const reset = screen(Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\r\n")); await take(reset);
  reset.print("\u001bc$ npm test\r\nFAIL\r\n$ "); assert.deepEqual((await reset.read())!.lines, ["$ npm test", "FAIL", "$ "]);
});

test("lines that only fill the width stay lines, and output older than what is kept is named as left out", async () => {
  assert.deepEqual((await screen(`${"-".repeat(40)}\r\nname\r\n`).read())!.lines, ["-".repeat(40), "name"]);
  const long = await screen(Array.from({ length: 1500 }, (_, i) => `row ${i}`).join("\r\n")).read();
  assert.equal(long!.clipped, true); assert.equal(long!.lines.at(-1), "row 1499"); assert.ok(long!.lines.length < 1100);
});

test("a program that takes the whole screen is read as it stands, after the lines before it", async () => {
  const one = screen("$ one\r\n$ "); await take(one);
  one.print("vim a\r\n\u001b[?1049h\u001b[Hinside");
  assert.deepEqual((await take(one))!.lines, ["$ vim a", "inside"]);
  one.print("\u001b[?1049lafter\r\n$ ");
  assert.ok((await one.read())!.lines.includes("after"));
});

test("a key pasted into a real zsh that wraps it is taken out", { skip: !existsSync("/bin/zsh") && "zsh is not on this machine", timeout: 20_000 }, async () => {
  const pty = createRequire(new URL("../horizontal/runtime-host/package.json", import.meta.url))("node-pty") as typeof import("node-pty");
  const one = new TerminalScreen(46, 12), shell = pty.spawn("/bin/zsh", ["-f"], { cols: 46, rows: 12, env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color", PS1: "$ " } });
  let printed = ""; shell.onData(data => { printed += data; one.print(data); });
  const until = async (what: string) => { for (let i = 0; i < 400 && !printed.includes(what); i++) await new Promise(resolve => setTimeout(resolve, 20)); assert.ok(printed.includes(what), JSON.stringify(printed)); };
  try {
    await until("$ "); shell.write(`: some words before the key ${TOKEN}; echo d''one\r`); await until("done");
    const seen = (await one.read())!;
    assert.ok(!seen.lines.join("").includes(TOKEN.slice(-12)), JSON.stringify(seen.lines)); assert.ok(seen.lines.includes("done"));
  } finally { shell.kill(); }
});
