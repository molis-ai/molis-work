const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const html = readFileSync(process.env.PANORAMA_HTML, 'utf8');
const snapshot = JSON.parse(html.match(/const D=(.*);\nconst STAGES=/)[1]);
const template = readFileSync(join(__dirname, 'template.html'), 'utf8');
function section(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
}
const statusScript = section(html, 'const STAGES=', 'const el=');
function project(data) {
  const D = structuredClone(data);
  runInNewContext(statusScript, { D }, { timeout: 1000 });
  return D;
}

test('the published graph covers each delivery once in the source index, references existing nodes and has no hard cycles', () => {
  assert.equal(statusScript, section(template, 'const STAGES=', 'const el='));
  const nodes = new Map();
  const anchors = new Set();
  for (const batch of snapshot.batches) {
    const covered = new Set();
    for (const node of batch.nodes) {
      assert.ok(!nodes.has(node.id), node.id);
      nodes.set(node.id, node);
      assert.ok(node.items.length, node.id);
      for (const i of node.items) {
        assert.ok(batch.items[i], node.id);
        covered.add(i);
      }
    }
    assert.equal(covered.size, batch.items.length, batch.id);
    for (const item of batch.items) {
      assert.ok(!anchors.has(item.anchor), item.anchor);
      anchors.add(item.anchor);
    }
  }
  assert.deepEqual(new Set(Object.keys(snapshot.progress)), anchors);
  const visited = new Set();
  function visit(id, stack) {
    assert.ok(nodes.has(id), 'Missing prerequisite ' + id);
    assert.ok(!stack.has(id), 'Hard prerequisite cycle at ' + id);
    if (visited.has(id)) return;
    stack.add(id);
    const node = nodes.get(id);
    for (const parent of node.hard) visit(parent, stack);
    for (const parent of node.partial) assert.ok(nodes.has(parent), parent);
    stack.delete(id);
    visited.add(id);
  }
  for (const id of nodes.keys()) visit(id, new Set());
  const batchMap = new Map(snapshot.batches.map(batch => [batch.id, batch]));
  const checked = new Set();
  function visitBatch(id, stack) {
    assert.ok(batchMap.has(id) && !stack.has(id), 'Invalid batch prerequisite ' + id);
    if (checked.has(id)) return;
    stack.add(id);
    for (const parent of batchMap.get(id).pre) visitBatch(parent, stack);
    stack.delete(id);
    checked.add(id);
  }
  for (const id of batchMap.keys()) visitBatch(id, new Set());
});

function batch(id, hard = [], partial = []) {
  return { id, pre: [], stage: '0', items: [{ anchor: 'item-' + id, id: '1', t: id }],
    nodes: [{ id, hard, partial, items: [0] }] };
}

test('a paused delivery stays visible without a claim, an occupied track or permission to start', () => {
  const b = batch('01');
  Object.assign(b.items[0], { occ: true, mainTracks: ['E'] });
  const data = { state: {}, batches: [b], progress: { 'item-01': { s: '暂停' } } };
  const paused = project(data);
  assert.equal(paused.state['01'], 'pause');
  assert.equal(paused.batches[0].ready.length, 0);
  assert.equal(paused.batches[0].claimed.length, 0);
  assert.equal(Object.keys(paused.activeTracks).length, 0);

  data.progress['item-01'] = { s: '实施中', who: 'developer' };
  const active = project(data);
  assert.equal(active.state['01'], 'doing');
  assert.equal(active.batches[0].claimed[0].who, 'developer');
  assert.ok(Object.values(active.activeTracks).some(ids => ids.has('01')));
});

test('whole-item dependencies wait for a verified merge or move; uncertainty cannot unlock work', () => {
  const data = {
    state: {}, progress: {}, batches: [batch('01'), batch('02', ['01']), batch('03', [], ['01']),
      batch('04'), batch('05'), batch('06', ['05']), batch('07', ['04'])],
  };
  for (const id of ['02', '03', '04', '06', '07']) data.progress['item-' + id] = { s: '待认领' };
  data.batches[3].nodes[0].dependencyReview = '先核对批次文件里的外部条件';
  data.batches[4].nodes[0].moved = 1;
  const D = project(data);
  assert.equal(D.state['01'], 'unknown');
  assert.equal(D.state['02'], 'wait');
  assert.equal(D.state['03'], 'open');
  assert.equal(D.batches[2].remainingParts.join(), '01');
  assert.equal(D.state['04'], 'unknown');
  assert.equal(D.state['05'], 'skip');
  assert.equal(D.state['06'], 'open');
  assert.equal(D.state['07'], 'wait');
  data.progress['item-01'] = { s: '待评审', prs: ['1001'], who: 'developer' };
  assert.equal(project(data).state['02'], 'wait');
  data.progress['item-01'].s = '已合入';
  assert.equal(project(data).state['02'], 'open');
  assert.equal(project(data).batches[2].remainingParts.length, 0);
});

