// Read the same per-delivery progress and prerequisites as the graph. A batch
// can contribute to several goals, but a delivery gets a single place to read.
function deliveryPlan(batches){
  const rows=[], owners=new Map(), nodes=new Map();
  for(const b of batches){
    const own=b.items.map(i=>{
      const code=i.display?.code || b.id+'-'+i.id;
      const title=i.display?.title || i.t;
      const row={b,i,code,title,nodes:[],closed:i.s==='已合入'||i.s==='无需处理'};
      rows.push(row);
      return row;
    });
    for(const node of b.nodes){
      nodes.set(node.id,node);
      owners.set(node.id,node.items.map(k=>own[k]));
      for(const k of node.items)own[k].nodes.push(node);
    }
  }
  const unique=list=>[...new Set(list)];
  for(const r of rows){
    const related=key=>unique(r.nodes.flatMap(n=>n[key]).flatMap(id=>owners.get(id))).filter(p=>p!==r&&!p.closed);
    r.wait=related('waiting');
    r.part=related('partial');
    r.external=(r.i.externalPrereqs||[]).filter(e=>e.status!=='已合入'&&e.status!=='已交接');
    r.waitLabels=r.wait.map(p=>missingParts(r.i,p.i)?.join('、')||p.code);
    r.waitLabels.push(...r.external.map(e=>e.contract));
    r.after=[];
  }
  for(const r of rows)if(!r.closed)for(const p of unique([...r.wait,...r.part]))p.after.push(r);
  // A gate's partial inputs also belong in its reading list. They do not
  // become hard prerequisites, and do not affect ordering within the list.
  function scope(id){
    const seen=new Set();
    function visit(key){
      if(seen.has(key)||!nodes.has(key))return;
      seen.add(key);
      nodes.get(key).hard.forEach(visit);
    }
    visit(id);
    nodes.get(id)?.partial.forEach(visit);
    return seen;
  }
  const personal=scope('57'), proactive=scope('76');
  const depth=new Map();
  function level(id){
    if(!depth.has(id)){
      const parents=nodes.get(id).waiting;
      depth.set(id,1+Math.max(0,...parents.map(level)));
    }
    return depth.get(id);
  }
  function group(r){
    const {b,i}=r;
    if(r.closed)return i.s==='已合入'?'merged':'retired';
    if(i.s==='待核实'||i.dependencyReview||r.external.some(e=>e.status==='待核实'))return 'check';
    if(ACTIVE.has(i.s))return 'active';
    if(i.s==='暂停')return 'paused';
    if(b.id.startsWith('REL-'))return 'release';
    if(b.id.startsWith('SRV-'))return 'service';
    if(b.ready.includes(i))return i.kind==='定样设计'?'design':'ready';
    const pendingPR=p=>ACTIVE.has(p.i.s)&&!p.i.dependencyReview&&!p.external.length;
    if(r.wait.length&&r.wait.every(pendingPR)&&!r.external.length&&!r.part.length)return 'next';
    if(r.nodes.some(n=>personal.has(n.id)))return 'personal';
    if(r.nodes.some(n=>proactive.has(n.id)))return 'proactive';
    return 'local';
  }
  // Tie breaks only. These have no effect on who may start or claim work.
  const priority=['111-1','91-0c','127-1','127-2','91-2','91B-0','129-1','118-1','117-1','122-1','121-1'];
  for(const r of rows){
    r.group=group(r);
    r.i.condition=deliveryCondition(r);
    r.level=Math.max(...r.nodes.map(n=>level(n.id)));
    const rank=priority.indexOf(r.code);
    r.rank=rank<0?priority.length:rank;
    r.search=[r.code,r.title,r.i.t,r.b.title,r.b.id+'-'+r.i.id,r.i.display?.scope,
              ...(r.i.display?.aliases||[]),...r.i.prs.map(p=>'#'+p)].join(' ').toLowerCase();
  }
  return rows.sort((a,b)=>a.level-b.level||a.rank-b.rank);
}

