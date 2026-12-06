const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const template = readFileSync(process.env.GRAPH_TEMPLATE || resolve(__dirname, 'template.html'), 'utf8');
const algorithm = template.slice(template.indexOf('const STAGES='), template.indexOf('// 上次读到的进展'));
const generated = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
const snapshot = JSON.parse(generated.match(/const D=(.*);\nconst STAGES=/)[1]);
function boardRow(batchId, item, status, who = '', ref = '', tail = '') {
  return `| ${batchId} | [${item.t}](https://example.com/batch.md#${item.anchor})${tail} | ${who} | ${ref} | ${status} | |`;
}
function read(data, board) {
  const D = structuredClone(data);
  const off = runInNewContext(`${algorithm}\napplyBoard(board); boardOff;`, { D, board });
  return { D, off };
}
function apply(data, statuses) {
  if (!statuses) return read(data, data.board).D;
  const rows = data.batches.flatMap(b => b.items.map(item => {
    const status = statuses[`${b.id}-${item.id}`] || '待认领';
    return boardRow(b.id, item, status, status === '待认领' ? '' : 'Codex-测试-本机');
  }));
  return read(data, rows.join('\n')).D;
}
function item(batchId, id, title, track) {
  return { id, anchor: `batch-${batchId.toLowerCase()}-item-${id}`, t: title, track, occ: true };
}
function batch(id, track, hard = [], partial = []) {
  return { id, items: [item(id, '1', id, track)], nodes: [{ id, items: [0], hard, partial }] };
}
const fixture = batches => ({ batches, state: {}, claimers: {} });

test('RAR-03 same track and C subtracks do not block unrelated work', () => {
  const D = apply(fixture([batch('01', 'E'), batch('02', 'E'), batch('03', 'C1'), batch('04', 'C2')]),
    { '01-1': '实施中', '03-1': '实施中' });
  assert.equal(D.state['01'], 'doing');
  assert.equal(D.state['02'], 'open');
  assert.equal(D.state['04'], 'open');
  assert.ok(D.activeTracks.E.has('01'));
  assert.ok(D.activeTracks.C.has('03'));
});

test('RAR-03/RAR-04 hard prerequisites, pauses, claims and incomplete design remain distinct', () => {
  const D = apply(fixture([batch('01', 'C1'), batch('02', 'C2', ['01']), batch('03', 'D'),
    batch('04', 'D'), batch('05', 'F')]), { '01-1': '定样中', '03-1': '暂停', '04-1': '已认领', '05-1': '已合入' });
  assert.equal(D.state['01'], 'doing');
  assert.equal(D.state['02'], 'wait');
  assert.equal(D.state['03'], 'pause');
  assert.equal(D.state['04'], 'doing');
  assert.equal(D.state['05'], 'done');
});

test('a status is read from its word, and a row the page cannot read is reported instead of silently counting as claimed', () => {
  const read = rows => {
    const D = structuredClone(fixture([batch('01', 'D'), batch('02', 'D'), batch('03', 'D')]));
    const board = rows.map(([id, status]) => boardRow(id, item(id, '1', id, 'D'), status, 'Codex-测试-本机')).join('\n');
    return runInNewContext(`${algorithm}\napplyBoard(board);({state:D.state,items:D.batches.map(b=>b.items[0]),off:boardOff})`, { D, board });
  };
  const readable = read([['01', '已合入'], ['02', '**暂停（等第 02 批结束）**：余项'], ['03', '已认领：定样已合入']]);
  assert.equal(readable.off, 0);
  assert.equal(readable.state['01'], 'done');
  assert.equal(readable.state['02'], 'pause');
  assert.equal(readable.items[1].note, '（等第 02 批结束）：余项');
  assert.equal(readable.state['03'], 'doing');
  const names = read([['01', '已认领：`project_runtime_settings` 待进基线'], ['02', '已合入'], ['03', '已合入']]);
  assert.equal(names.items[0].note, '`project_runtime_settings` 待进基线');
  const bracketed = read([['01', '已合入（11-05）'], ['02', '已合入。规则与检查'], ['03', '已认领：定样已合入']]);
  assert.equal(bracketed.items[0].note, '11-05');
  assert.equal(bracketed.items[1].note, '规则与检查');
  const unreadable = read([['01', '规则与检查已于 11-05 合入'], ['02', '已合入'], ['03', '已合入']]);
  assert.equal(unreadable.off, 1);
  assert.equal(unreadable.items[0].s, '已认领');
  assert.notEqual(unreadable.state['01'], 'done');
});

test('an inserted or reordered board row keeps status, PR and claimant on its anchor', () => {
  const setup = item('91', '0a', '设计 Skill', 'D');
  const stream = item('91', '2', '平台流式合同', 'C2');
  const data = fixture([{
    id: '91',
    items: [setup, stream],
    nodes: [{ id: '91.0a', items: [0], hard: [], partial: [] },
      { id: '91.2', items: [1], hard: [], partial: [] }],
  }, batch('104', 'C2', ['91.2'])]);
  const setupRow = boardRow('91', setup, '已合入', 'Claude（本机）', '#2221');
  data.board = [setupRow, boardRow('', stream, '实施中', 'Codex（本机）')].join('\n');
  data.claimers = { '91-1': 'first-claim', '91-2': 'second-claim' };

  const { D, off } = read(data, [
    boardRow('91', { ...stream, t: '平台流式合同旧标题' }, '实施中', 'Codex（本机）', '', ' · BL-123'),
    boardRow('', setup, '已合入', 'Claude（本机）', '#2221'),
    boardRow('104', data.batches[1].items[0], '待认领'),
  ].join('\n'));
  const [actualSetup, actualStream] = D.batches[0].items;
  assert.equal(off, 1);
  assert.equal(actualSetup.s, '已合入');
  assert.equal(actualSetup.prs.join(), '2221');
  assert.equal(actualSetup.login, 'first-claim');
  assert.equal(actualStream.s, '实施中');
  assert.equal(actualStream.login, 'second-claim');
  assert.equal(D.state['104'], 'wait');
});

test('ambiguous anchors and absent rows cannot mark a delivery as merged or claimable', () => {
  const data = fixture([batch('01', 'D'), batch('02', 'C2', ['01'])]);
  const delivery = data.batches[0].items[0];
  const { D, off } = read(data, [
    boardRow('01', delivery, '已合入'),
    boardRow('', delivery, '待认领'),
    boardRow('02', data.batches[1].items[0], '待认领'),
  ].join('\n'));
  assert.equal(off, 1);
  assert.equal(D.batches[0].merged, 0);
  assert.equal(D.state['01'], 'wait');
  assert.equal(D.state['02'], 'wait');
  const missing = read(data, boardRow('02', data.batches[1].items[0], '待认领'));
  assert.equal(missing.off, 1);
  assert.equal(missing.D.state['01'], 'wait');
});

test('RAR-04 unmet partial dependencies stay visible until merged, without claiming completion', () => {
  const data = fixture([batch('01', 'C1'), batch('02', 'D', [], ['01'])]);
  const D = apply(data, {});
  assert.equal(D.state['02'], 'open');
  assert.equal(JSON.stringify(D.batches[1].remainingParts), '["01"]');
  const merged = apply(data, { '01-1': '已合入' });
  assert.equal(merged.batches[1].remainingParts.length, 0);
  assert.equal(merged.state['02'], 'open');
});

