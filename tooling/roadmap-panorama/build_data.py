import collections
import json
import re
import sys
from pathlib import Path

G, R, OUT = map(Path, sys.argv[1:4])
sys.path.insert(0, str(G))
from data import N, L, M1_HARD, M1_PART, FINAL, M1, LATER_BATCHES, LATER_STEPS, MAP, MOVED, STAGE, STEP_BATCHES, DECISION_78_ORDER, STEP_COMMON
from roadmap import USES_COMMON, apply_step_common, assign_nodes, catalog, changed_sections, clean, cross_sections, external_receipts, independent_parts, resolve_nodes

sha = sys.argv[4]
review = json.loads((G/'reviewed-inputs.json').read_text())
known = {n[0] for n in N}
batch = catalog(R, known, STAGE, sha)
nodes = assign_nodes(batch, N, review['groups'], MAP)
cross_changed = changed_sections(review['cross_batch'], cross_sections((R/'dependencies.md').read_text()))

def note(n, reason):
    n['review'] = '。'.join(filter(None, [n.get('review'), reason]))

# External conditions apply only while the delivery still names that prerequisite.
# The 113.3 closeout is distinct from delivery 113-3 in the numbered graph.
receipts = external_receipts(R, sha)
direct_contracts = {'W0-P', '任务准备声明'} | {contract for _, contract in receipts if contract != '113.3'}

def attach_receipt(node, item, contract, fallback):
    receipt = receipts.get((item['anchor'], contract))
    if receipt:
        item.setdefault('externalPrereqs', []).append(receipt)
    else:
        note(node, fallback)

ext114 = next((line.strip(' -；') for line in batch.get('114',{}).get('_common','').splitlines()
               if re.match(r'^\s*-\s*\[`113`\].*／`113\.3`', line)), '')
for n in nodes.values():
    items = [i for i in batch[n['b']]['items'] if i['id'] in n['members']]
    for item in items:
        if ext114 and item['anchor'] == 'batch-114-item-8':
            attach_receipt(n, item, '113.3', '批次清单要求整项验收前核实 '+clean(ext114).replace('`',''))
        for part in independent_parts(item.get('prereq', '')):
            # A table cell can append review notes after a Markdown line break.
            contract = part.partition('<br>')[0].partition('（')[0].strip()
            if contract in direct_contracts:
                attach_receipt(n, item, contract, contract+' 尚缺对应本项的核对记录')

resolve_nodes(batch, nodes, review, set(MOVED), cross_changed)

# These consumers can start independently. The original output/acceptance
# columns name an integration that must still be exercised before closing.
for consumer, provider in [('117.6','116.3'), ('117.7','116.4'), ('117.9','116.4'),
                           ('120.3','62.4a'), ('123.6','123.4')]:
    if consumer not in nodes:
        continue
    n = nodes[consumer]
    if provider not in nodes:
        note(n, '验收所需的交付项已移除，需核对 '+provider)
    elif not any(edge.lstrip('~?^').rstrip('*') == provider for edge in n['deps']):
        n['deps'].append('?'+provider)

# After the per-step rules above, so a header condition never hardens a reviewed partial wait.
step_common = apply_step_common(batch, nodes, review, STEP_COMMON, set(MOVED))

# Milestone aggregates and out-of-table scheduling decisions are maintained by the roadmap.
# A deleted target never turns a dangling hard edge into a positive readiness result.
if M1 in nodes and nodes[M1]['reviewedSource']:
    nodes[M1]['deps'] = M1_HARD + [('~' if x=='31' else '?') + x for x in M1_PART]
    new_stage_two = sorted({n['b'] for u,n in nodes.items() if u not in known and batch[n['b']]['stage']=='2'})
    if new_stage_two:
        note(nodes[M1],'阶段 2 新增交付项，请核对阶段关口应等待的步骤：'+'、'.join(new_stage_two))
if FINAL in nodes and nodes[FINAL]['reviewedSource']:
    nodes[FINAL]['deps'] = [
        u for u, node in nodes.items()
        if u != FINAL and not u.startswith(('SRV','REL')) and node['b'] not in LATER_BATCHES and u not in LATER_STEPS
        and not (u in MOVED and node['reviewedSource'])
    ]