// Work may be ready to continue even though only part has merged. Every
// view shows the same recorded progress and this separate next action.
function deliveryCondition(r){
  if(r.closed||r.group==='paused')return '';
  if(r.group==='check')return r.i.dependencyReview?'核对前置':'';
  if(r.waitLabels.length){
    const labels=r.waitLabels;
    return '等 '+labels.slice(0,2).join('、')+(labels.length>2?' 等 '+labels.length+' 项':'');
  }
  if(r.group==='active')return '';
  if(r.group==='release'||r.group==='service')return '核对启动条件';
  if(r.group==='design')return '仅设计';
  if(r.part.length)return '部分可做';
  return r.i.s==='部分合入'?'可继续':'可开始';
}

const deliveries=deliveryPlan(D.batches);
const orderPages=[
  ['now','近期安排','按交付项安排先后。只需要指定分片的工作，核实交接后即可接续。',['active','next','ready','design','check','paused']],
  ['personal','个人工作走通','从首次使用开始，走完交办、跟进、验收和返工。重启后还能接着做。',['personal'],'57'],
  ['proactive','主动协助','跨周再做一次工作。纠正持续生效，忘掉的内容不再出现，该安静时不打扰。',['proactive'],'76'],
  ['local','本机完整验收','补齐创作台、Coding、换机和多语言，逐项核对回归、实操和本人体验。',['local'],'90'],
  ['release','首次发布','准备工作可提前核查。等本机验收和发行准备完成，按本人发版指令验证安装、更新与回退。',['release'],'M1'],
  ['service','云同步与协作','首发后按本人指令启动。验证跨设备同步、多人协作、权限撤回和备份恢复。',['service'],'SRV'],
  ['archive','历史交付','已合入仅表示进入主干。移交后的工作按新归属继续跟进。',['merged','retired']]
];
const orderGroups={
  active:'正在推进',next:'紧接着做',ready:'现在可推进',design:'可先做方案与原型',
  check:'需要核对',paused:'已暂停',personal:'个人工作走通',proactive:'主动协助',local:'本机完整验收',
  release:'首次发布',service:'云同步与协作',merged:'已合入',retired:'已移交或无需处理'
};
let orderPage='now';

function deliveryLinks(r){
  const box=el('div','order-links');
  function add(label,list){
    if(!list.length)return;
    const d=el('div');
    d.append(el('b',null,label));
    for(const [index,p] of list.entries()){
      const code=list===r.wait?r.waitLabels[index]:p.code;
      const link=el('button',null,code);
      link.type='button';link.title=p.title;link.setAttribute('aria-label',code+' '+p.title);
      link.onclick=()=>showDelivery(p);
      d.append(link);
    }
    box.append(d);
  }
  add('还需完成',r.wait);add('部分等待',r.part);
  add('后续用到',r.after.filter(p=>p.b.id!==D.final).sort((a,b)=>a.level-b.level||a.rank-b.rank));
  return box;
}
// A goal combines the current delivery row with its batch purpose and the
// handoff specific to this item. An open PR never counts as a completed slice.
function goalPrerequisites(r){
  const {i}=r, lines=[];
  if(i.prereq)lines.push('本项原表前置　'+i.prereq.replaceAll('<br>','\n'));
  if(i.commonPrereq)lines.push('本批共同前置（逐项核对适用范围）　'+i.commonPrereq.replaceAll('<br>','\n'));
  if(r.waitLabels.length)lines.push('仍需核对　'+r.waitLabels.join('、')+'。条件未满足时，只说明相应缺口与接手条件。');
  if(r.part.length)lines.push('部分等待　'+r.part.map(p=>p.code).join('、')+'。开工条件满足后可先做独立部分，列出受限的操作和待验结果，未核完不得报整项完成。');
  for(const entry of i.externalPrereqs||[]){
    lines.push(entry.contract+'（'+entry.status+'）　'+entry.summary+'\n'+entry.url);
  }
  for(const [code,parts] of Object.entries(i.display?.requires||{})){
    const provider=deliveries.find(row=>row.code===code);
    if(!provider||provider.closed)continue;
    const confirmed=parts.filter(part=>provider.i.parts?.includes(part));
    const prs=provider.i.prs.filter(n=>!provider.i.openPrs.includes(n));
    if(confirmed.length)lines.push('已交接　'+confirmed.join('、')+'。核对 '+code+' 已合入的 '+prs.map(n=>'#'+n).join('、')+' 及接口用例。');
  }
  return lines;
}