test('RAR-04 generated contract dependencies separate partial prerequisites from whole-item blockers', () => {
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  assert.deepEqual(nodes['08'].hard, ['02.2']);
  for (const id of ['05.1', '05.2', '05.3']) assert.ok(nodes['08'].partial.includes(id));
  assert.deepEqual(nodes['14.1'].hard, ['03', '02.2']);
  assert.deepEqual(nodes['14.3'].hard, ['14.1', '14.2']);
  assert.deepEqual(nodes['20.1'].hard, ['02.2', '04']);
  for (const id of ['05.2', '08', '14.1', '36.1']) assert.ok(nodes['20.1'].partial.includes(id));
  assert.ok(nodes['36.1'].partial.includes('20.1'));
  const finished = new Set();
  function visit(id, active = new Set()) {
    assert.ok(nodes[id], `unknown dependency ${id}`);
    assert.ok(!active.has(id), `hard cycle at ${id}`);
    if (finished.has(id)) return;
    const next = new Set(active).add(id);
    nodes[id].hard.forEach(parent => visit(parent, next));
    nodes[id].partial.forEach(parent => assert.ok(nodes[parent], `unknown partial dependency ${parent}`));
    finished.add(id);
  }
  Object.keys(nodes).forEach(id => visit(id));
});

test('RAR-03 live-board snapshot releases batch 70 without marking it done or removing its hard blockers', () => {
  const D = apply(snapshot);
  const batch70 = D.batches.find(b => b.id === '70');
  assert.ok(['open', 'doing'].includes(D.state['70']), `expected batch 70 to be released (open or doing), got ${D.state['70']}`);
  const nodes = Object.fromEntries(batch70.nodes.map(n => [n.id, n]));
  // 决定 86：70-1 零分区依赖，113-8 后 Day 1 独立解锁（不再等 111）；70-10 等 44B、41-2、113-5、127-2
  assert.deepEqual(nodes['70a'].hard, ['113.8']);
  assert.ok(!nodes['70a'].hard.some(h => h.startsWith('111.')));
  assert.ok(!nodes['70f'].hard.some(h => h.startsWith('111.')));
  assert.ok(batch70.ready.length < batch70.items.length);
  assert.equal(batch70.merged, 0);
});

test('RAR-04 early contract work does not unlock consumers that need the complete batch', () => {
  const statuses = { '02-2': '已合入' };
  for (const id of ['03', '04']) {
    snapshot.batches.find(b => b.id === id).items.forEach((_, i) => { statuses[`${id}-${i + 1}`] = '已合入'; });
  }
  const D = apply(snapshot, statuses);
  for (const id of ['08', '20']) {
    assert.equal(D.state[id], 'open');
    assert.ok(D.batches.find(b => b.id === id).remainingParts.length > 0);
    assert.equal(D.batches.find(b => b.id === id).merged, 0);
  }
  assert.equal(D.state['14'], 'open');
  assert.equal(D.batches.find(b => b.id === '14').merged, 0);
  assert.equal(D.state['09'], 'wait');
  assert.equal(D.state['16'], 'wait');
});

test('RAR-04 batch 12 remains unfinished until its added return capability is delivered', () => {
  const D = apply(snapshot, { '12-1': '已合入', '12-2': '已合入' });
  const batch12 = D.batches.find(b => b.id === '12');
  const returning = batch12.items.find(i => i.t === '草稿与返回能力');
  assert.ok(returning);
  assert.equal(returning.s, '待认领');
  assert.equal(batch12.merged, 2);
  assert.notEqual(D.state['12'], 'done');
  assert.equal(D.state['13'], 'wait');
});

test('RAR-05 generated page uses the tested template algorithm', () => {
  assert.equal(generated.slice(generated.indexOf('const STAGES='), generated.indexOf('// 上次读到的进展')), algorithm);
});

const U66 = ['111.1', '111.2', '111.3', '111.3b'];

test('moved redirect batches stay non-claimable and batch 91/92-105 dependencies and conditions stay well-formed', () => {
  const D = apply(snapshot);
  assert.notEqual(D.state['72'], 'open');
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  assert.deepEqual(nodes['91.0a'].hard, []);
  assert.deepEqual(nodes['91.0b'].hard, ['91.0a']);
  assert.deepEqual(nodes['91.0c'].hard, ['91.0b', ...Array.from({ length: 7 }, (_, i) => `36A.${i + 1}`), '113.8', '111.1']);
  assert.deepEqual(nodes['91.1'].hard, ['91.0a']);
  assert.deepEqual(nodes['91.2'].hard, ['31.1', '101.1', '101.2', '91.0c', '37.2', '113.7', '111.1', '127.3']);
  assert.deepEqual(nodes['91.3'].hard, ['91.1', '91.2', '36A.1', '36A.2', '36A.3', '37.2']);
  assert.deepEqual(nodes['91.4'].hard, ['91.0c', '91.1', '91.2', '35.2', '36A.4']);
  assert.deepEqual(nodes['91.5'].hard, ['91.0a', '91.0b']);
  // 决定 86：91B.0 等 111.1/91.0c/91.2/127.1，91B.1～91B.3 并行（19 插件单插件小 PR），91B.4 波尾静态门禁收官等 91B.1～3 与 91.4
  assert.deepEqual(nodes['91B.0'].hard, ['91.0b', '91.0c', '91.2', '111.1', '127.1']);
  for (const id of ['91B.1', '91B.2', '91B.3']) assert.deepEqual(nodes[id].hard, ['91B.0']);
  assert.deepEqual(nodes['91B.4'].hard, ['91B.1', '91B.2', '91B.3', '91.4']);
  assert.deepEqual(nodes['100.1'].hard, []);
  assert.deepEqual(nodes['100.2'].hard, ['100.1']);
  assert.deepEqual(nodes['101.1'].hard, ['100.2']);
  assert.deepEqual(nodes['101.2'].hard, ['100.2']);
  assert.deepEqual(nodes['102.1'].hard, ['100.2', '36A.1', '36A.2', '36A.3']);
  assert.deepEqual(nodes['102.2'].hard, ['100.2']);
  assert.deepEqual(nodes['103.1'].hard, ['101.1', '101.2']);
  assert.deepEqual(nodes['103.2'].hard, ['101.1', '101.2']);
  for (const id of ['111.1', '112.2', '113.6', '91.2', '127.1']) assert.ok(nodes['104.1'].hard.includes(id));
  assert.deepEqual(nodes['104.2'].hard, ['104.1', '101.1', '127.4']);
  assert.deepEqual(nodes['105.1'].hard, ['39.1', '39.2', '100.2', '113.8', '110.2', '91.2']);
  assert.ok(nodes['62.1'].hard.includes('105.1'));
  assert.deepEqual(nodes['105.2'].hard, ['105.1', '110.2', '100.2', '113.8']);
  assert.ok(nodes['115.2'].hard.includes('105.1'));
  for (const id of [
    '91.0a', '91.0b', '91.0c', '91.1', '91.2', '91.3', '91.4', '91.5', '91B.1', '91B.2', '91B.3', '91B.4',
    '92.1', '92.2', '92.3', '93.1', '93.2', '94', '95.1', '95.2', '95.3', '96.1', '96.2', '97.1', '97.2', '98', '99',
    '100.1', '100.2', '101.1', '101.2', '102.1', '102.2', '103.1', '103.2', '104.1', '104.2', '105.1', '105.2',
    '44B.1', '44B.2', '44B.3', '44C.1', '44C.2', '44C.3', '106.1', '106.2', '106.3', '107.1', '107.2', '108.1', '108.2', '108.3',
    '109.1', '109.2', '109.3', '110.1', '110.2', '110.3', '111.1', '111.2', '111.3', '111.3b', '112.1', '112.2',
    '113.1', '113.2', '113.3', '113.4', '113.5', '113.6', '113.7', '113.8', '62.4b-2',
  ]) {
    assert.ok(nodes['90'].hard.includes(id), `90.hard missing ${id}`);
  }
  for (const bid of ['44B', '44C', '92', '93', '94', '95', '96', '97', '98', '99', '100', '101', '102', '103', '104', '105', '106', '107', '108', '109', '110', '111', '112', '113']) {
    const b = snapshot.batches.find(x => x.id === bid);
    assert.ok(b, `missing batch ${bid}`);
    assert.notEqual(b.stage, 'S', `batch ${bid} must not be classified as server stage S`);
  }
  for (const b of snapshot.batches) {
    for (const c of b.cond) assert.ok(!/决定 \d+ ·\s*$/.test(c), `empty decision in ${b.id}: ${c}`);
  }
});

