import re,json,sys,collections,os
G,R,OUT=sys.argv[1:4]
sys.path.insert(0,G)
from data import N,L,M1_HARD,M1_PART,FINAL,M1,MAP,MOVED,STAGE,DECISION_78_ORDER
SHA=sys.argv[4] if len(sys.argv)>4 else '838dfea76c8f7d963591d5b3bc999ecf82fc851a'
rows=[(n[0],n[1],n[2],list(n[3]),n[4]) for n in N]
ids={r[0] for r in rows}
def parse(s):
    k='h'
    if s[0] in '~^?':k={'~':'c','^':'m','?':'p'}[s[0]];s=s[1:]
    inf=s.endswith('*');s=s.rstrip('*');assert s in ids,s
    return [s,k,1 if inf else 0]
deps={r[0]:[parse(x) for x in r[3]] for r in rows}
for node,steps in DECISION_78_ORDER.items():
    for label in steps:
        batch_id,step=label.rsplit('-',1)
        deps[node].append(parse(f'{batch_id}.{step.lower()}'))
deps[M1]=[[x,'h',0] for x in M1_HARD]+[[x,'c' if x=='31' else 'p',0] for x in M1_PART]
deps[FINAL]=[[r[0],'h',0] for r in rows if r[0]!=FINAL and not r[0].startswith(('SRV','REL')) and r[0] not in MOVED]
B=os.path.join(R,'batches')
def clean(s):
    s=re.sub(r'<a id="[^"]*"></a>','',s)
    s=re.sub(r'\[([^\]]+)\]\([^)]*\)',r'\1',s)
    s=re.sub(r'\[([^\]]+)\]\[[^\]]*\]',r'\1',s)
    return s.replace('**','').strip()
batch={}
def load(b):
    if b in batch:return batch[b]
    fn=b.lower()
    t=open(f'{B}/{fn}.md').read()
    head=t.split('\n')[0]
    title=clean(head.split('·',1)[1])
    m=re.search(r'阶段 (\d)',t[:400]); stage=m.group(1) if m else ('S' if b.startswith(('SRV','REL')) else '2')
    stage=STAGE.get(b,stage)
    intro=re.search(r'^## 给人讲清楚\n(.*?)^## ',t,re.S|re.M).group(1).strip().replace('\n',' ')
    ask=''
    if '需要你做的' in intro:
        i=intro.index('需要你做的');ask=intro[i:];intro=intro[:i].strip()
        ask=re.sub(r'^需要你做的[：:]\s*','',ask)
    items=[]
    common=re.search(r'^- \*\*(?:共同前置|前置(?:／待决)?)\*\*(?:（[^）]*）)?[：:]([^\n]*(?:\n  [^\n]*)*)',t,re.M)
    for line in t.splitlines():
        if line.startswith(('| 交付项 |','| 原交付项 |')):
            columns=line.strip('| ').split(' | ')
        elif re.match(r'^\| (?:<a id="[a-z0-9-]+"></a>)*<a id="[a-z0-9-]+-item-\d+[a-z0-9-]*">',line):
            # 描述里的内联代码也可含竖线。元数据列从右边读，描述保持完整。
            heading,body=line.strip('| ').split(' | ',1)
            values=body.rsplit(' | ',len(columns)-2)
            if len(values)!=len(columns)-1:raise ValueError(f'{b} 的交付项缺少表格单元格：{heading}')
            fields=dict(zip(columns[1:],values))
            anchors=dict(re.findall(r'<a id="([a-z0-9-]+-item-(\d+[a-z]*(?:-\d+)?))"></a>',heading))
            name=clean(heading)
            anchor=next((key for key,item_id in anchors.items() if f'{b}.{item_id}' in ids),next(iter(anchors)))
            item=dict(id=anchors[anchor],anchor=anchor,t=name,d=clean(fields[columns[1]]))
            if '该项前置' in fields:
                req=fields['该项前置']
                item['prereq']=clean(req).replace('`','')
            if '收进的原项' in fields:
                item['origin']=clean(fields['收进的原项']).replace('`','')
            items.append(item)
    if not items or len({item['id'] for item in items})!=len(items):
        raise ValueError(f'{b} 的交付项缺失或编号重复')
    batch[b]=dict(title=title,stage=stage,intro=clean(intro),ask=clean(ask),items=items,
        url=f'https://github.com/molis-ai/molis-work/blob/{SHA}/specs/post-anticorruption-roadmap/reference/batches/{fn}.md')
    if common and any(re.search(r'共用本批(?:全部)?前置|本批前置|本专项共同前置',i.get('prereq','')) for i in items):
        batch[b]['common']=clean(re.sub(r'\n\s*-\s*',' ',common[1])).replace('`','')
    return batch[b]