function goalBoundaries(r){
  const {i,b}=r, lines=[];
  if(r.group==='check'||r.group==='paused')lines.push('本次只核对状态和恢复条件，未确认前不启动实施。'+(i.dependencyReview||''));
  if(i.kind==='定样设计')lines.push('仅做现状核查、设计与定样，按本项要求交付方案或原型，不进入正式实现。');
  if(i.kind==='只读核查')lines.push('仅做只读核查，记录证据与差距。');
  if(i.kind==='验收运维'||i.kind==='验收')lines.push('分别记录工程结果、隔离实操和本人验收。未获得本人签认时如实标明。');
  if(b.id==='111')lines.push('优先读 specs/unified-partition-plugins/publish-and-reference.md。按定稿的六步、存储和授权规则执行。发布时产生版本，保留移动与复制需要的能力，按定稿修正下方旧字段要求。');
  if(b.id==='REL-1'&&i.kind==='文档治理')lines.push('先核查并准备本项文档，按原批次把前四项的材料汇入同一份 docs/releases/ 文档 PR。需本人办理的步骤列明交接与证据，未确认时保留待办。');
  if(b.id.startsWith('REL-'))lines.push('本人明确启动发行前只做获准的核查、草稿与准备。凭据、域名、发布、部署和工作流变更须分别有明确授权。');
  if(b.id.startsWith('SRV-'))lines.push('核对 M1 及本批启动条件。本人明确启动前只做获准的核查与设计，正式服务、部署和外部写入另核授权。');
  return lines;
}

function goalCloseout(r,record){
  if(r.i.kind==='只读核查'||r.group==='check'||r.group==='paused'){
    return '收尾只核对 '+record+'（或跑 pnpm roadmap:status '+r.code+'），报告现状、证据和待办，不改表。';
  }
  const parts=[...new Set(deliveries.flatMap(row=>row.i.display?.requires?.[r.code]||[]))];
  const block=[
    '<!-- delivery',
    '# status 可选：done（已合入）| partial（部分合入）| followup（已合入后的小修/文档）',
    'item: '+r.code,
    'status: done',
    ...(parts.length?['# 仅 status: partial 且下游只等指定分片时取消下一行注释（可选：'+parts.join('、')+'）','# parts: '+parts.join(', ')]:[]),
    'note: 本次完成内容（partial 时写清剩余项）',
    '-->'
  ].join('\n');
  const lines=[
    '开工占位与进度回执（batch-runbook.md#delivery-status）：Step 0 完成后立刻切工作树并建指向 main 的 Draft PR 占位（`pnpm worktree:new <lane> --claim '+r.code+' --title "..."`；若用 Codex 等自有工作树则空提交后 `gh pr create --draft --base main --title "'+r.code+' · ..."`），看板 ~1 分钟内即标为「实施中」，放弃时关 PR 释放。',
    '平时不再手改 '+record+'。转 Ready 合入前在 PR 正文末尾填写以下交付回执块（CI 自动校验，合入 main 后自动结算；合后需修正直接 `gh pr edit <PR号>`，无需重开 PR）：\n'+block,
    '只交一部分时 status 填 partial 且 note 写清已做与剩余；整项达到交付要求才填 done；仅待本人验收的事项列入 BACKLOG。'
  ];
  if(parts.length)lines.push('部分交付且已完成下游指定分片时，在回执中填写 parts（下游用到 '+parts.join('、')+'）。');
  return lines.join('\n');
}