test('batch 91 shows all eight deliveries and releases only 91-0c before the stream work', () => {
  const statuses = Object.fromEntries(['91-0a', '91-0b', '91-1', '91-5'].map(id => [id, '已合入']));
  for (const item of snapshot.batches.find(b => b.id === '36A').items) {
    statuses[`36A-${item.id}`] = '已合入';
  }
  const D = apply(snapshot, statuses);
  const batch91 = D.batches.find(b => b.id === '91');
  assert.deepEqual(batch91.items.map(item => item.id), ['0a', '0b', '0c', '1', '2', '3', '4', '5']);
  for (const node of batch91.nodes) {
    assert.deepEqual(node.items.map(index => batch91.items[index].id), [node.id.split('.')[1]]);
  }
  assert.equal(batch91.merged, 4);
  // 用户 11-25 定：111 → 91-0c → 91A，111 合入前一项都不放
  assert.equal(batch91.ready.map(item => item.id).join(), '');
  for (const b of snapshot.batches.filter(x => ['106', '107', '108', '109', '110', '111', '112', '113', '44B', '44C'].includes(x.id))) for (const item of b.items) statuses[`${b.id}-${item.id}`] = '已合入';
  const after111 = apply(snapshot, statuses).batches.find(b => b.id === '91');
  assert.equal(after111.ready.map(item => item.id).join(), '0c');
  assert.equal(D.state['91B'], 'wait');
  assert.equal(D.state['104'], 'wait');
});

test('decision 66/70/86 chain: 44B → 106～109 → 113 → 110 → 111 core chain preserved while 111-3a/3b splits into U-1 & closeout (Decision 86)', () => {
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  const chain = [['44B', 3], ['106', 3], ['107', 2], ['108', 3], ['109', 3], ['110', 3], ['111', 4], ['112', 2], ['113', 8]];
  for (const [b, n] of chain) assert.equal(snapshot.batches.find(x => x.id === b).items.length, n, `item count of ${b}`);
  assert.deepEqual(nodes['44B.1'].hard, []);
  assert.deepEqual(nodes['44B.2'].hard, ['44B.1']);
  assert.deepEqual(nodes['44B.3'].hard, ['44B.2']);
  assert.equal(snapshot.batches.find(x => x.id === '44C').items.length, 3, 'item count of 44C');
  assert.deepEqual(nodes['44C.1'].hard, ['44B.1', '44B.2', '44B.3']);
  assert.deepEqual(nodes['44C.2'].hard, ['44B.1', '44B.2', '44B.3']);
  assert.deepEqual(nodes['44C.3'].hard, ['44C.1', '44C.2']);
  assert.deepEqual(nodes['110.3'].hard, ['110.1']);
  assert.deepEqual(nodes['112.1'].hard, ['44B.1', '44B.2', '44B.3']);
  assert.deepEqual(nodes['112.2'].hard, ['44B.1', '44B.2', '44B.3']);
  // 决定 86：111.1 等 110.1+110.2；111.2 按单插件并行；111.3（111-3a）入 U-1 接 91B.0；111.3b 关门等 111.3+111.2
  const prevOf = { 106: ['44B.1', '44B.2', '44B.3'], 107: ['106.1', '106.2', '106.3'], 108: ['107.1', '107.2', '112.1', '112.2'],
    109: ['108.1', '108.2', '108.3'], 110: ['109.1', '109.2', '109.3', '113.8'], 111: ['110.1', '110.2'] };
  for (const [b, prev] of Object.entries(prevOf)) assert.deepEqual(nodes[`${b}.1`].hard, prev, `${b}.1`);
  assert.deepEqual(nodes['111.2'].hard, ['111.1']);
  assert.deepEqual(nodes['111.3'].hard, ['111.1', '91B.0']);
  assert.deepEqual(nodes['111.3b'].hard, ['111.3', '111.2']);
  // 111.1/111.2 上游链不出现下游，也没有环
  const seen = new Set(); const st = ['111.2'];
  while (st.length) { const x = st.pop(); if (seen.has(x)) continue; seen.add(x); st.push(...nodes[x].hard); }
  for (const x of seen) assert.ok(/^(44B|10[6-9]|11[0-3])\./.test(x), `111 ancestor outside chain: ${x}`);
  // 阶段关口与发行批仍硬等 111 完整落稳；决定 86 下 REL-3.1 去伪阻塞 111，56.3 Wave 1 冷包 113.8 后先跑、Wave 2 部分等 111
  const waits = id => assert.ok(U66.every(h => nodes[id].hard.includes(h)), `${id} must wait for 111`);
  ['57', '76', '73.3', '75.1', 'REL-2.1', 'REL-4.1', 'REL-5', 'SRV-3.1', 'SRV-4.1', 'SRV-4.2', 'SRV-8.2', 'SRV-8.3'].forEach(waits);
  assert.ok(!nodes['REL-3.1'].hard.some(h => h.startsWith('111.')), 'REL-3.1 unblocked from 111 under Decision 86');
  assert.ok(nodes['56.3'].hard.includes('113.8') && U66.every(h => nodes['56.3'].partial.includes(h)), '56.3 Wave 1 after 113.8, Wave 2 partial 111');
  for (let b = 115; b <= 126; b++) assert.deepEqual(nodes[`${b}.1`].hard, ['113.8'], `${b}.1 Wave 0 prototype unblocked after 113.8`);
  for (const id of ['SRV-1', 'SRV-2.1', 'SRV-5.1', 'SRV-6.1', 'SRV-6.2', 'SRV-7.1']) assert.ok(nodes[id].partial.includes('111.3b'), `${id} partial 111`);
  for (const id of ['56.1', '64.1', '67.2', '73.1']) assert.ok(!nodes[id].hard.includes('111.3'), `${id} should not wait for 111 directly`);
});


