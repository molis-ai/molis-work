import re,sys
a=open(sys.argv[1],encoding='utf-8').read().split('\n')
b=open(sys.argv[2],encoding='utf-8').read().split('\n')
def split(line):
    body=re.sub(r"\|$","",re.sub(r"^\|","",line.strip()))
    return [x.strip() for x in re.split(r"(?<!\\)\|",body)]
BASES=['已认领','定样中','实施中','待评审','已合入','暂停','放弃','待认领','移到服务端批','移到发行批']
def rows(ls):
    out=[];batch=None
    for l in ls:
        if not l.startswith('|') or re.match(r'^\|\s*(---|批次\s)',l): continue
        c=split(l)
        if len(c)!=6: continue
        if c[0]: batch=c[0]
        m=re.match(r'^\[(.*?)\]\(([^()\s]+)\)',c[1])
        anc=re.search(r'#([a-z0-9-]+-item-\d+[a-z]*)$',m.group(2)) if m else None
        st=re.sub(r'^\*\*(.+?)\*\*',r'\1',c[4]).strip()
        base=next((k for k in BASES if st.startswith(k)),None)
        out.append((batch,m.group(1) if m else None,anc.group(1) if anc else None,base,bool(c[2] and c[2]!='—'),c[5]))
    return out
ra,rb=rows(a),rows(b)
print('6-cell rows',len(ra),len(rb))
bad=[(x,y) for x,y in zip(ra,rb) if x[:5]!=y[:5]]
print('diffs',len(bad)); [print(x,y) for x,y in bad[:10]]
n5=lambda ls:sum(1 for l in ls if l.startswith('|') and len(split(l))==5)
print('5-cell rows',n5(a),n5(b))
t='\n'.join(b)
print('unbalanced backticks rows',sum(1 for l in b if l.count('`')%2))
print('details',t.count('<details>'),t.count('</details>'))
sys.exit(1 if bad or len(ra)!=len(rb) else 0)