def bid(x):return re.match(r'((?:SRV|REL)-\d+|\d+[A-Z]?)',x).group(1)
dec={}
for m in re.finditer(r'^\| <a id="decision-(\d+)"></a>\1(?:\s*·[^|]*)? \| (.*?) \|',open(f'{R}/decisions.md').read(),re.M):
    dec[m.group(1)]=clean(m.group(2))
# 波次、闭包
sys.setrecursionlimit(5000)
memo={}
def wave(u):
    if u not in memo: memo[u]=1+max([wave(t) for t,k,_ in deps[u] if k=='h'],default=0)
    return memo[u]
kids=collections.defaultdict(set);par=collections.defaultdict(set)
for u in ids:
    for t,k,_ in deps[u]:
        if k=='h':kids[t].add(u);par[u].add(t)
def clo(u,adj):
    s=set();st=[u]
    while st:
        for y in adj[st.pop()]:
            if y not in s:s.add(y);st.append(y)
    return s
LANES=list(L)
nodes=[]
for r in rows:
    u=r[0];b=load(bid(u))
    item_indexes={item['id']:index for index,item in enumerate(b['items'])}
    item_ids=MAP.get(u,[u.split('.',1)[1]] if '.' in u else list(item_indexes))
    indexes=[item_indexes[item_id] for item_id in item_ids]
    if u in DECISION_78_ORDER:
        item,=(b['items'][i] for i in indexes)
        item['prereq']+='。决定 78 要求先合入 '+'、'.join(DECISION_78_ORDER[u])+'。'
    goal=[{'t':b['items'][index]['t'],'d':b['items'][index]['d']} for index in indexes]
    if len(goal)==1: goal=[{'t':'','d':goal[0]['d']}]
    dset=[n for n in sorted(set(re.findall(r'决定 (\d+)',r[4]))) if n in dec]
    nodes.append(dict(id=u,b=bid(u),name=r[1],lane=r[2],stage=b['stage'],ext=r[4],decs=[{'n':n,'t':dec.get(n,'')} for n in dset],
        goal=goal,items=indexes,deps=deps[u],wave=wave(u),nd=len(clo(u,kids)-{FINAL})))
# 传递约简（去 56／89 的汇入，静态底图用）
red=[]
for u in ids:
    if u in(M1,FINAL):continue
    ps=par[u]
    for p in ps:
        if not any(p in clo(q,par) for q in ps if q!=p): red.append([p,u])
bs={k:{key:value for key,value in v.items() if key!='stage'} for k,v in batch.items()}
order={k:i for i,k in enumerate(LANES)}
json.dump(dict(nodes=nodes,batches=bs,edges=red,lanes=L),open(OUT,'w'),ensure_ascii=False,separators=(',',':'))
print('nodes',len(nodes),'hard',sum(k=='h' for n in nodes for _,k,_ in n['deps']),'other',sum(k!='h' for n in nodes for _,k,_ in n['deps']),'inferred',sum(i for n in nodes for *_,i in n['deps']),'reduced',len(red),'maxwave',max(n['wave'] for n in nodes),'size',os.path.getsize(OUT))
w=collections.Counter(n['wave'] for n in nodes);print('widest',max(w.values()))
print({n['id']:n['stage'] for n in nodes if n['id'] in('01','05.1','26.1','44.1','57','77','90','SRV-1')})
print('空目标',[n['id'] for n in nodes if not n['goal'] or not n['goal'][0]['d']],'空介绍',[k for k,v in bs.items() if not v['intro']])