test('batch-level hard prerequisites (b.pre) are acyclic and layout() succeeds for every stage', () => {
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  const finished = new Set();
  function visit(id, active = new Set()) {
    assert.ok(byId[id], `unknown batch pre ${id}`);
    assert.ok(!active.has(id), `batch-level hard cycle at ${id}`);
    if (finished.has(id)) return;
    const next = new Set(active).add(id);
    for (const parent of byId[id].pre) visit(parent, next);
    finished.add(id);
  }
  snapshot.batches.forEach(b => visit(b.id));
  const layoutCode = template.slice(template.indexOf('function layout(stage){'), template.indexOf('const cards={};'));
  const colsByStage = runInNewContext(
    `${algorithm}\nconst up={},down={};D.batches.forEach(b=>{up[b.id]=new Set(b.pre);down[b.id]=down[b.id]||new Set()});D.batches.forEach(b=>b.pre.forEach(p=>down[p].add(b.id)));\n${layoutCode}\nSTAGES.map(([s])=>[s,layout(s).flat().length]);`,
    { D: structuredClone(snapshot) }
  );
  const totalLaidOut = colsByStage.reduce((sum, [, count]) => sum + count, 0);
  assert.equal(totalLaidOut, snapshot.batches.length);
});

test('batch 113 (decision 70) inserts cleanly as 109 → 113 → 110 → 111 with dated decision tooltips parsed', () => {
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  const b113 = byId['113'];
  assert.ok(b113, 'missing batch 113');
  assert.equal(b113.stage, '2');
  assert.deepEqual(b113.items.map(i => i.id), ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.deepEqual(nodes['113.1'].hard, []);
  assert.deepEqual(nodes['113.2'].hard, ['109.1', '109.2', '109.3', '113.1']);
  assert.deepEqual(nodes['113.3'].hard, ['113.2']);
  assert.deepEqual(nodes['113.4'].hard, ['113.2']);
  assert.deepEqual(nodes['113.5'].hard, ['113.3', '113.4']);
  assert.deepEqual(nodes['113.6'].hard, ['113.3', '113.4']);
  assert.deepEqual(nodes['113.7'].hard, ['113.2']);
  assert.deepEqual(nodes['113.8'].hard, ['113.3', '113.4', '113.5', '113.6', '113.7']);
  for (const id of ['113.1', '113.2', '113.3', '113.4', '113.5', '113.6', '113.7', '113.8']) {
    assert.ok(nodes['57'].hard.includes(id), `M1 (57) missing ${id}`);
    assert.ok(nodes['90'].hard.includes(id), `FINAL (90) missing ${id}`);
    assert.ok(nodes['REL-5'].hard.includes(id), `REL-5 missing ${id}`);
  }
  const edgeSet = new Set(snapshot.edges.map(([p, u]) => `${p}->${u}`));
  assert.ok(edgeSet.has('109->113'), 'missing transitive-reduced edge 109->113');
  assert.ok(edgeSet.has('113->110'), 'missing transitive-reduced edge 113->110');
  assert.ok(edgeSet.has('110->111'), 'missing transitive-reduced edge 110->111');
  // 113-1 is immediately claimable even before 109 merges; 113-2 waits for 109 + 113-1; 110 waits for 109 + 113-8
  const D = apply(snapshot, {});
  assert.equal(D.batches.find(b => b.id === '113').ready.map(i => i.id).join(), '1');
  assert.equal(D.state['113'], 'open');
  assert.equal(D.state['110'], 'wait');
  const D2 = apply(snapshot, { '109-1': '已合入', '109-2': '已合入', '109-3': '已合入', '113-1': '已合入' });
  assert.equal(D2.batches.find(b => b.id === '113').ready.map(i => i.id).join(), '2');
  assert.equal(D2.state['110'], 'wait');
  const D3 = apply(snapshot, { '109-1': '已合入', '109-2': '已合入', '109-3': '已合入', '113-8': '已合入' });
  assert.equal(D3.batches.find(b => b.id === '110').ready.map(i => i.id).join(), '1');
  assert.equal(D3.state['110'], 'open');
  // Dated decisions (34..70, including decision 70 · 11-28) parse into cond tooltips
  const dec70 = b113.cond.find(c => c.startsWith('决定 70 · '));
  assert.ok(dec70 && dec70.includes('双仓全量体验瘦身'), `missing parsed Decision 70 tooltip in batch 113: ${JSON.stringify(b113.cond)}`);
  assert.ok(byId['112'].cond.some(c => c.startsWith('决定 68 · ') && c.length > 20), 'missing parsed Decision 68 tooltip in batch 112');
  assert.ok(byId['REL-5'].cond.some(c => c.startsWith('决定 70 · ')), 'missing parsed Decision 70 tooltip in REL-5');
  assert.ok(template.includes('开工时间另定，01～128 不等它'), 'template.html STAGES should cover 01～128');
});

test('batch 114 (decision 71 + decision 86): starts after 91B.0+127.1+62.4a/b, serializes plugin-studio/ hub (114.2->4->6), and keeps absorbed studio batches moved', () => {
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  assert.equal(snapshot.batches.find(x => x.id === '114').items.length, 9);
  for (const k of ['113.8', '91B.0', '127.1', '62.4a', '62.4b']) assert.ok(nodes['114.1'].hard.includes(k), `114.1 waits for ${k}`);
  // 决定 86：114.3a 与 114.2 并行于 114.1 后；plugin-studio/ 核心单主人串行 114.2 -> 114.4（等 121.3）-> 114.5 & 114.6（等 118.2+122.3）
  assert.deepEqual(nodes['114.2'].hard, ['114.1', '127.2', '127.3', '120.3']);
  assert.deepEqual(nodes['114.3'].hard, ['114.1']);
  assert.deepEqual(nodes['114.4'].hard, ['114.2', '121.3']);
  assert.deepEqual(nodes['114.5'].hard, ['114.4']);
  assert.deepEqual(nodes['114.6'].hard, ['114.4', '118.2', '122.3']);
  assert.deepEqual(nodes['114.7'].hard, ['114.5', '114.6', '124.2', '123.5']);
  assert.deepEqual(nodes['114.8'].hard, ['114.3', '114.5', '114.7', '63.2']);
  assert.ok(nodes['114.9'].hard.includes('114.8'), '114.9 (old 86-B) waits for 114.8');
  for (const id of ['48.1', '48.6', '68.1', '68.5', '73.1', '77.1', '77.2', '78', '82.1', '82.2', '83.1']) {
    assert.equal(nodes[id].moved, 1, `${id} moved`);
    assert.deepEqual(nodes[id].hard, [], `${id} has no prerequisites left`);
  }
  for (const [id, need] of [['126.3', '114.4'], ['73.3', '114.4'], ['121.4', '114.8'], ['89.3', '114.8']]) {
    assert.ok(nodes[id].hard.includes(need), `${id} waits for ${need}`);
  }
});

test('decision 73 + decision 86: module lines 115～126 decouple via Wave 0 contracts, honor real cross-batch deps, and absorb moved items', () => {
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  const steps = { 115: 16, 116: 5, 117: 10, 118: 7, 119: 8, 120: 6, 121: 5, 122: 4, 123: 6, 124: 7, 125: 5, 126: 3 };
  for (const [b, n] of Object.entries(steps)) {
    assert.equal(byId[b].items.length, n, `item count of ${b}`);
    assert.deepEqual(nodes[`${b}.1`].hard, ['113.8'], `${b}.1 Wave 0 prototype waits only on 113.8`);
  }
  // 决定 86：115 拆出 115.9（git/ 等 124.2）与 115.6 -> 117.10 -> 115.12（sessions/+PTY），coding/ 核心单主人顺序聚焦小 PR
  assert.deepEqual(nodes['115.9'].hard, ['115.1', '124.2']);
  assert.deepEqual(nodes['115.6'].hard, ['115.1', '62.4a']);
  assert.deepEqual(nodes['117.10'].hard, ['115.6', '117.1']);
  assert.deepEqual(nodes['115.12'].hard, ['115.6', '117.10', '117.4']);
  assert.ok(['115.4', '115.5', '115.8', '115.9', '115.10', '115.11', '115.12', '63.2'].every(d => nodes['115.13'].hard.includes(d)));
  // 决定 86：专项内正交子项并行（120.2∥120.3->120.4、123.2∥123.3、123.4 接 124.3、125.2∥125.3）
  assert.deepEqual(nodes['120.2'].hard, ['120.1', '91B.0', '65.0']);
  assert.deepEqual(nodes['120.3'].hard, ['120.1', '91B.0', '119.2', '118.4']);
  assert.ok(nodes['120.4'].hard.includes('120.3') && !nodes['120.4'].hard.includes('120.2'));
  for (const id of ['123.2', '123.3']) assert.deepEqual(nodes[id].hard, ['123.1', '91B.0']);
  assert.ok(nodes['123.4'].hard.includes('124.3') && nodes['123.4'].hard.includes('123.2'));
  for (const id of ['125.2', '125.3']) assert.deepEqual(nodes[id].hard, ['125.1', '91B.0']);
  for (const id of ['43.1', '43.2', '45.1', '46.1', '52.1', '53.2', '54', '55.1', '56.1', '56.2', '60.1', '62.3', '63A.0', '64.4', '65.1', '67.2', '69.1', '70b', '70e', '70g', '71.1', '75.3', '83.3', '84.1', '85', '86.1', '86.2', '89.1', '89.2']) {
    assert.equal(nodes[id].moved, 1, `${id} moved`);
    assert.deepEqual(nodes[id].hard, [], `${id} has no prerequisites left`);
  }
  for (const id of ['62.0', '62.1', '62.2', '63.1', '63.2', '65.0', '70a', '70f', '73.3', '75.1', '89.3', '105.1', '105.2']) assert.ok(!nodes[id].moved, `${id} stays`);
  assert.ok(byId['126'].pre.includes('115'), '126-3 waits for the last step of 115');
  for (const id of ['116.5', '117.8', '120.4', '121.3', '122.3', '115.13', '126.2']) assert.ok(nodes['76'].hard.includes(id), `76 waits for ${id}`);
  assert.ok(!nodes['76'].hard.includes('126.3'), '76 does not wait for 126.3');
  assert.ok(nodes['121.4'].partial.includes('76'), '121.4 waits for 76 only for the related evidence');
  // 起步时 115～126 等待 113-8，一旦 113-8 合入全部 12 个专项原型立即可领
  const D = apply(snapshot, {});
  for (const b of Object.keys(steps)) assert.equal(D.state[b], 'wait', `${b} waits for 113.8`);
  const DAfter113 = apply(snapshot, { '113-8': '已合入' });
  for (const b of Object.keys(steps)) assert.equal(DAfter113.batches.find(x => x.id === b).ready.map(i => i.id).join(), '1', `${b}-1 ready immediately after 113-8`);
});

test('decision 74 + decision 85 prompt governance 127: 127-1 waits on 110.1 contract, 127-4 starts after 113.8, 104-1/114-1/126-3 depend on frozen contracts', () => {
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  assert.equal(byId['127'].items.length, 5);
  for (const id of ['127.1', '127.4']) assert.ok(nodes[id].hard.includes('113.8'), `${id} waits for 113.8`);
  assert.ok(nodes['127.1'].hard.includes('110.1') && nodes['127.1'].hard.includes('110.2'));
  assert.deepEqual(nodes['127.2'].hard, ['127.1']);
  assert.deepEqual(nodes['127.3'].hard, ['127.2']);
  assert.deepEqual(nodes['127.5'].hard, ['127.1', '127.2', '127.3', '127.4', '91.0c', '111.3b']);
  assert.ok(nodes['114.1'].hard.includes('127.1'), '114.1 waits for 127.1 frozen prompt contract');
  assert.ok(nodes['126.3'].hard.includes('127.4'));
  for (const b of ['104', '114', '126']) assert.ok(!byId[b].pre.includes('127') && byId[b].soft.some(s => s.id === '127' && s.k === 'p'), `${b} waits for one step of 127`);
  assert.equal(apply(snapshot, {}).state['127'], 'wait', '127 waits for 113');
});

test('moved or merged-away batches and items show as 无需处理 (green) and missing board rows for them are not counted as mismatches', () => {
  const D = apply(snapshot);
  for (const b of ['23', '48', '64', '71', '77', '43', '85']) assert.equal(D.state[b], 'skip', `${b} needs no work`);
  const b62 = D.batches.find(b => b.id === '62');
  assert.notEqual(D.state['62'], 'skip', '62 still has its own work');
  assert.equal(b62.items.find(i => i.anchor === 'batch-62-item-3').s, '无需处理');
  for (const b of D.batches) for (const i of b.items) if (i.moved) assert.ok(i.s === '无需处理' || i.s === '已合入', `${b.id}-${i.id} moved item status`);
  // 认领板删掉了移走项的行：只缺这些行不算对不上
  const rows = snapshot.batches.flatMap(b => b.items.filter(i => !i.moved).map(i => boardRow(b.id, i, '待认领')));
  assert.equal(read(snapshot, rows.join('\n')).off, 0);
  assert.ok(template.includes("skip:'无需处理'"));
});

test('finished and no-action batches sink to the bottom of each graph column, so open batches like 114 are not buried', () => {
  const layoutCode = template.slice(template.indexOf('function layout(stage){'), template.indexOf('const cards={};'));
  const { cols, state } = runInNewContext(
    `${algorithm}\napplyBoard(D.board);const up={},down={};D.batches.forEach(b=>{up[b.id]=new Set(b.pre);down[b.id]=down[b.id]||new Set()});D.batches.forEach(b=>b.pre.forEach(p=>down[p].add(b.id)));\n${layoutCode}\n({cols:STAGES.map(([s])=>layout(s)),state:D.state});`,
    { D: structuredClone(snapshot) }
  );
  const fin = id => state[id] === 'done' || state[id] === 'skip';
  for (const stage of cols) for (const col of stage) {
    const first = col.findIndex(fin);
    if (first >= 0) assert.ok(col.slice(first).every(fin), `unfinished batch below a finished one in column ${col.join(',')}`);
  }
  const col114 = cols.flat().find(c => c.includes('114'));
  assert.ok(col114.indexOf('114') < col114.findIndex(fin) || col114.findIndex(fin) < 0, '114 sits above the green cards in its column');
});

test('dependency review 11-30: module lines wait for 63 only where their items do, M1 waits for every stage-2 batch, and REL-5 sits with the release batches', () => {
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  for (let n = 115; n <= 126; n++) {
    assert.ok(!nodes[`${n}.1`].hard.concat(nodes[`${n}.1`].partial).some(h => h.startsWith('63.')), `${n}-1 does not wait for 63`);
  }
  for (const [id, need] of [['115.15', '63.2'], ['118.7', '63.2'], ['126.3', '63.2'], ['115.13', '63.2'], ['121.4', '63.2'], ['117.7', '63.1'], ['122.3', '63.1']]) {
    assert.ok(nodes[id].hard.includes(need), `${id} waits for ${need}`);
  }
  // 阶段 2 的消费步现需 62-4A/B，但阶段 3 的评测收口仍不挡 57。
  const seen = new Set(); const stack = [...nodes['57'].hard];
  while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); stack.push(...nodes[x].hard); }
  assert.ok(seen.has('62.4a') && seen.has('62.4b'));
  assert.ok(![...seen].some(x => /^63\./.test(x)), '57 does not wait for stage-3 evaluation');
  for (const k of ['104.2', '105.2', '91.4', '91B.4', '127.5']) assert.ok(nodes['57'].hard.includes(k), `57 waits for ${k}`);
  assert.ok(nodes['62.0'].hard.includes('113.8') && nodes['62.0'].hard.includes('91.2') && !nodes['62.0'].hard.includes('91B.1'), '62.0 waits on 113.8 + 91.2 (NOT 91B.1 UI)');
  assert.deepEqual(nodes['89.3'].hard, ['70f', '117.9', '114.8', '63.2', ...U66]);
  assert.equal(byId['REL-5'].stage, 'S');
});