function itemGoal(r){
  if(r.closed)return '';
  const {i,b}=r;
  const reference='specs/post-anticorruption-roadmap/reference/';
  const file=reference+'batches/'+b.id.toLowerCase()+'.md';
  const record=reference+'delivery-status.json 中的 `'+i.anchor+'`';
  const open=i.openPrs;
  const lines=[
    '本次只处理 Molis Work 的 '+r.code+'「'+r.title+'」。只执行已授权的部分，交接给其他项的工作到此为止。',
    '本批目标　'+(b.goal||b.intro||b.title||b.id),
    '先读 '+file+'#'+i.anchor+'、批次共同要求和 #goal-prompt 中适用于本项的约束，核对所引需求书与验收条款。按 '+reference+'batch-runbook.md 和决定 86 做 Step 0。先跑 `pnpm roadmap:status '+r.code+'`（或核对最新 origin/main 与开放 PR）确认实时状态和文件冲突。按最新决定、定稿与逐项表处理旧口径，未核清的差异先列出。',
    ...goalBoundaries(r)
  ];
  if(i.display?.verify)lines.push('验收与交接　'+i.display.verify);
  else if(i.display?.scope)lines.push(i.display.scope);
  if(i.origin&&i.origin!=='—')lines.push('原需求　'+i.origin+'。对照原项保留仍有效的场景与验收，按现分工交付。');
  if(i.partialNote||i.s==='部分合入'){
    const merged=(i.prs||[]).filter(p=>!open.includes(p));
    lines.push('只续做剩余部分。核对已合入的 '+merged.map(p=>'#'+p).join('、')+'。'+(i.partialNote||i.note||''));
  }
  if(open.length)lines.push('先核对在途 PR '+open.map(p=>'#'+p).join('、')+' 的最新状态和负责人，沿用已有工作，避免重复开工。');
  lines.push(...goalPrerequisites(r));
  if(i.d)lines.push('本项产出（按上面的定稿与授权范围核对）\n'+[i.t,i.d].join('\n').replaceAll('<br>','\n'));
  lines.push('逐条核对原标准，交付时列明已验结果、证据、未完工作及由哪一项接手。涉及界面先核对当前 DESIGN.md 和现存设计指引，旧路径失效时不要照搬。');
  lines.push(goalCloseout(r,record));
  lines.push('遵守仓库授权边界。到此停止，不顺带执行同批其他项或后续批次。');
  return lines.join('\n\n');
}

function goalControl(row){
  const box=el('details','item-goal'),summary=el('summary',null,'本项 Goal Prompt');
  const copy=el('button',null,'复制本项提示'),field=el('textarea');
  field.readOnly=true;field.value=itemGoal(row);field.setAttribute('aria-label',row.code+' 的任务提示');
  copy.type='button';copy.setAttribute('aria-live','polite');
  copy.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(field.value);
      copy.textContent='已复制 '+row.code;
    }catch{
      field.focus();field.select();copy.textContent='已选中，请手动复制';
    }
  };
  box.append(summary,copy,field);
  return box;
}

function renderOrderDetail(r){
  const box=$('inner'),{i,b}=r;
  const head=el('div','d-head'),close=el('button','close','×');
  close.type='button';close.setAttribute('aria-label','关闭详情');close.onclick=()=>select(null);
  head.append(el('span',null,'第 '+b.id+' 批 · '+r.code),close);
  const title=el('h3',null,r.title);title.tabIndex=-1;
  const status=el('div','order-summary');
  status.append(el('b',null,i.progressText));
  if(i.condition)status.append(el('span',null,i.condition));
  if(i.who)status.append(el('span',null,i.who));
  for(const n of i.openPrs)status.append(orderPR(n));
  box.replaceChildren(head,title,status);
  if(!r.closed){
    const summary=i.display?.verify||i.display?.scope;
    if(summary)box.append(el('p','order-check',summary));
    box.append(deliveryLinks(r),goalControl(r));
  }
  const links=el('div','links');
  const graph=el('button','d-more','本批依赖图'),original=el('a',null,'原 Goal Prompt ↗'),source=el('a',null,'交付原文 ↗');
  graph.type='button';graph.onclick=()=>{setView('deps');openItem(b.items.indexOf(i)+1)};
  original.href=b.url+'#goal-prompt';source.href=b.url+'#'+i.anchor;
  for(const a of [original,source]){a.target='_blank';a.rel='noopener'}
  links.append(graph,source,original);box.append(links);
  const detail=el('div','order-body');
  detail.append(...itemBody(i,i.occ===false,true));
  box.append(detail);
  box.scrollTop=0;
  title.focus({preventScroll:true});
}

