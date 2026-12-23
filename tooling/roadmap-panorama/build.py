import collections,datetime,json,os,re,subprocess,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from data import FINAL
DATA,TPL,OUT=sys.argv[1:4]
d=json.load(open(DATA));N={n['id']:n for n in d['nodes']};T=d['batches']
MOVED=set(d['moved']);STEP_BATCHES=set(d['step_batches'])
from pathlib import Path
from fetch_prs import parse_iso_utc
from progress import progress_for
from projection import project_status
roadmap=Path(sys.argv[4])
revision=sys.argv[5]
with open(sys.argv[6]) as source:
    open_prs=[json.loads(line) for line in source if line.strip()]
with open(sys.argv[7]) as source:
    merged_prs={json.loads(line)['number'] for line in source if line.strip()}
merged_receipts=[]
if len(sys.argv)>8 and sys.argv[8] and Path(sys.argv[8]).exists():
    with open(sys.argv[8]) as source:
        merged_receipts=[json.loads(line) for line in source if line.strip()]
bid=lambda x:re.match(r'((?:SRV|REL)-\d+|\d+[A-Z]?)',x).group(1)
B=sorted({bid(u) for u in N},key=lambda x:(2 if x.startswith('SRV') else 1 if x.startswith('REL') else 0,int(re.sub(r'\D','',x)),re.sub(r'[\d-]','',x)))
par=collections.defaultdict(set);soft=collections.defaultdict(dict);prereq=collections.defaultdict(set);ext=collections.defaultdict(list);decs=collections.defaultdict(dict);stage={}
terminals={b:{u for u in N if bid(u)==b and u not in MOVED} for b in STEP_BATCHES}
for u,n in N.items():
    if bid(u) in terminals and u not in MOVED:
        terminals[bid(u)].difference_update(t for t,k,_ in n['deps'] if k=='h' and bid(t)==bid(u))
waits=collections.defaultdict(set)
for u,n in N.items():
    b=bid(u);stage[b]=n['stage'];prereq[b].add(json.dumps(sorted((t,k) for t,k,_ in n['deps'])))
    for x in re.split('；',n['ext']):
        x=x.strip()
        if x and not x.startswith('决定') and '#1724' not in x and x not in ext[b]:ext[b].append(x)
    for c in n['decs']:decs[b][c['n']]=c['t']
    if b==FINAL:continue
    for t,k,_ in n['deps']:
        if bid(t)==b:continue
        if k=='h':waits[b,bid(t)].add(t)
for (b,tb),needed in waits.items():
    if tb not in terminals or terminals[tb]<=needed:par[b].add(tb)
for u,n in N.items():
    b=bid(u)
    if b==FINAL:continue
    for t,k,_ in n['deps']:
        tb=bid(t)
        if tb!=b and tb not in par[b]:soft[b].setdefault(tb,'p' if k=='h' else k)
def anc(u):
    s=set();st=list(par[u])
    while st:
        x=st.pop()
        if x not in s:s.add(x);st+=par[x]
    return s
edges=[[p,u] for u in B for p in sorted(par[u],key=B.index) if not any(p in anc(q) for q in par[u] if q!=p)]
out=[]
for b in B:
    cond=list(ext[b])+[f"决定 {k} · {v}" for k,v in sorted(decs[b].items(),key=lambda kv:int(kv[0]))]
    out.append(dict(id=b,title=T[b]['title'],stage=stage[b],intro=T[b]['intro'],historicalAsk=T[b]['historicalAsk'],
      url=T[b]['url'],**({'common':T[b]['common']} if 'common' in T[b] else {}),
      items=T[b]['items'],pre=sorted(par[b],key=B.index),soft=[{'id':k,'k':v} for k,v in soft[b].items()],cond=cond,
      split=len([u for u in N if bid(u)==b])>1))
# 关联同一版本的交付锚点、依赖节点和待核实的来源。
by={x['id']:x for x in out}
for x in out:x['nodes']=[]
for u,n in N.items():
    b=bid(u)
    by[b]['nodes'].append(dict(id=u,items=n['items'],hard=[t for t,k,_ in n['deps'] if k=='h'],partial=[t for t,k,_ in n['deps'] if k=='p'],**({'moved':1} if u in MOVED else {}),**({key:n[key] for key in ('dependencyReview','dependencyReviewUrl') if key in n})))
    if n.get('dependencyReview'):
        by[b]['cond'].append(f"{u} · {n['dependencyReview']}")