// 全部其余工作都合入后，验证点名的前置能实际放行或阻塞某个交付项。
function readyAmong(...pending) {
  const statuses = Object.fromEntries(snapshot.batches.flatMap(b =>
    b.items.map(i => [`${b.id}-${i.id}`, '已合入'])));
  for (const id of pending) statuses[id] = '待认领';
  const D = apply(snapshot, statuses);
  return D.batches.flatMap(b => b.ready.map(i => `${b.id}-${i.id}`)).sort();
}

test('图-01/02 pipeline, agent-host 62 spine, 91B wave-end gate and terminal acceptance release the right items (Decision 86)', () => {
  const batch = id => snapshot.batches.find(b => b.id === id);
  for (const [b, id, track] of [['62', '4a', 'C2'], ['62', '4b', 'C2'], ['91B', '0', 'D'], ['115', '2a', 'B'], ['117', '10', 'A']]) {
    const i = batch(b).items.find(i => i.id === id);
    assert.equal(i.anchor, `batch-${b.toLowerCase()}-item-${id}`);
    assert.equal(i.track, track);
    assert.deepEqual(batch(b).nodes.find(n => n.id === `${b}.${id}`).items, [batch(b).items.indexOf(i)]);
  }
  assert.deepEqual(readyAmong('91B-0', '91B-1', '91B-2', '91B-3', '91B-4'), ['91B-0']);
  // 决定 86：91B-1/2/3 三路并行（19 插件单插件小 PR），91B-4 作为波尾门禁等 91B-1/2/3 与 91-4，62-0 不被 91B-1 阻塞
  assert.deepEqual(readyAmong('91B-1', '91B-2', '91B-3', '91B-4', '62-0'), ['62-0', '91B-1', '91B-2', '91B-3']);
  // 决定 86：62-4A -> 62-4B-1 在 agent-host 单主人线顺序推进，62-4B-2 等 62-4B-1 + 63-1，62-2 与 62-4A 正交并行
  assert.deepEqual(readyAmong('62-4a', '62-4b', '62-4b-2', '65-0', '116-1'), ['116-1', '62-4a']);
  assert.deepEqual(readyAmong('62-4b-2', '63-1'), ['63-1']);
  assert.match(batch('65').items.find(i => i.id === '0').prereq, /决定 78.*62-4A、62-4B/);
  assert.deepEqual(readyAmong('62-2', '62-4a', '62-4b'), ['62-2', '62-4a']);
  assert.deepEqual(readyAmong('62-4a', '62-4b', '118-1', '119-1', '121-1', '124-1', '125-1'),
    ['118-1', '119-1', '121-1', '124-1', '125-1', '62-4a']);
  assert.deepEqual(readyAmong('62-4a', '118-2', '119-2', '121-2', '124-3', '125-4'),
    ['118-2', '119-2', '121-2', '62-4a']);
  assert.deepEqual(readyAmong('115-2a', '115-3'), ['115-2a']);
  assert.deepEqual(readyAmong('117-9', '117-10', '126-3'), ['117-10']);
  assert.deepEqual(readyAmong('117-9', '126-3'), ['117-9']);
  assert.ok(batch('126').pre.includes('117'));
  assert.ok(batch('118').soft.some(s => s.id === '62' && s.k === 'p'));
  assert.ok(!batch('118').pre.includes('62'));
});