test('a reviewed external prerequisite only clears its own gate', () => {
  const data = { state: {}, progress: {}, batches: [batch('01'), batch('02', ['01']), batch('03', ['02'])] };
  for (const b of data.batches) data.progress[b.items[0].anchor] = { s: '待认领' };
  const item = data.batches[1].items[0];
  for (const status of ['待合入', '待核实', '已合入']) {
    item.externalPrereqs = [{ contract: 'W0-P', status }];
    assert.equal(project(data).state['02'], 'wait');
  }
  data.progress['item-01'].s = '已合入';
  for (const status of ['待核实', '待合入']) {
    item.externalPrereqs[0].status = status;
    assert.equal(project(data).state['02'], 'wait');
    assert.equal(project(data).batches[1].ready.length, 0);
  }
  item.externalPrereqs[0].status = '已合入';
  assert.equal(project(data).state['02'], 'open');
  assert.equal(project(data).state['03'], 'wait');
  data.batches[1].nodes[0].dependencyReview = '路线书另有变动';
  assert.notEqual(project(data).state['02'], 'open');
});

test('a task preparation handoff and the onboarding base are both required', () => {
  const data = { state: {}, progress: {}, batches: [
    batch('118.2'), batch('118.4', ['118.2']), batch('119.2'),
  ] };
  for (const b of data.batches) data.progress[b.items[0].anchor] = { s: '待认领' };
  const receipt = { contract: '任务准备声明', status: '待交接' };
  data.batches[1].items[0].externalPrereqs = [receipt];
  for (const base of ['待认领', '已合入']) {
    data.progress['item-118.2'].s = base;
    for (const handoff of ['待交接', '已交接']) {
      receipt.status = handoff;
      const claimable = base === '已合入' && handoff === '已交接';
      assert.equal(project(data).state['118.4'], claimable ? 'open' : 'wait');
    }
  }
});

test('the detail view separates waivers, limited approvals and pending owner actions from the original requests', () => {
  const el = (tag, className, text) => ({
    tag, className, text, children: [], append(...children) { this.children.push(...children); },
  });
  const render = runInNewContext(section(html, 'function renderOwnerAction(', 'function renderDetail(') + 'renderOwnerAction', { el });
  for (const [id, label, source] of [
    ['09', '本人验收已豁免', 'batches/09.md#batch-09-closing-check'],
    ['113', '已批准', 'decisions.md#decision-70'],
    ['90', '待负责人处理', 'batches/90.md#batch-90'],
  ]) {
    const batch = snapshot.batches.find(row => row.id === id);
    const box = el('div');
    render(box,batch);
    const [current, history] = box.children;
    assert.equal(current.children[0].text, label);
    assert.equal(current.className.includes('warn'), id === '90');
    assert.ok(current.children.at(-1).href.endsWith('/' + source));
    assert.equal(history.tag, 'details');
    assert.ok(batch.historicalAsk);
    assert.equal(history.children[1].text, batch.historicalAsk);
    const unreviewed = el('div');
    render(unreviewed, { historicalAsk: batch.historicalAsk });
    assert.deepEqual(unreviewed.children.map(child => child.tag), ['details']);
  }
});

test('56-3 is implementation work without a reserved track', () => {
  const delivery = snapshot.batches.find(batch => batch.id === '56').items.find(item => item.anchor === 'batch-56-item-3');
  assert.equal(delivery.kind, '实现');
  assert.equal(delivery.occ, false);
  assert.deepEqual(delivery.mainTracks, []);
});