for u, labels in DECISION_78_ORDER.items():
    if u not in nodes or nodes[u].get('cross'):
        continue
    n = nodes[u]
    for label in labels:
        b, step = label.rsplit('-', 1)
        n['deps'].append(b+'.'+step.lower())
    for item in batch[n['b']]['items']:
        if item['id'] in n['members']:
            item['prereq'] = item.get('prereq','')+'。决定 78 要求先合入 '+'、'.join(labels)+'。'

deps = {}
for u,n in nodes.items():
    edges = []
    for spec in n['deps']:
        prefix = spec[0] if spec[0] in '~^?' else ''
        t = spec[len(prefix):].rstrip('*')
        if t not in nodes:
            note(n, f'前置节点 {t} 已不存在，待核对')
            continue
        edge = [t, {'':'h','~':'c','^':'m','?':'p'}[prefix], int(spec.endswith('*'))]
        if edge not in edges:
            edges.append(edge)
    deps[u] = edges

decision_text = (R/'decisions.md').read_text()
dec = {m[1]:clean(m[2]) for m in re.finditer(r'^\| <a id="decision-(\d+)"></a>\1(?:\s*·[^|]*)? \| (.*?) \|', decision_text, re.M)}
parents, children = collections.defaultdict(set), collections.defaultdict(set)
for u, requirements in deps.items():
    for t, k, _ in requirements:
        if k == 'h':
            parents[u].add(t)
            children[t].add(u)

def closure(u, adj):
    seen, stack = set(), [u]
    while stack:
        for v in adj[stack.pop()]:
            if v not in seen:
                seen.add(v)
                stack.append(v)
    return seen

def wave(u, visiting):
    if u in visiting:
        raise ValueError('路线书硬依赖有环: '+' → '.join([*visiting,u]))
    if u not in waves:
        visiting[u] = None
        waves[u] = 1 + max((wave(t,visiting) for t in sorted(parents[u])), default=0)
        del visiting[u]
    return waves[u]

waves, out = {}, []
for u,n in nodes.items():
    b = batch[n['b']]
    indexes = [j for j,i in enumerate(b['items']) if i['id'] in n['members']]
    goal = [{'t':b['items'][j]['t'], 'd':b['items'][j]['d']} for j in indexes]
    if len(goal) == 1:
        goal[0]['t'] = ''
    numbers = sorted(set(re.findall(r'决定 (\d+)',n['ext'])),key=int)
    out.append(dict(id=u,b=n['b'],name=n['name'],lane=n['lane'],stage=b['stage'],ext=n['ext'],
                    decs=[{'n':k,'t':dec[k]} for k in numbers if k in dec],goal=goal,items=indexes,
                    deps=deps[u],wave=wave(u,{}),nd=len(closure(u,children)-{FINAL}),
                    **({'dependencyReview':n['review']} if n.get('review') else {}),
                    **({'dependencyReviewUrl':f'https://github.com/molis-ai/molis-work/blob/{sha}/specs/post-anticorruption-roadmap/reference/dependencies.md'+('#'+n['cross'][0] if n['cross'][0] else '')} if n.get('cross') else {})))

red = [[p,u] for u in nodes if u not in (M1,FINAL) for p in sorted(parents[u])
       if not any(p in closure(q,parents) for q in parents[u] if q!=p)]
for b in batch.values():
    if b['_common']:
        common = clean(re.sub(r'\n\s*-\s*',' ',b['_common'])).replace('`','')
        for item in b['items']:
            if item['anchor'] in step_common or any(part in USES_COMMON for part in independent_parts(item['_raw'])):
                item['commonPrereq'] = common
    for key in ('_common','_common_source','_gate','stage'):
        del b[key]
    for item in b['items']:
        del item['_raw'], item['_anchors']
additional_steps = {n['b'] for u,n in nodes.items() if u not in known}
moved = [u for u in MOVED if u in nodes and not nodes[u].get('review')]
OUT.write_text(json.dumps(dict(nodes=out,batches=batch,edges=red,lanes=L,step_batches=sorted(STEP_BATCHES|additional_steps),
                               moved=moved),ensure_ascii=False,separators=(',',':')))
pending = [n['id'] for n in out if n.get('dependencyReview')]
print(f'路线书 {len(batch)} 批 / {sum(len(b["items"]) for b in batch.values())} 项 / {len(out)} 依赖节点。依赖关系待解析 {len(pending)} 项', ', '.join(pending))
external_states = collections.Counter(r['status'] for b in batch.values()
                                      for item in b['items'] for r in item.get('externalPrereqs', []))
print('外部前置核对', dict(external_states))