test('图-02 Coding single-owner hub + independent git/sessions lanes, skill evaluation and prompt consumers use Decision 86 prerequisites', () => {
  const node = id => snapshot.batches.flatMap(b => b.nodes).find(n => n.id === id);
  assert.deepEqual(node('115.2').hard, ['115.1', '65.0', '105.1', '127.2', '127.3']);
  assert.deepEqual(node('115.4').hard, ['115.3', '91B.0', '112.1']);
  assert.deepEqual(node('115.5').hard, ['115.4', '116.4', '70a']);
  assert.deepEqual(node('115.7').hard, ['115.5', '62.4a', '120.3', '121.2', '122.2']);
  assert.deepEqual(node('115.9').hard, ['115.1', '124.2']);
  assert.deepEqual(node('115.10').hard, ['115.8']);
  assert.deepEqual(node('115.11').hard, ['115.10']);
  assert.deepEqual(node('115.12').hard, ['115.6', '117.10', '117.4']);
  assert.deepEqual(node('115.13').hard, ['115.4', '115.5', '115.8', '115.9', '115.10', '115.11', '115.12', '63.2']);
  assert.deepEqual(readyAmong('115-13', '89-3'), ['115-13', '89-3']);
  assert.deepEqual(readyAmong('63-2', '115-13', '89-3'), ['63-2']);
  assert.deepEqual(node('116.1').hard, ['113.8']);
  assert.deepEqual(node('123.1').hard, ['113.8']);
  assert.ok(node('REL-4.1').hard.includes('90') && !node('REL-4.2').hard.includes('90'));
});

test('图-03 a reused number cannot inherit another delivery’s merge, owner or PR; stale wait lists do not replace roadmap inputs', () => {
  const b = snapshot.batches.find(b => b.id === '115');
  const fork = b.items.find(i => i.id === '5'), benchmark = b.items.find(i => i.id === '13');
  const wrong = boardRow('115', { ...fork, t: '旧的外部会话交接' }, '已合入', 'Codex-旧-本机', '#999', '（原 `60-1`）');
  const stale = boardRow('115', benchmark, '待认领（等 `115-12`、`114-2`、`117-5`、`70-10`；已备样本）');
  const live = read(snapshot, [wrong, stale].join('\n')).D.batches.find(b => b.id === '115');
  const old = live.items.find(i => i.id === '5'), current = live.items.find(i => i.id === '13');
  assert.equal(old.boardMissing, true);
  assert.equal(old.s, '');
  assert.equal(old.who, '');
  assert.equal(old.prs.length, 0);
  assert.equal(current.prereq, '115-8、115-9、115-11、115-12、63-2');
  assert.equal(current.note, '已备样本');
  const oldBoard = { ...snapshot, board: wrong, claimers: { '115-1': 'former-owner' } };
  const confirmed = read(oldBoard, boardRow('115', fork, '实施中', 'Codex（本机）', '#1000', '（原 `84-A`）')).D;
  const revised = confirmed.batches.find(b => b.id === '115').items.find(i => i.id === '5');
  assert.equal(revised.s, '实施中');
  assert.equal(revised.login, '');
});

