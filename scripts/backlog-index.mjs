#!/usr/bin/env node
// Read-only index for specs/backlog. This is not a merge gate: it only prints
// the specs/backlog records, with the grouping and filters a person needs
// when the backlog is large.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, "specs/backlog");
const ROW = /^\|\s*(BL-(?:\d+|[a-z][a-z0-9-]*))\s*\|/;
const VALID_TYPES = new Set(["待你验收", "待你决定", "未实现", "部分实现", "明确后续做", "已知缺口"]);
const VALID_PRIORITIES = new Set(["高", "中", "低"]);

function cells(line) {
  return line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());
}

function readRecords() {
  const records = [];
  const missingRow = [];
  for (const file of readdirSync(DIR).filter((name) => /^BL-.*\.md$/.test(name)).sort()) {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const line = text.split("\n").find((entry) => ROW.test(entry));
    if (!line) {
      missingRow.push(file);
      continue;
    }
    const group = (text.match(/^分组：(.+)$/m) ?? [])[1]?.trim() ?? "";
    const [id, title, source, type, why, dependency, priority, owner] = cells(line);
    records.push({ id, group, title, source, type, why, dependency, priority, owner, file });
  }
  return { records, missingRow };
}

function validateRecords(records, missingRow) {
  const errors = [];
  const seen = new Map();
  for (const file of missingRow) errors.push(`${file}: missing canonical BL row`);
  for (const record of records) {
    if (seen.has(record.id)) errors.push(`${record.file}: duplicate id ${record.id} (already in ${seen.get(record.id)})`);
    else seen.set(record.id, record.file);
    if (!record.group) errors.push(`${record.file}: missing 分组：`);
    if (!VALID_TYPES.has(record.type)) errors.push(`${record.file}: invalid type ${JSON.stringify(record.type)}`);
    if (!VALID_PRIORITIES.has(record.priority)) errors.push(`${record.file}: invalid priority ${JSON.stringify(record.priority)}`);
  }
  return errors;
}

function count(records, key) {
  const counts = new Map();
  for (const record of records) counts.set(record[key] || "(空)", (counts.get(record[key] || "(空)") ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

function has(name) {
  return process.argv.includes(name);
}

const { records, missingRow } = readRecords();
if (has("--check")) {
  const errors = validateRecords(records, missingRow);
  if (errors.length > 0) {
    console.error(`backlog-index --check failed (${errors.length} issue(s)):`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`backlog-index --check OK (${records.length} records)`);
  process.exit(0);
}
const group = option("--group");
const type = option("--type");
const priority = option("--priority");
const owner = option("--owner");
const filtered = records.filter((record) =>
  (group === undefined || record.group === group || (record.group ?? "").startsWith(group)) &&
  (type === undefined || record.type === type) &&
  (priority === undefined || record.priority === priority) &&
  (owner === undefined || (record.owner ?? "").includes(owner)));

if (has("--json")) {
  console.log(JSON.stringify(filtered, null, 2));
} else {
  console.log("# 待办清单\n");
  const filtering = group !== undefined || type !== undefined || priority !== undefined || owner !== undefined;
  console.log(filtering ? `共 ${records.length} 条，符合条件的有 ${filtered.length} 条。\n` : `共 ${records.length} 条。\n`);
  if (filtered.length && (has("--list") || filtering)) {
    for (const record of filtered) {
      console.log(`${record.id}\t${record.group}\t${record.type}\t${record.priority}\t${record.owner}\t${record.title}`);
    }
    console.log("");
  }
  if (filtered.length) {
    for (const [label, key] of [["分组", "group"], ["类型", "type"], ["优先级", "priority"]]) {
      console.log(`${label}  ${count(filtered, key).map(([value, amount]) => `${value}=${amount}`).join("、")}\n`);
    }
  }
  if (!has("--quiet")) {
    console.log("用法  node scripts/backlog-index.mjs [--check] [--group <前缀>] [--type <类型>] [--priority <高|中|低>] [--owner <片段>] [--list] [--json] [--quiet]");
  }
}
