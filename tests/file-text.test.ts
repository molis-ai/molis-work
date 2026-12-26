// R-04: the one reader of a text file a person brings (packages/plugin-sdk/src/file-text.ts). A file in another encoding is read as what it says or
// not at all: guessed text comes out as gibberish and could be saved over the original.
import assert from "node:assert/strict";
import test from "node:test";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";

const hex = (value: string) => Uint8Array.from(Buffer.from(value.replaceAll(" ", ""), "hex"));

test("UTF-8 with or without its mark, and UTF-16 with one", () => {
  assert.equal(fileText(Buffer.from("姓名,人数\n周宁,2")), "姓名,人数\n周宁,2");
  assert.equal(fileText(Buffer.from("\ufeff姓名")), "姓名", "the mark is not part of the first column's name");
  assert.equal(fileText(Buffer.concat([hex("fffe"), Buffer.from("报名表\t1", "utf16le")])), "报名表\t1");
  assert.equal(fileText(Buffer.concat([hex("feff"), Buffer.from("报名表", "utf16le").swap16()])), "报名表");
  assert.equal(fileText(new Uint8Array()), "");
});

test("the Chinese text Windows Excel saves (GBK) is read as Chinese", () => {
  // 姓名,城市 / 周宁,上海 / 林夏,北京
  assert.equal(fileText(hex("d0d5c3fb2cb3c7cad00d0ad6dcc4fe2cc9cfbaa30d0ac1d6cfc42cb1b1bea9")), "姓名,城市\r\n周宁,上海\r\n林夏,北京");
});

test("other encodings and binary files are not guessed", () => {
  // Shift JIS 「こんにちは、東京」, Big5 「台灣報名」, Windows-1252 "café, Zürich".
  for (const [name, bytes] of [["Shift JIS", "82b182f182c982bf82cd81418ca78b9e"], ["Big5", "a578c657b3f8a657"], ["Windows-1252", "636166e92c205afc72696368"]] as const) {
    assert.equal(fileText(hex(bytes)), null, name);
  }
  assert.equal(fileText(hex("89504e470d0a1a0a0000000d")), null, "a picture");
  assert.equal(fileText(Buffer.from("a\0b")), null, "a NUL");
});