test('decision 80 + decision 86 spatial transfer 128: aligns cleanly on 91B-1 -> 128-1 -> 128-2 -> 128-3 without blocking 57 or 114～126 step 1', () => {
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));
  const b128 = byId['128'];
  assert.ok(b128, 'missing batch 128');
  assert.equal(b128.stage, '3');
  assert.deepEqual(b128.items.map(i => i.id), ['1', '2', '3']);
  assert.deepEqual(nodes['128.1'].hard, ['91B.1']);
  assert.deepEqual(nodes['128.2'].hard, ['128.1']);
  assert.deepEqual(nodes['128.3'].hard, ['128.2', '62.1']);
  for (const id of ['128.1', '128.2', '128.3']) {
    assert.ok(nodes['90'].hard.includes(id), `FINAL (90) missing ${id}`);
    assert.ok(!nodes['57'].hard.includes(id), `M1 (57) should not wait for ${id}`);
  }
  assert.ok(b128.soft.some(s => s.id === '91B' && s.k === 'p'), '128 waits for 91B-1 (partial)');
  assert.ok(b128.soft.some(s => s.id === '62' && s.k === 'p'), '128 waits for 62-1A (partial)');
  assert.ok(!b128.pre.includes('91B') && !b128.pre.includes('62'));
  assert.ok(b128.cond.some(c => c.startsWith('决定 80 · ') && c.length > 20), `missing Decision 80 tooltip in batch 128: ${JSON.stringify(b128.cond)}`);
  assert.deepEqual(readyAmong('91B-1', '128-1', '128-2', '128-3'), ['91B-1']);
  assert.deepEqual(readyAmong('128-1', '128-2', '128-3', '62-1'), ['128-1', '62-1']);
  assert.deepEqual(readyAmong('128-2', '128-3', '62-1'), ['128-2', '62-1']);
  assert.deepEqual(readyAmong('128-3', '62-1'), ['62-1']);
  assert.deepEqual(readyAmong('128-3'), ['128-3']);
});