test('the board renders one vertical stack per dependency level', () => {
  const batches = [
    { id: '01', stage: '1', pre: [] },
    { id: '02', stage: '1', pre: [] },
    { id: '03', stage: '1', pre: ['01', '02'] },
    { id: '04', stage: '1', pre: ['03'] },
    { id: '05', stage: '2', pre: ['04'] },
    { id: '06', stage: '2', pre: [] },
  ];
  const stages = [];
  const element = () => ({
    children: [], dataset: {}, setAttribute() {},
    append(...children) { this.children.push(...children); },
  });
  const graph = section(html, 'const up={},down={};', 'const cards={};');
  const render = section(html, 'STAGES.forEach(([s,name,sub])=>{', "$('foot').textContent");
  runInNewContext(graph+'\n'+render, {
    D: { batches, final: '06' }, byId: Object.fromEntries(batches.map(b => [b.id, b])),
    stateOf: id => id === '01' ? 'done' : 'wait',
    STAGES: [['1', '阶段 1', ''], ['2', '阶段 2', '']],
    el: element, buildCard: id => id, $: () => ({ append: stage => stages.push(stage) }),
  });
  const stacks = stages.map(stage => stage.children[1].children.map(column => column.children));
  assert.deepEqual(stacks, [[['02', '01'], ['03'], ['04']], [['05', '06']]]);
});

test('stage and topic layouts both place every batch once in its assigned stage', () => {
  const all = section(html, 'const up={},down={};', 'const cards={};');
  const result = runInNewContext(statusScript+'\n'+all+'\nSTAGES.flatMap(([stage])=>layout(stage).flat());',
    { D: structuredClone(snapshot) }, { timeout: 1500 });
  assert.deepEqual([...result].sort(), snapshot.batches.map(batch => batch.id).sort());
  for (const [stage, topics] of Object.entries(snapshot.topics)) {
    const ids = topics.flatMap(topic => topic.ids);
    const expected = snapshot.batches.filter(batch => batch.stage === stage).map(batch => batch.id);
    assert.deepEqual(ids.sort(), expected.sort(), stage);
    assert.equal(new Set(topics.map(topic => topic.title)).size, topics.length, stage);
    assert.ok(topics.every(topic => topic.title && topic.ids.length), stage);
  }
  for (const batch of snapshot.batches) {
    assert.ok(Object.hasOwn(snapshot.topics, batch.stage), batch.id);
  }
});

test('the public revision and all batch source links refer to the checkout used to generate the page', () => {
  assert.match(snapshot.revision, /^[a-f0-9]{40}$/);
  for (const batch of snapshot.batches) {
    assert.ok(batch.url.includes('/blob/' + snapshot.revision + '/'), batch.id);
  }
});

// Exercise the actual functions embedded in the site with changes to the same
// recorded delivery. A partial result only clears explicitly named slices.
const orderScript = section(html, 'function deliveryPlan(', 'function goalControl(');
function plan(data) {
  const D = structuredClone(data);
  const { rows, groups, itemGoal } = runInNewContext(statusScript + orderScript +
    '({ rows: deliveries, groups: orderPages.flatMap(p => p[3]), itemGoal })', { D }, { timeout: 1000 });
  return { rows, groups, itemGoal, at: id => rows.find(r => r.i.anchor === 'item-' + id) };
}

test('each delivery has exactly one destination, including grouped nodes and historical work', () => {
  const { rows, groups } = plan(snapshot);
  const expected = snapshot.batches.flatMap(b => b.items.map(i => i.anchor));
  assert.deepEqual(Array.from(rows, r => r.i.anchor).sort(), expected.sort());
  for (const r of rows) {
    assert.equal(groups.filter(g => g === r.group).length, 1, r.i.anchor);
    assert.equal(r.closed, ['merged', 'retired'].includes(r.group), r.i.anchor);
  }
});

test('a copied goal points at its own canonical row and current PR, never a sibling or historical task', () => {
  const b = batch('91');
  b.items[0].display = { code:'91-0c', title:'Feed' };
  b.items.push({anchor:'second', id:'2', t:'Git'});
  b.nodes.push({id:'91.2', items:[1], hard:[], partial:[]});
  const data = {state:{}, batches:[b], progress:{
    'item-91':{s:'待评审',openPrs:['14']}, second:{s:'待评审',openPrs:['15']},
  }};
  const {at, itemGoal} = plan(data);
  const goal = itemGoal(at('91'));
  assert.ok(goal.includes('91-0c') && goal.includes('91.md#item-91') && goal.includes('#14'));
  assert.ok(!goal.includes('#second') && !goal.includes('#15'));
  const record = goal.split('reference/delivery-status.json').at(1);
  assert.ok(record?.includes(b.items[0].anchor) && !record.includes(b.items[1].anchor));
  data.progress['item-91'] = {s:'已合入'};
  const after = plan(data);
  assert.equal(after.itemGoal(after.at('91')), '');
});

