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
    r.wait=related('hard');
    r.part=related('partial');
    r.external=(r.i.externalPrereqs||[]).filter(e=>e.status!=='已合入'&&e.status!=='已交接');
    r.waitLabels=r.wait.map(p=>r.i.display?.requires?.[p.code]||p.code);
    r.waitLabels.push(...r.external.map(e=>e.contract));
    r.after=[];
  }
  for(const r of rows)if(!r.closed)for(const p of r.wait)p.after.push(r);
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
      const parents=nodes.get(id).hard.filter(k=>owners.get(k).some(r=>!r.closed));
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
  const priority=['111-1','91-0c','127-1','127-2','91-2','91B-0','129-1','129-4','118-1','117-1','122-1','121-1'];
  for(const r of rows){
    r.group=group(r);
    r.level=Math.max(...r.nodes.map(n=>level(n.id)));
    const rank=priority.indexOf(r.code);
    r.rank=rank<0?priority.length:rank;
    r.search=[r.code,r.title,r.i.t,r.b.title,r.b.id+'-'+r.i.id,r.i.display?.scope,
              ...(r.i.display?.aliases||[]),...r.i.prs.map(p=>'#'+p)].join(' ').toLowerCase();
  }
  return rows.sort((a,b)=>a.level-b.level||a.rank-b.rank);
}

const deliveries=deliveryPlan(D.batches);
const orderPages=[
  ['now','近期安排','按交付项安排先后。部分合入时，后续工作继续等待。',['active','next','ready','design','check','paused']],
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
// This prompt points at the live requirements. It never embeds the whole
// batch's instructions or treats the website snapshot as permission to start.
function itemGoal(r){
  if(r.closed)return '';
  const reference='specs/post-anticorruption-roadmap/reference/';
  const file=reference+'batches/'+r.b.id.toLowerCase()+'.md';
  const lines=[
    '本次只处理 Molis Work 的 '+r.code+'「'+r.title+'」。',
    '先读 '+file+'#'+r.i.anchor+' 的产出与前置、批次共同要求、#goal-prompt 中适用的约束，以及该项引用的需求书与验收标准。',
    '按同目录 batch-runbook.md 和决定 86 做 Step 0。用最新 origin/main、交付状态表和开放 PR 核实已做部分、实际前置与文件冲突。若原提示与新决定或逐项表冲突，先核清差异。'
  ];
  if(r.i.display?.scope)lines.push(r.i.display.scope);
  if(r.i.s==='部分合入')lines.push('仅接续未完成的范围。对照已合入的 '+r.i.prs.map(p=>'#'+p).join('、')+'，保留已完成部分。');
  const wait=r.waitLabels;
  if(wait.length)lines.push('页面记录仍需核对'+(wait.length<=6?' '+wait.join('、'):'本项所列的 '+wait.length+' 项前置')+'。逐项确认后再开始相应工作，未满足时只说明缺口与接手条件。');
  if(r.part.length)lines.push('仅推进已满足条件的部分，仍受前置限制的部分保留等待。');
  const open=D.progress[r.i.anchor]?.openPrs;
  if(open?.length)lines.push('先核对在途 PR '+open.map(p=>'#'+p).join('、')+' 的最新状态与负责人。沿用已有工作，避免重复开工。');
  if(r.group==='check'||r.group==='paused')lines.push('本次只核对状态和恢复条件，未确认前不启动实施。');
  if(r.i.kind==='定样设计')lines.push('仅做现状核查、设计与定样，不进入正式实现。');
  if(r.i.kind==='只读核查')lines.push('仅做只读核查，记录证据与差距。');
  if(r.i.kind==='验收运维'||r.i.kind==='验收')lines.push('按本项原定范围验收，分别记录工程结果、实操结果和本人验收。');
  if(r.b.stage==='S')lines.push('保留原有启动条件与授权要求。未经明确授权，不启动发行、正式服务或外部变更。');
  const record=reference+'delivery-status.json 中的 `'+r.i.anchor+'`';
  if(r.i.kind==='只读核查'||r.group==='check'||r.group==='paused'){
    lines.push('收尾只核对 '+record+'，报告现状、证据和待办，不改表。');
  }else{
    lines.push('收尾按 batch-runbook.md#delivery-status 同步交付状态。取得 PR 号后、合入前，在同一 PR 中更新 '+record+'。保留已有记录，在 prs 中追加本次编号，不重复登记。尚未开 PR 或未获写入授权时，只列出待登记内容。');
    lines.push('只交付一部分时，s 填「部分合入」，note 写清已做和剩余工作。整项满足交付要求才填「已合入」。待本人验收的另记 BACKLOG。合入后核对 main 和全景图，确认本项及下游状态与实际一致。');
  }
  lines.push('遵守仓库授权边界。仅完成本项已获授权的范围，按原标准验证并列明证据、未完部分与交接条件。到此停止，不顺带执行同批其他项或后续批次。');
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
  status.append(el('b',null,orderStatus(r)));
  if(i.who)status.append(el('span',null,i.who));
  for(const n of D.progress[i.anchor].openPrs||[])status.append(orderPR(n));
  box.replaceChildren(head,title,status);
  if(i.display?.scope&&!r.closed)box.append(el('p','order-tip',i.display.scope));
  if(!r.closed)box.append(deliveryLinks(r),goalControl(r));
  const links=el('div','links');
  const graph=el('button','d-more','本批依赖图'),original=el('a',null,'原 Goal Prompt ↗'),source=el('a',null,'交付原文 ↗');
  graph.type='button';graph.onclick=()=>setView('deps');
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
function orderStatus(r){
  const {i,group}=r;
  if(group==='active'||r.closed||group==='paused')return i.s;
  if(group==='check')return i.dependencyReview?'核对前置':'待核实';
  if(r.wait.length||r.external.length){
    const labels=r.waitLabels;
    return '等 '+labels.slice(0,2).join('、')+(labels.length>2?' 等 '+labels.length+' 项':'');
  }
  if(group==='release'||group==='service')return '核对启动条件';
  if(group==='design')return '仅设计';
  if(r.part.length)return '部分可做';
  return i.s==='部分合入'?'可继续':'可开始';
}
function orderRow(r){
  const line=el('div','order-row '+r.group),button=el('button','order-open');
  button.type='button';button.dataset.anchor=r.i.anchor;
  button.setAttribute('aria-pressed','false');button.onclick=()=>showDelivery(r);
  const text=el('span','order-title');
  text.append(el('strong',null,r.title));
  if(r.i.display?.scope&&!r.closed)text.append(el('small',null,r.i.display.scope));
  const status=el('span','order-state',orderStatus(r));
  if(r.i.s==='部分合入'&&r.wait.length)status.prepend(el('small',null,'部分合入'));
  button.append(el('span','order-id',r.code),text,status);
  line.append(button);
  const open=D.progress[r.i.anchor].openPrs;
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
  if(first)advice.push(first.wait.map(r=>r.code).join('、')+' 完成后接 '+first.code+'。');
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