test('decision 82 + #2519 + decision 84 + decision 86: anti-rework fixes, real-code DAG, sub-nodes, tooltips, and zero cycles', () => {
  const byId = Object.fromEntries(snapshot.batches.map(b => [b.id, b]));
  const nodes = Object.fromEntries(snapshot.batches.flatMap(b => b.nodes.map(n => [n.id, n])));

  // PR #2519 (SDK-06): REL-1-5 present and non-blocking for REL-5
  assert.equal(byId['REL-1'].items.length, 5);
  assert.ok(nodes['REL-1.5'] && !nodes['REL-5'].hard.includes('REL-1.5'));

  // Decision 82 + 86: REL-2 split (REL-2-PREP -> REL-2-FINAL), REL-4-C/D, and dropped waits
  assert.equal(byId['REL-2'].items.length, 2);
  assert.ok(nodes['REL-2.3'].hard.includes('113.8') && !nodes['REL-2.3'].hard.includes('120.2'), 'REL-2-PREP starts early after 113.8');
  assert.ok(nodes['REL-2.1'].hard.includes('REL-2.3') && nodes['REL-2.1'].hard.includes('120.2') && nodes['REL-2.1'].hard.includes('119.6'), 'REL-2-FINAL follows REL-2-PREP + 120.2 + 119.6');
  assert.equal(byId['REL-4'].items.length, 4);
  assert.equal(nodes['SRV-8.1'].moved, 1);
  assert.deepEqual(nodes['SRV-8.1'].hard, []);
  for (const id of ['REL-4.1', 'REL-4.2', '90']) assert.ok(nodes['REL-4.3'].hard.includes(id), `REL-4.3 waits for ${id}`);
  for (const id of ['REL-2.1', 'REL-2.3', 'REL-4.2', 'REL-4.3', '125.3', 'REL-1.1']) assert.ok(nodes['REL-4.4'].hard.includes(id), `REL-4.4 waits for ${id}`);
  assert.ok(nodes['REL-5'].hard.includes('REL-4.3') && nodes['REL-5'].hard.includes('REL-4.4'));
  assert.ok(nodes['125.3'].hard.includes('125.1') && !nodes['125.3'].hard.includes('125.2'));
  for (const dropped of ['115.4', '115.7', '115.8', '115.9']) assert.ok(!nodes['76'].hard.includes(dropped), `76 dropped ${dropped}`);
  assert.ok(nodes['76'].hard.includes('115.13'));

  // Decision 84 + Decision 86: contract-decoupled & real-dep edges & zero cycles
  assert.ok(nodes['127.1'].hard.includes('110.1') && nodes['127.1'].hard.includes('110.2') && nodes['127.1'].hard.includes('113.8'));
  assert.ok(nodes['91B.0'].hard.includes('127.1') && nodes['91B.0'].hard.includes('111.1'), '91B.0 waits for 127.1 and 111.1');
  assert.ok(nodes['91.2'].hard.includes('127.3') && nodes['91.2'].hard.includes('111.1'), '91.2 waits for 127.3 and 111.1');
  assert.ok(nodes['127.5'].hard.includes('91.0c') && nodes['127.5'].hard.includes('111.3b'), '127.5 waits for 91.0c and 111.3b');
  assert.ok(nodes['104.2'].hard.includes('127.4'), '104.2 waits for 127.4');
  assert.ok(nodes['63.1'].hard.includes('62.1'), '63.1 waits for 62.1');
  assert.ok(nodes['65.0'].hard.includes('62.1') && nodes['65.0'].hard.includes('62.0'), '65.0 waits for 62.0 + 62.1');
  assert.ok(!nodes['125.4'].hard.includes('117.4') && !nodes['125.4'].hard.includes('125.3'), '125.4 decoupled from 117.4 and 125.3 (no self-cycle)');
  assert.ok(!nodes['121.2'].hard.includes('117.2'), '121.2 decoupled from 117.2');
  assert.ok(nodes['119.3'].hard.includes('127.3') && nodes['119.3'].hard.includes('62.4a'), '119.3 waits for 127.3 and 62.4a');
  assert.ok(nodes['123.5'].hard.includes('123.3') && nodes['123.5'].hard.includes('125.2') && nodes['123.5'].hard.includes('119.5'), '123.5 restores 123.3, 125.2 and 119.5');
  assert.ok(nodes['116.4'].hard.includes('62.4b') && nodes['116.4'].hard.includes('115.6'), '116.4 waits for 62.4b and 115.6');
  assert.ok(nodes['REL-3.1'].hard.includes('113.6') && nodes['REL-3.1'].hard.includes('70a') && !nodes['REL-3.1'].hard.some(h => h.startsWith('111.')), 'REL-3.1 starts early after 70a + 113.6');
  assert.ok(nodes['REL-4.2'].hard.includes('73.3'), 'REL-4.2 waits for 73.3');
  assert.ok(nodes['SRV-8.2'].hard.includes('REL-4.2') && nodes['SRV-8.2'].hard.includes('73.3'), 'SRV-8.2 completes home-backup.ts spine');
  assert.ok(nodes['SRV-1'].hard.includes('REL-4.3'), 'SRV-1 waits for REL-4.3');

  // Batch-level partial edges for 91 <-> 127, 91B <-> 111, 123 <-> 124 (zero batch cycles)
  assert.ok(!byId['91'].pre.includes('127') && byId['91'].soft.some(s => s.id === '127' && s.k === 'p'));
  assert.ok(!byId['127'].pre.includes('91') && byId['127'].soft.some(s => s.id === '91' && s.k === 'p'));
  assert.ok(!byId['91B'].pre.includes('111') && byId['91B'].soft.some(s => s.id === '111' && s.k === 'p'));
  assert.ok(!byId['111'].pre.includes('91B') && byId['111'].soft.some(s => s.id === '91B' && s.k === 'p'));
  assert.ok(!byId['123'].pre.includes('124') && byId['123'].soft.some(s => s.id === '124' && s.k === 'p'));
  assert.ok(!byId['124'].pre.includes('123') && byId['124'].soft.some(s => s.id === '123' && s.k === 'p'));

  // Decision 82, 84, 85 & 86 tooltips parsed cleanly
  assert.ok(byId['REL-4'].cond.some(c => c.startsWith('决定 82 · ') && c.length > 20), `missing Decision 82 tooltip in REL-4: ${JSON.stringify(byId['REL-4'].cond)}`);
  assert.ok(byId['127'].cond.some(c => c.startsWith('决定 85 · ') && c.length > 20), `missing Decision 85 tooltip in 127: ${JSON.stringify(byId['127'].cond)}`);
  assert.ok(byId['115'].cond.some(c => c.startsWith('决定 85 · ') && c.length > 20), `missing Decision 85 tooltip in 115: ${JSON.stringify(byId['115'].cond)}`);
  for (const bid of ['62', '91B', '111', '114', '115', '121', '123', '124', '125', '127', 'SRV-4', 'SRV-6', 'SRV-7']) {
    assert.ok(byId[bid].cond.some(c => c.startsWith('决定 86 · ') && c.length > 20), `missing Decision 86 tooltip in ${bid}: ${JSON.stringify(byId[bid].cond)}`);
  }

  // Decision 86 file-collision fixes, restored specialist deps & SRV sub-node unlocks
  assert.ok(nodes['62.4b'].hard.includes('62.4a') && nodes['62.4b-2'].hard.includes('62.4b') && nodes['62.4b-2'].hard.includes('63.1'),
    '62.4a -> 62.4b (62-4B-1) -> 62.4b-2 (62-4B-2 after 63.1)');
  assert.ok(nodes['73.3'].hard.includes('62.1'), '73.3 waits for 62.1 on home-backup.ts spine');
  assert.ok(nodes['104.1'].hard.includes('91.2'), '104.1 waits for 91.2 on prologue-stream.ts spine');
  assert.ok(nodes['122.2'].hard.includes('125.3') && nodes['121.2'].hard.includes('122.2') && nodes['121.3'].hard.includes('121.2'),
    'shell card stack spine: 125.3 -> 122.2 -> 121.2 -> 121.3');
  assert.ok(nodes['117.2'].hard.includes('121.2') && nodes['117.4'].hard.includes('117.2') && nodes['117.4'].hard.includes('125.4'),
    'assistant/* spine: 121.2 -> 117.2 -> 117.4 (after 125.4)');
  assert.ok(nodes['118.2'].hard.includes('117.2') && nodes['118.5'].hard.includes('117.4') && nodes['118.5'].hard.includes('125.4'),
    '118 restores 117.2, 117.4, 125.4');
  assert.ok(nodes['119.6'].hard.includes('57') && nodes['119.6'].hard.includes('119.5') && nodes['119.6'].hard.includes('120.2') && nodes['119.6'].hard.includes('125.3'),
    '119.6 restores 57 + 119.5 + LANE-DESKTOP');
  assert.ok(nodes['119.7'].hard.includes('115.5') && nodes['119.7'].hard.includes('125.4'), '119.7 restores 115.5 + 125.4');
  assert.ok(nodes['124.5'].hard.includes('119.5'), '124.5 restores 119.5 materials.extract');
  assert.ok(!nodes['124.3'].hard.includes('125.4') && nodes['124.3'].partial.includes('125.4'),
    '124.3 keeps 125.4 partial so 124-3b/123-4 are not falsely blocked');
  assert.ok(nodes['124.2'].partial.includes('124.3') && nodes['124.6'].hard.includes('125.4') && nodes['124.6'].hard.includes('123.5'),
    '124-2(feed) partial on 124.3, 124.6 joins feed/ + 123.5');
  assert.ok(nodes['SRV-3.1'].hard.includes('SRV-2.1') && !nodes['SRV-3.1'].hard.includes('SRV-2.3'),
    'SRV-3-A stacks directly on SRV-2-A');
  assert.ok(nodes['SRV-4.1'].hard.includes('SRV-1') && nodes['SRV-4.2'].hard.includes('SRV-1') && !nodes['SRV-4.1'].hard.includes('SRV-3.1'),
    'SRV-4-1/4-2 unlock immediately after SRV-1');
  assert.ok(nodes['SRV-5.1'].hard.includes('SRV-2.1') && !nodes['SRV-5.1'].hard.includes('SRV-3.1') && nodes['SRV-5.1'].partial.includes('SRV-3.1'),
    'SRV-5-A per-plugin PRs start on SRV-2-A while project-copy/trash partially waits on SRV-3-A');
  assert.ok(nodes['SRV-6.1'].hard.includes('SRV-3.1') && !nodes['SRV-6.1'].hard.includes('SRV-3.2') && !nodes['SRV-6.1'].hard.includes('SRV-5.1'),
    'SRV-6-A runs parallel with SRV-3-B and SRV-5-A after SRV-3-A');
  assert.ok(nodes['SRV-7.1'].hard.includes('SRV-4.2') && nodes['SRV-7.1'].hard.includes('SRV-6.1') && !nodes['SRV-7.1'].hard.includes('SRV-6.2') && !nodes['SRV-7.1'].hard.includes('SRV-6.3'),
    'SRV-7-A/B runs 100% parallel with SRV-6-B/C after SRV-4-2 + SRV-6-A');
  assert.deepEqual(readyAmong('SRV-6-2', 'SRV-6-3', 'SRV-7-1', 'SRV-7-2'), ['SRV-6-2', 'SRV-7-1']);
  for (const b of snapshot.batches) {
    for (const c of b.cond) {
      assert.ok(!c.includes('同泳道高内聚单 PR'), `stale Decision 85 mega-lane wording in ${b.id}: ${c}`);
      if (!c.startsWith('决定 ')) {
        assert.ok(!c.includes('星型单向版本化推送'), `stale pre-Decision-72 star-push note in ${b.id}: ${c}`);
        assert.ok(!c.includes('Keyed DOM Patch'), `stale Keyed DOM Patch note in ${b.id}: ${c}`);
      }
    }
  }
});