test('progress stays visible as a prerequisite changes and the batch is only partly complete', () => {
  const source = batch('201');
  const b = batch('202', ['201']);
  b.items.push({anchor:'other', id:'2', t:'finished delivery'});
  b.nodes.push({id:'202.2',items:[1],hard:[],partial:[]});
  const progress = {'item-201':{s:'待认领'},'item-202':{s:'部分合入',prs:['42'],note:'只差联调'},
    other:{s:'已合入',prs:['41']}};
  const data = {state:{},batches:[source,b],progress};
  const before = plan(data).at('202');
  assert.equal(before.i.progressText, progress['item-202'].s);
  assert.ok(before.i.condition.includes('201-1'));
  assert.equal(before.b.merged, 1);
  progress['item-201'].s='已合入';
  const ready = plan(data).at('202');
  assert.equal(ready.i.progressText, before.i.progressText);
  assert.equal(ready.group,'ready');
  assert.notEqual(ready.i.condition, before.i.condition);
  progress['item-202']={s:'已合入',prs:['42','43']};
  const done = plan(data).at('202');
  assert.equal(done.i.progressText, progress['item-202'].s);
  assert.equal(done.i.condition, '');
  assert.equal(done.b.merged, 2);
});

test('the next item waits for the correct slice, even when other parts of the batch are open', () => {
  const parent = batch('111');
  parent.items.push({anchor:'unrelated', id:'2', t:'another delivery'});
  parent.nodes.push({id:'111.2', items:[1], hard:[], partial:[]});
  const data = { state:{}, batches:[parent,batch('91',['111']),batch('57',['91']),batch('76',['91'])],
    progress:{'item-111':{s:'待评审'}, unrelated:{s:'待认领'}, 'item-91':{s:'部分合入'}} };
  const active = plan(data).at('91');
  assert.equal(active.group, 'next');
  assert.equal(active.wait.length, 1);
  assert.equal(active.wait[0].i.anchor, 'item-111');
  data.progress['item-111'].s = '部分合入';
  assert.equal(plan(data).at('91').group, 'personal');
  data.progress['item-111'].s = '已合入';
  assert.equal(plan(data).at('91').group, 'ready');
  data.batches[1].items[0].externalPrereqs = [{contract:'任务准备声明',status:'待交接'}];
  assert.equal(plan(data).at('91').group, 'personal');
  data.batches[1].items[0].externalPrereqs[0].status = '已交接';
  assert.equal(plan(data).at('91').group, 'ready');
  data.batches[1].nodes[0].dependencyReview = '核对剩余步骤';
  assert.equal(plan(data).at('91').group, 'check');
});

test('design, partial waits, release and service retain distinct start conditions', () => {
  const data = { state:{}, progress:{}, batches:[batch('115'),batch('56',[],['115']),
    batch('116',['56']),batch('76',['116']),batch('REL-1'),batch('SRV-1')] };
  for (const b of data.batches) data.progress[b.items[0].anchor] = {s:'待认领'};
  data.batches[0].items[0].kind = '定样设计';
  const { at } = plan(data);
  assert.equal(at('115').group,'design');
  assert.equal(at('56').group,'ready');
  assert.equal(at('56').part[0].b.id,'115');
  assert.equal(at('116').group,'proactive');
  assert.equal(at('REL-1').group,'release');
  assert.equal(at('SRV-1').group,'service');
});

test('only consumers of the verified parts advance, even during a follow-up PR', () => {
  const parent = batch('127.2'), slice = batch('127.3', ['127.2']), full = batch('128', ['127.2']);
  parent.items[0].display = {code:'127-2', aliases:['127-2a','127-2c']};
  slice.items[0].display = {code:'127-3', requires:{'127-2':['127-2a','127-2c']}};
  const record = {s:'部分合入',prs:['41'],note:'还差插件'};
  const data = {state:{}, batches:[parent,slice,full], progress:{
    'item-127.2':record, 'item-127.3':{s:'待认领'}, 'item-128':{s:'待认领'}
  }};
  assert.equal(plan(data).at('127.3').wait.length, 1);
  record.parts = ['127-2a'];
  const half = plan(data);
  assert.deepEqual([...half.at('127.3').waitLabels], ['127-2c']);
  assert.ok(half.itemGoal(half.at('127.3')).includes('#41'));
  const open = {s:'待评审',openPrs:['44'],prs:['41','43','44'],partialNote:record.note};
  Object.assign(record, open);
  record.parts.push('127-2c');
  const ready = plan(data);
  assert.equal(ready.at('127.2').i.progressText,'部分合入 · 待评审');
  assert.equal(ready.at('127.3').group,'ready');
  assert.equal(ready.at('127.3').b.pending,0);
  assert.equal(ready.at('128').wait.length,1);
  const goal = ready.itemGoal(ready.at('127.2'));
  for (const part of ['#41','#43','#44',record.note]) assert.ok(goal.includes(part), part);
  parent.nodes[0].dependencyReview = '重新核对适用范围';
  assert.equal(plan(data).at('127.3').wait.length,1);
  delete parent.nodes[0].dependencyReview;
  record.s='已合入';
  assert.equal(plan(data).at('128').group,'ready');
});