for b in out:
    covered={i for node in b['nodes'] for i in node['items']}
    if covered!=set(range(len(b['items']))):
        raise ValueError(f"{b['id']} 的依赖节点未覆盖全部交付项")
from tracks import apply_tracks
from topics import stage_topics
apply_tracks(roadmap,out)
# Editorial copy is keyed by the canonical anchor, independent of progress.
tools=Path(__file__).resolve().parent
titles=json.loads((tools/'delivery-titles.json').read_text())
goals=json.loads((tools/'batch-goals.json').read_text())
actions=json.loads((tools/'owner-actions.json').read_text())
cutoff_path=tools/'receipt-cutoff.json'
cutoff=json.loads(cutoff_path.read_text()).get('mergedAfter','') if cutoff_path.exists() else ''
for batch,action in actions.items():
    source=action['source']
    file,_,anchor=source.partition('#')
    if batch not in by or action.get('status') not in {'approved','waived','pending'} or not action.get('summary'):
        raise ValueError(f'{batch} 请核对负责人事项及状态')
    if file not in {'decisions.md',f'batches/{batch.lower()}.md'} or not anchor or f'<a id="{anchor}"></a>' not in (roadmap/'reference'/file).read_text():
        raise ValueError(f'{batch} 请核对负责人事项来源 {source}')
    by[batch]['ownerAction']=dict(status=action['status'],summary=action['summary'],
        url=f'https://github.com/molis-ai/molis-work/blob/{revision}/specs/post-anticorruption-roadmap/reference/{source}')
for b in out:
    if b['id'] in goals:
        b['goal']=goals[b['id']]
    for item in b['items']:
        if item['anchor'] in titles:
            item['display']=titles[item['anchor']]
# Derive a deterministic timestamp from the inputs so unchanged runs produce identical output
# and never spam gh-pages commits or exhaust GitHub Pages build quotas.
timestamps=[]
rev_proc=subprocess.run(['git','show','-s','--format=%cI',revision],cwd=roadmap,text=True,capture_output=True,check=False)
if rev_proc.returncode==0 and rev_proc.stdout.strip():
    ts=parse_iso_utc(rev_proc.stdout.strip())
    if ts:timestamps.append(ts)
for pr in open_prs:
    ts=parse_iso_utc(pr.get('updatedAt'))
    if ts:timestamps.append(ts)
for pr in merged_receipts:
    ts=parse_iso_utc(pr.get('updatedAt') or pr.get('mergedAt'))
    if ts:timestamps.append(ts)
if timestamps:
    latest=max(timestamps)
    updated_at=latest.strftime('%Y-%m-%dT%H:%M:%SZ')
    foot=f'路线书 {revision[:9]} · 数据截至 {latest.strftime("%Y-%m-%d %H:%M UTC")} · 进展依据为基线状态表、合入 main 的 PR 回执和开放 PR。'
else:
    updated_at=''
    foot=f'路线书 {revision[:9]} · 进展依据为基线状态表、合入 main 的 PR 回执和开放 PR。'
progress=progress_for(roadmap,out,open_prs,merged_prs,merged_receipts)
data=dict(final=FINAL,batches=out,edges=edges,state={},order={b:i for i,b in enumerate(B)},
          topics=stage_topics(out,N.values(),d['lanes']),foot=foot,revision=revision,
          updatedAt=updated_at,progress=progress)
linked={int(n) for entry in data['progress'].values() for n in entry.get('openPrs',())}
data['otherPrs']=[dict(number=pr['number'], title=pr.get('title','')) for pr in open_prs if pr['number'] not in linked]
encoded=json.dumps(data,ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c')
html=Path(TPL).read_text()
for asset in ('delivery-order.css','delivery-order.js'):
    html=html.replace('/*'+asset+'*/',(tools/asset).read_text())
html=html.replace('/*DATA*/null',encoded)
document='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
open(OUT,'w').write(document+html+'</body></html>\n')
status_payload=project_status(out,progress,revision,updated_at,data['otherPrs'],cutoff)
status_out=Path(OUT).with_name('status.json')
status_out.write_text(json.dumps(status_payload,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print('批次',len(out),'边',len(edges),'有子项拆分',sum(x['split'] for x in out),'有开工条件',sum(bool(x['cond']) for x in out),'字节',len(html.encode()))