function showDelivery(r){
  select(r.b.id,r);
  for(const button of document.querySelectorAll('.order-open')){
    if(button.dataset.anchor===r.i.anchor)button.setAttribute('aria-pressed','true');
  }
}
function orderPR(number){
  const a=el('a',null,'#'+number);
  a.href=REPO+'/pull/'+number;a.target='_blank';a.rel='noopener';
  return a;
}
function orderRow(r){
  const line=el('div','order-row '+r.group),button=el('button','order-open');
  button.type='button';button.dataset.anchor=r.i.anchor;
  button.setAttribute('aria-pressed','false');button.onclick=()=>showDelivery(r);
  const text=el('span','order-title');
  text.append(el('strong',null,r.title));
  if(r.i.display?.scope&&!r.closed)text.append(el('small',null,r.i.display.scope));
  const status=el('span','order-state',r.i.progressText);
  if(r.i.condition)status.append(el('small',null,r.i.condition));
  button.append(el('span','order-id',r.code),text,status);
  line.append(button);
  const open=r.i.openPrs;
  if(open?.length){
    const links=el('span','order-prs');
    for(const p of open)links.append(orderPR(p));
    line.append(links);
  }
  return line;
}
function renderOrder(){
  const q=$('search').value.trim().toLowerCase(),nav=$('order-nav'),main=$('order-main');
  const hits=q?deliveries.filter(r=>r.search.includes(q)):deliveries;
  const match=keys=>hits.filter(r=>keys.includes(r.group));
  nav.replaceChildren();main.replaceChildren();
  for(const [key,title,,groups,code] of orderPages){
    const b=el('button','order-nav-item');
    b.type='button';b.setAttribute('aria-pressed',String(!q&&orderPage===key));
    if(code)b.append(el('span','order-node',code));
    b.append(el('span',null,title),el('span','order-count',match(groups).length));
    b.onclick=()=>{
      const left=nav.scrollLeft;
      if(q){
        $('search').value='';$('board').classList.remove('search-on');
        document.querySelectorAll('.card.hit,.m-row.hit').forEach(e=>e.classList.remove('hit'));
      }
      orderPage=key;select(null);renderOrder();nav.scrollLeft=left;$('board').scrollTop=0;
      $('order-main').focus({preventScroll:true});
    };
    nav.append(b);
  }
  const [key,title,description,groups]=orderPages.find(p=>p[0]===orderPage);
  const current=q?hits:match(groups);
  const others=D.otherPrs.filter(pr=>q?('#'+pr.number+' '+pr.title).toLowerCase().includes(q):key==='now');
  const first=match(['next'])[0],ready=match(['ready']).find(r=>!r.part.length);
  const advice=[];
  if(first)advice.push(first.waitLabels.join('、')+' 完成后接 '+first.code+'。');
  if(ready)advice.push(ready.code+' 现在可推进。');
  const head=el('div','order-heading');
  head.append(el('h2',null,q?'搜索结果':title),el('span',null,current.length+' 项'+(q&&others.length?' · 其他 PR '+others.length:'')));
  main.append(head,el('p','order-desc',q?'在全部交付中搜索，包含历史记录。':key==='now'&&advice.length?advice.join(''):description));
  if(!q&&['personal','proactive','local'].includes(key)){
    main.append(el('p','order-desc','共用交付只在首次用到时列出。各项可按自己的前置并行。'));
  }
  const keys=q?orderPages.flatMap(p=>p[3]):groups;
  for(const k of keys){
    const list=match([k]);
    if(!list.length)continue;
    const fold=!q&&(k==='design'||k==='retired');
    const section=el(fold?'details':'section','order-group '+k);
    if(keys.length>1){
      const label=el(fold?'summary':'h3',null,orderGroups[k]);
      label.append(el('span',null,list.length));section.append(label);
    }
    const content=el('div','order-list');
    for(const r of list)content.append(orderRow(r));
    section.append(content);main.append(section);
  }
  if(!current.length&&!(q&&others.length))main.append(el('p','order-empty',q?'没有匹配的交付项。试试完整编号或 PR 号。':'本组暂无交付项。'));
  if(others.length){
    const more=el('details','order-others');
    more.open=!!q;
    more.append(el('summary',null,'其他指向 main 的开放 PR · '+others.length));
    for(const pr of others){
      const p=el('p');p.append(orderPR(pr.number),' ',pr.title);more.append(p);
    }
    main.append(more);
  }
}