test('copied goals keep the full deliverable, handoff, source and every remaining prerequisite', () => {
  const upstream = Array.from({length:8}, (_,k)=>batch(String(201+k)));
  const b = batch('211', upstream.map(p=>p.id), ['209']);
  b.goal = '跨周跟进的目标';
  const item = b.items[0];
  const receipt = {contract:'接口',status:'待交接',summary:'联调确认',url:'https://example.com/contract'};
  Object.assign(item, {d:'第一行<br>最后一行', origin:'原场景', prereq:'开工条件', commonPrereq:'共同前置',
    display:{code:'211-1',verify:'隔离实操后交给下一项'}, externalPrereqs:[receipt]});
  const data = {state:{},batches:[...upstream,batch('209'),b],progress:{'item-211':{s:'待认领'}}};
  const {at,itemGoal} = plan(data);
  const goal = itemGoal(at('211'));
  for (const text of [b.goal, '第一行\n最后一行', item.origin, item.prereq, item.commonPrereq, item.display.verify,
    ...Object.values(receipt), ...upstream.map(p=>p.id+'-1'), '209-1']) assert.ok(goal.includes(text),text);
  for (const s of ['暂停','待核实']) {
    data.progress['item-211'].s=s;
    const blocked = plan(data);
    assert.ok(!blocked.itemGoal(blocked.at('211')).includes('prs'));
  }
});

test('parallel work can start, but the acceptance prompt still names the missing integration', () => {
  const data = structuredClone(snapshot);
  const pairs = [['117-6','116-3'],['117-7','116-4'],['117-9','116-4'],['120-3','62-4A'],['123-6','123-4']];
  const items = new Map(data.batches.flatMap(b=>b.items.map(i=>[i.display?.code, i])));
  for (const key of Object.keys(data.progress)) data.progress[key]={s:'已合入'};
  for (const code of pairs.flat()) data.progress[items.get(code).anchor]={s:'待认领'};
  const {rows,itemGoal} = plan(data);
  for (const [consumer,provider] of pairs) {
    const row = rows.find(r=>r.code===consumer);
    assert.ok(row.part.some(p=>p.code===provider), consumer);
    assert.ok(!row.wait.some(p=>p.code===provider), consumer);
    assert.ok(itemGoal(row).includes(provider), consumer);
  }
});

test('copied goals include Draft PR claim instructions and a copyable delivery receipt block', () => {
  const b = batch('91');
  b.items[0].display = { code: '91-3', title: '助理' };
  const data = { state: {}, batches: [b], progress: { 'item-91': { s: '待认领' } } };
  const { at, itemGoal } = plan(data);
  const goal = itemGoal(at('91'));
  assert.ok(goal.includes('--claim 91-3'));
  assert.ok(goal.includes('<!-- delivery'));
  assert.ok(goal.includes('item: 91-3'));
  assert.ok(goal.includes('pnpm roadmap:status 91-3'));
});

test('published status.json agrees with the embedded deliveryPlan projection for every delivery', () => {
  const statusPath = process.env.PANORAMA_STATUS_JSON;
  if (!statusPath) return;
  const statusJson = JSON.parse(readFileSync(statusPath, 'utf8'));
  const { rows } = plan(snapshot);
  assert.equal(statusJson.revision, snapshot.revision);
  assert.equal(Object.keys(statusJson.deliveries).length, rows.length);
  for (const r of rows) {
    const entry = statusJson.deliveries[r.code];
    assert.ok(entry, `missing ${r.code} in status.json`);
    assert.equal(entry.anchor, r.i.anchor, r.code);
    assert.equal(entry.status, r.i.s, r.code);
    assert.equal(entry.group, r.group, r.code);
    assert.equal(entry.condition, r.i.condition, r.code);
  }
});
