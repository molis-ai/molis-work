(() => {

  "use strict";
  const {kinds, directory: objects, matters, routeMap} = window.screening;
  const {icon: I, escapeHtml: esc, renderButton, renderMenuItem} = window.mwKit;
  const $ = selector => document.querySelector(selector);
  const root = $("#workspace"), sheet = $("#sheet"), aside = $("#beside"), menu = $("#actions"), modal = $("#dialog");
  $("#icons").innerHTML = window.mwKitSprite;
  const params = new URLSearchParams(location.search);
  const byId = id => matters.find(m => m.id === id);
  const cur = () => byId(s.id);

  const start=params.get("view")||document.body.dataset.start||"line";
  const s={face:start==="all"?"all":"line",page:"matters",id:"entry",recent:"guide",
    dir:false,fail:params.get("fail")==="1",draft:"",drafts:{},edit:null,applied:false,
    owner:null,preview:false,peek:null,picker:null,folders:new Set(),selected:null};
  const panelMatter=()=>byId(s.owner);
  const narrow=matchMedia("(max-width:760px)");
  const bodyOf=id=>s.drafts[id]??objects[id].text;
  const anchorFor=id=>`.matter[data-id="${id}"] [data-do=pin]`;
  function coverage(m) {
    const covered=new Set();
    function visit(id) {
      if(covered.has(id))return;
      covered.add(id);
      objects[id].children?.forEach(visit);
    }
    m.links.forEach(visit);
    return covered;
  }
  const pending=m=>(m.suggestions||[]).filter(a=>!a.skipped && !coverage(m).has(a.id));

  const groupOrder = ["现在", "接下来", "等别人", "已完成"];
  const itemGroup = item => item.done ? "已完成" : item.group;
  const others = () => matters.filter(m => m.id!==s.id && !m.done);
  const attrs = (act, value="", extra={}) => ({"data-do":act, "data-key":value,...extra});
  const btn = (act, label, icon, key="", variant="secondary", extra={}) =>
    renderButton({label, icon, variant, size:"sm",attrs:attrs(act,key,extra)});
  const tool = (act, label, icon, key="", extra={}) =>
    renderButton({label, icon, variant:"ghost",size:"sm",iconOnly:true,attrs:attrs(act,key,{title:label,...extra})});
  const item = (act, label, iconName, key="", extra={}) => renderMenuItem({label, iconName, attrs:attrs(act,key), ...extra});
  const keyOf = (act,key="") => `[data-do="${act}"][data-key="${key}"]`;
  const saveScroll = new Map();
  const viewKey=()=>s.page==="matters"?s.face:s.page;
  const goTo = (selector, preventScroll=false) => {
    if (!selector) return;
    const el = typeof selector === "string" ? $(selector) : selector;
    el?.focus({preventScroll});
  };
  let menuTrigger, dialogTrigger, undo, toastTimer, createNumber=0;
  const pop = (trigger, html, name) => {
    menuTrigger = trigger;
    menu.innerHTML=html;
    menu.setAttribute("aria-label", name);
    menu.showPopover();
    const r=trigger.getBoundingClientRect(), w=menu.offsetWidth, h=menu.offsetHeight;
    menu.style.left = Math.max(8,Math.min(innerWidth-w-8,r.left + (r.left>innerWidth/2?r.width-w:0)))+"px";
    menu.style.top = Math.max(8,Math.min(innerHeight-h-8, r.bottom+6+h<innerHeight ? r.bottom+6 : r.top-h-6))+"px";
    trigger.setAttribute("aria-expanded","true");
    goTo(menu.querySelector("button:not(:disabled)"),true);
  };
  menu.addEventListener("beforetoggle", e=>{
    if(e.newState==="closed") menuTrigger?.setAttribute("aria-expanded","false");
  });
  menu.onkeydown=e=>{
    const options = [...menu.querySelectorAll("button:not(:disabled)")];
    const n=options.indexOf(document.activeElement);
    if (e.key==="Escape") {e.preventDefault(); menu.hidePopover(); goTo(menuTrigger,true);}
    if(["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
      e.preventDefault();
      goTo(options[e.key==="Home"?0:e.key==="End"?options.length-1:(n+options.length+(e.key==="ArrowUp"?-1:1))%options.length]);
    }
  };
  function tell(words, reverse, action="撤销") {
    clearTimeout(toastTimer);
    const el=$("#notice");
    el.hidden=false;
    undo=reverse;
    el.innerHTML=`<span>${esc(words)}</span>${reverse ? `<button type="button" data-do="undo">${esc(action)}</button>`:""}`;
    toastTimer=setTimeout(()=>{if(!el.matches(":focus-within,:hover")) el.hidden=true;},reverse?7600:3300);
  }
  function glyph(id) {
    const obj=objects[id], kind=kinds[obj.type];
    return `<i class="kind" data-kind="${obj.type}" style="--tone:var(--hue-${kind.hue});--tint:var(--hue-${kind.hue}-soft)" aria-hidden="true">${obj.type==="map"?routeMap(true):I(kind.icon)}</i>`;
  }

  function head() {
    const tab=(id,name)=>`<button class="mw-toggle${s.face===id?" is-current":""}" data-do="face" data-key="${id}" aria-pressed="${s.face===id}">${name}</button>`;
    return `<div class="head"><div><strong>今天</strong><time>12 月 24 日，周四</time></div>
      <div class="head-tools"><div class="mw-toggle-group" role="group" aria-label="查看事项">${tab("line","顺着做")}${tab("all","全部")}</div>${tool("new","记一件事","plus")}</div></div>`;
  }
  function pinProps(m) {
    return `data-do="pin" data-key="${m.id}" aria-controls="beside" aria-expanded="${s.owner===m.id}"`;
  }
  function clasp(m) {
    const n=m.links.length,attention=pending(m).length>0;
    return `<button class="clasp" ${pinProps(m)} aria-label="${esc(m.name)}的关联内容，${n} 项${attention?"，有建议":""}">${I(n?"paperclip":"plus")}<span>${n||"关联"}</span>${attention?`<i></i>`:""}</button>`;
  }
  function nameLine(m,primary=false) {
    const caption=primary?`<h1 class="subject" tabindex="-1"><button ${pinProps(m)}>${esc(m.name)}</button></h1>`:`<button class="row-name" ${pinProps(m)}>${esc(m.name)}</button>`;
    return `<div class="title-line" data-hover="${m.id}">${caption}
      <span class="grow"></span>${primary?"":`<time>${esc(m.due)}</time>`}${clasp(m)}
      ${tool("matter-menu",`${m.name}的操作`,"more",m.id,{"aria-haspopup":"menu"})}</div>`;
  }
  function compactRow(m,mode="") {
    return `<div data-id="${m.id}" class="matter step ${mode} ${m.done?"finished":""}"><i class="point">${m.done?I("check"):""}</i>${nameLine(m)}</div>`;
  }
  function review() {
    const editing=s.edit!==null;
    const words=editing?s.edit:bodyOf("reminder");
    return `<div class="review">
      <div class="brief">${s.applied?`已更新<button data-do="open" data-key="guide">${I("note")}周六入场指引${I("external")}</button>`:`<button data-do="peek" data-key="letter">${I("mail")}场地通知</button>南门周六封闭，助理建议改从东门入场。`}</div>
      <button class="park" data-do="peek" data-key="map" aria-label="查看东门入场路线图">${routeMap()}<span>${I("maximize")}</span></button>
      ${editing?`<textarea id="amend" aria-label="修改入场提醒" rows="4" spellcheck="false">${esc(words)}</textarea>`:
        `<p class="draft-copy">${esc(words)}</p>`}
      <div class="major">${editing?`${btn("save-revision","保存修改","check","","primary")}${btn("cancel-revision","取消",null,"","ghost")}`:
        s.applied?`${btn("finish","标为完成","check","entry","primary")}${btn("open","查看指引","note","guide","ghost")}`:
        `${btn("apply","更新入场指引","check","","primary")}${`<button class="quiet adjust" data-do="revise">${I("edit")}修改</button>`}`}
        ${editing?"":`<div class="grow"></div>${`<button class="quiet later" data-do="later">${I("clock")}稍后</button>`}`}</div>
    </div>`;
  }
  function taskBody(m) {
    const id=m.links.find(k=>objects[k].type!=="denied");
    const name=m.primary===id&&m.action?m.action:id?"打开"+kinds[objects[id].type].name:"添加关联";
    return `${m.body?`<p class="summary">${esc(m.body)}</p>`:""}<div class="major">
      ${btn(id?"open":"pick-side",name,id?"external":"plus",id||m.id,"primary")}${btn("finish","标为完成","check",m.id,"ghost")}<span class="grow"></span>${btn("later","稍后","clock","","ghost")}</div>`;
  }
  function line() {
    const m=cur(), done=matters.filter(t=>t.done), queue=others().filter(t=>t.group!=="等别人"),later=others().filter(t=>t.group==="等别人");
    return `<div class="timeline">
      ${done.slice(-1).map(t=>compactRow(t,"past")).join("")}
      ${m.done?`<h1 class="subject">今天的事都办完了</h1>`:`<section class="matter step now" data-id="${m.id}">
        <i class="point"></i><div class="lead"><strong>${esc(m.id==="entry"&&!s.applied?"等你确认":m.lead)}</strong><span>${esc(m.due)}</span></div>
        ${nameLine(m,true)}
        ${m.id==="entry"?review():taskBody(m)}
      </section>`}
      ${queue.slice(0,2).map(t=>compactRow(t,"next")).join("")}
      <div class="step stop"><i class="point">${I("flag")}</i>今天先做到这里</div>
      ${[...queue.slice(2),...later].map(t=>compactRow(t,"later-step")).join("")}
    </div>`;
  }
  function all() {
    return `<div class="groups">${groupOrder.map(g=>{
      const rows=matters.filter(m=>itemGroup(m)===g);
      return rows.length?`<section class="group"><h2>${g}</h2>${rows.map(m=>compactRow(m,"group-row")).join("")}</section>`:"";
    }).join("")}</div>`;
  }
  function readingTrail(){
    const m=byId(s.source||s.id);
    return `<div class="crumb"><button class="quiet trail" data-do="return">${I("chevron-left")}<span>返回事项流</span></button>
      <div class="doc-clasp" data-hover="${m.id}">${clasp(m)}</div></div>`;
  }
  function content(id, preview=false) {
    if(objects[id].type==="folder")return folderView(id,preview);
    const obj=objects[id], title=esc(obj.title), subtitle=[obj.by,obj.note,obj.when].filter(Boolean).join(" · ");
    const prose=(s.drafts[id]??obj.text??"").split("\n\n").map(p=>p.length<10 && !p.includes("\n")?`<h3>${esc(p)}</h3>`:`<p>${esc(p)}</p>`).join("");
    const table=obj.data?`<table>${obj.data.map(row=>`<tr>${row.map(cell=>`<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</table>`:"";
    const thread=obj.replies?.map(([name,text])=>`<h4>${esc(name)}</h4><p>${esc(text)}</p>`).join("")??"";
    const body=obj.type==="page"&&!preview
      ?`<div class="editor" contenteditable="plaintext-only" role="textbox" aria-label="文稿正文" aria-multiline="true" spellcheck="false" data-editor="${id}">${esc(s.drafts[id]??obj.text)}</div>`
      :`${obj.type==="map"?routeMap():""}${table}${prose}${thread}`;
    return `<article class="reading${preview?" compact":""}"><h1 tabindex="-1">${title}</h1>
      <div class="metadata">${esc(subtitle)}<span id="${preview?"review":"save"}-state">${s.drafts[id]!==undefined?" · 样稿中已修改":""}</span></div>
      ${body}</article>`;
  }
  function folderView(id,preview) {
    const dir=objects[id];
    return `<article class="reading folder-view${preview?" compact":""}">
      <h1 tabindex="-1">${I("folder-open")}${esc(dir.title)}</h1>
      <div class="metadata">${esc(dir.by)} · ${dir.children.length} 项</div>
      ${dir.children.map(child=>`<button class="folder-row" data-do="${preview?"into":"open"}" data-key="${child}">
        ${glyph(child)}<span>${esc(objects[child].title)}</span>${I("chevron-right")}</button>`).join("")}
    </article>`;
  }


  function resource(id,depth=0) {
    const o=objects[id],dir=o.children,open=dir&&s.folders.has(id),denied=o.type==="denied";
    const toggle=dir?` aria-expanded="${open}"`:"";
    return `<div class="resource ${dir?"folder":""} ${s.selected===id?"new-link":""}" data-object="${id}">
      <button class="resource-main" data-do="${dir?"branch":"peek"}" data-key="${id}"${toggle}${denied?" disabled":""} title="${esc(o.title)}">
        ${glyph(id)}<span>${esc(o.title)}</span>${dir?`<small>${dir.length} 项</small>${I(open?"chevron-down":"chevron-right")}`:s.page===id?"<small>正在查看</small>":""}
      </button>
      ${depth?"":tool("object-menu",`${o.title}的操作`,"more",id,{"aria-haspopup":"menu"})}</div>
      ${open?`<div class="children">${dir.map(k=>resource(k,depth+1)).join("")}</div>`:""}`;
  }
  function suggestions(m) {
    const list=pending(m);
    return list.length?`<section class="proposals"><h3>${I("sparkles")}建议关联</h3>
      ${list.map(({id,reason})=>`<div class="proposal">
        <button class="proposal-title" data-do="peek" data-key="${id}">${glyph(id)}<span>${esc(objects[id].title)}</span>${I("chevron-right")}</button>
        <p>${esc(reason)}</p><div class="decisions">${btn("accept","关联","plus",id)}${btn("skip","忽略",null,id,"ghost")}</div>
      </div>`).join("")}</section>`:"";
  }
  function materials(m) {
    const made=m.links.filter(id=>objects[id].madeFor===m.id);
    const refs=m.links.filter(id=>!made.includes(id));
    const other=s.page==="matters"&&m!==cur()&&!m.done;
    return `${!m.links.length?`<div class="empty-folder">${I("folder-open")}<p>还没有关联内容</p>${btn("pick-side","关联文件夹或资料","plus",m.id)}</div>`:""}
      ${refs.length?`<section><h3>资料</h3>${refs.map(id=>resource(id)).join("")}</section>`:""}
      ${made.length||(m.id==="entry"&&!objects.sms)?`<section>
        <h3>成果<span class="auto">${I("sparkles")}助理自动关联</span></h3>
        ${made.map(id=>resource(id)).join("")}
        ${m.id==="entry"&&!objects.sms?`<button class="quiet generate" data-do="generate">${I("wand")}再写一版短信</button>`:""}</section>`:""}
      ${suggestions(m)}
      ${other?`<div class="other">${btn("first","先做这件","chevron-up",m.id,"ghost")}</div>`:""}`;
  }
  function choiceRows(m){
    const seen=coverage(m),{dir,query}=s.picker;
    const matches=Object.entries(objects).filter(([id,o])=>!seen.has(id)&&o.type!=="denied"&&!!o.children===dir&&
      [o.title,o.by,o.note].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
    return matches.map(([id,o])=>`<button class="choice" data-do="choose" data-key="${id}">
      ${glyph(id)}<span><strong>${esc(o.title)}</strong><small>${esc(o.by)}${dir?" · "+o.children.length+" 项":" · "+kinds[o.type].name}</small></span>${I("chevron-right")}</button>`).join("")||`<p class="none">没有可添加的${dir?"文件夹":"资料"}</p>`;
  }
  function chooseContent(m) {
    const {id,dir,query,error}=s.picker;
    if(id) {
      const o=objects[id];
      return `<div class="selection">${dir?`<article class="reading folder-view compact"><h1>${I("folder-open")}${esc(o.title)}</h1><div class="metadata">${esc(o.by)}</div>
        ${o.children.map(k=>`<div class="folder-row">${glyph(k)}<span>${esc(objects[k].title)}</span></div>`).join("")}</article>`:content(id,true)}</div>
        ${dir?`<p class="help">整个文件夹只占一项，原文件留在原处。</p>`:""}
        ${error?`<p class="error" role="alert">这次没能关联，选择已保留。</p>`:""}
        <div class="choose-actions">${btn("bind",error?"重试":dir?"关联整个文件夹":"关联到事项","link",id,"primary")}${btn("side-list","取消",null,"","ghost")}</div>`;
    }
    return `<div class="scope mw-toggle-group">${[true,false].map(d=>`<button data-do="scope" data-key="${d?"folders":"files"}" class="mw-toggle${dir===d?" is-current":""}" aria-pressed="${dir===d}">${d?"文件夹":"已有资料"}</button>`).join("")}</div>
      <label class="query">${I("search")}<input class="mw-input" id="query" type="search" autocomplete="off" aria-label="搜索" value="${esc(query)}" placeholder="${dir?"搜索文件夹":"搜索项目资料"}"></label><div id="choices">${choiceRows(m)}</div>`;
  }
  function sideCard() {
    const m=panelMatter(),id=s.peek,sub=!!id||!!s.picker,proposal=pending(m).find(a=>a.id===id);
    return `<div class="float" aria-label="${esc(m.name)}">
      <header>${sub?tool("side-list","返回","chevron-left"):""}
        <h2>${s.picker?"添加关联":id?"预览":"关联内容"}</h2><span class="grow"></span>
        ${sub?"":`<button class="quiet side-add" data-do="pick-side" data-key="${m.id}">${I("plus")}添加</button>`}
        ${tool("close-side","收起关联内容","x")}</header>
      <div class="who" title="${esc(m.name)}">${esc(m.name)}</div>
      <div class="side-scroll">${s.picker?chooseContent(m):id?content(id,true):materials(m)}</div>
      ${id?`<div class="reference-foot">${proposal?`${btn("accept","关联到事项","link",id,"primary")}${btn("skip","忽略",null,id,"ghost")}`:btn("open","打开原件","external",id)}
        ${m.links.includes(id)?tool("object-menu","更多操作","more",id,{"aria-haspopup":"menu"}):""}</div>`:""}
    </div>`;
  }
  function directoryPanel() {
    const onPage=s.page!=="matters", more=others();
    const list=onPage? [cur(),...more]:matters;
    return `<div class="dir-head"><strong>${onPage?"今天":"河畔放映会"}</strong>${tool("dir","收起目录","sidebar")}</div>
      ${onPage?`<div class="mini-line">${list.slice(0,4).map((m,i)=>`<button class="dir-row" aria-current="${i===0}" data-do="item" data-key="${m.id}">${esc(m.name)}</button>`).join("")}</div>
      <button class="quiet" data-do="return">${I("maximize")}回到事项</button>`:
      `<button class="dir-row" data-do="face" data-key="all">全部事项</button>`+
      groupOrder.map(name=>`<h4>${name}</h4>${list.filter(m=>itemGroup(m)===name).map(m=>`<button class="dir-row" data-do="item" data-key="${m.id}" aria-current="${s.id===m.id}">${esc(m.name)}</button>`).join("")}`).join("")}`;
  }
  function tabs() {
    const on=s.page==="matters";
    const tab=(key,title,icon,active)=>`<button type="button" class="page-tab" data-do="tab" data-key="${key}" aria-current="${active}" title="${esc(title)}">${I(icon)}<span>${esc(title)}</span></button>`;
    return `<div class="nav-tools">${tool("dir","目录","sidebar","",{"aria-expanded":String(s.dir)})}${tool("back","返回","chevron-left","",on&&s.face==="line"?{disabled:true}:{})}</div>
      ${tool("project","河畔放映会","home")}
      ${tab("matters","事项","flag",on)}
      ${s.recent?tab(s.recent,objects[s.recent].title,kinds[objects[s.recent].type].icon,!on):""}
      ${tool("new-tab","打开页面","plus")}<span class="grow"></span>
      ${tool("layout","视图","columns")}`;
  }
  function bar() {
    return `<div class="circles">
      <button data-do="sample" class="circle me" title="一骏 · 样稿设置" aria-label="样稿设置">骏</button>
      <button data-do="project" class="circle" title="河畔放映会" aria-label="项目与事项">${I("folder")}</button>
      <button data-do="places" class="circle" title="插件" aria-label="插件">${I("grid")}</button>
    </div>
    <form id="composer"><button type="button" class="signal" data-do="queue" aria-label="今天的事项" title="今天的事项">${I("list")}</button>
      <input type="text" data-mw-plain-input aria-label="告诉助理" id="thought" autocomplete="off" value="${esc(s.draft)}" placeholder="告诉助理，或输入 @">
      ${tool("new-tab","引用","plus")}<button type="submit" class="send" title="在样稿中试发" aria-label="试发">${I("send")}</button>
    </form>
    <div class="utilities">${tool("files","项目资料","folder-tree")}${tool("discussion","讨论","message")}${tool("find","搜索事项","search")}${tool("more","更多","more")}</div>`;
  }
  function syncFrame() {
    root.classList.toggle("has-dir",s.dir);
    $("#tabs").innerHTML=tabs();
    const dir=$("#directory");
    dir.hidden=!s.dir;dir.innerHTML=s.dir?directoryPanel():"";
    $("#bar").innerHTML=bar();
    $("#thought").oninput=e=>{s.draft=e.target.value;};
    $("#composer").onsubmit=e=>{
      e.preventDefault();
      if(!s.draft.trim()){goTo("#thought");return;}
      if (s.draft.startsWith("@")) {pick("library");return;}
      dialog("记为事项",`<p class="prompt">样稿没有连接助理。可以先把这段话记成一件事。</p>
        <input class="mw-input" aria-label="事项名称" id="new-name" value="${esc(s.draft)}">`,btn("save-item","记下",null,"draft","primary"),"#new-name");
    };
  }


  const peekTimers={};
  let recentAnchor,panelKey="",parentScroll=0;
  function refreshMarks() {
    for(const el of document.querySelectorAll("[data-do=pin]")){
      const id=el.dataset.key,m=byId(id);
      el.setAttribute("aria-expanded",String(id===s.owner));
      if(el.classList.contains("clasp")){
        const amount=m.links.length;
        el.innerHTML=I(amount?"paperclip":"plus")+`<span>${amount||"关联"}</span>`+(pending(m).length?"<i></i>":"");
        el.setAttribute("aria-label",`${m.name}的关联内容，${amount} 项${pending(m).length?"，有建议":""}`);
      }
    }
    for(const el of document.querySelectorAll(".matter")){
      el.toggleAttribute("data-current",el.dataset.id===s.owner);
    }
    const overlay=narrow.matches&&!!s.owner;
    root.classList.toggle("has-side",!!s.owner);
    aside.classList.toggle("temporary",s.preview);
    $("#shade").hidden=!overlay;
    for(const el of root.children)if(el!==aside)el.inert=overlay;
    if(overlay){aside.setAttribute("role","dialog");aside.setAttribute("aria-modal","true");}
    else{aside.removeAttribute("role");aside.removeAttribute("aria-modal");}
  }
  function renderSide(focus,show) {
    const key=s.owner+"/"+(s.peek||s.picker?.id||(s.picker?"picker":"items"));
    let top=aside.querySelector(".side-scroll")?.scrollTop||0;
    if(key!==panelKey)top=0;
    panelKey=key;
    aside.hidden=!s.owner;
    aside.innerHTML=s.owner?sideCard():"";
    refreshMarks();
    if(!s.owner)return;
    const scroll=aside.querySelector(".side-scroll");
    scroll.scrollTop=top;
    if(show)aside.querySelector(show)?.scrollIntoView({block:"nearest"});
    if(focus)goTo(aside.querySelector(focus),true);
  }
  function paint({reset=false,focus,show}={}) {
    const old=$("#scroll");
    if(old)saveScroll.set(sheet.dataset.pos,old.scrollTop);
    syncFrame();
    sheet.dataset.pos=viewKey();
    sheet.innerHTML=`${s.page==="matters"?head():""}<div id="scroll"><div class="measure">${s.page==="matters"?(s.face==="line"?line():all()):readingTrail()+content(s.page)}</div></div>`;
    $("#scroll").scrollTop=reset?0:saveScroll.get(viewKey())||0;
    renderSide();
    if(show)$(show)?.scrollIntoView({block:"nearest"});
    if(focus)goTo(focus,true);
  }
  function stopTimers() {
    clearTimeout(peekTimers.open);clearTimeout(peekTimers.close);
  }
  function hideSide() {
    stopTimers();
    Object.assign(s,{owner:null,preview:false,peek:null,picker:null,selected:null});
    recentAnchor=null;
  }
  function closeSide(focus=true) {
    const prev=s.owner,button=recentAnchor;
    hideSide();renderSide();
    if(focus&&!resumeDraft())goTo(button?.isConnected?button:$(anchorFor(prev))||$(".doc-clasp button"),true);
  }
  function showMatter(id,temporary=false,trigger=null) {
    stopTimers();
    const same=s.owner===id;
    if(temporary&&(narrow.matches||s.owner&&!s.preview||modal.open||menu.matches(":popover-open")))return;
    recentAnchor=trigger||$(anchorFor(id))||$(".doc-clasp button");
    if(same&&s.preview&&!temporary){
      s.preview=false;refreshMarks();return;
    }
    if(!same)s.selected=null;
    s.owner=id;s.preview=temporary;s.peek=null;s.picker=null;
    if(s.dir&&innerWidth<=1100){
      s.dir=false;root.classList.remove("has-dir");$("#directory").hidden=true;
    }
    renderSide(narrow.matches?"[data-do=close-side]":null);
  }
  function keepOpen(){
    stopTimers();
    if(s.preview){s.preview=false;refreshMarks();}
  }
  function peek(id,owner){
    keepOpen();
    if(s.owner!==owner)showMatter(owner);
    parentScroll=aside.querySelector(".side-scroll")?.scrollTop||0;
    s.peek=id;s.picker=null;renderSide("[data-do=side-list]");
  }
  function sideList() {
    if(s.picker?.id){
      const was=s.picker.id;
      s.picker.id=null;s.picker.error=false;
      renderSide(keyOf("choose",was),keyOf("choose",was));return;
    }
    const was=s.peek;
    s.peek=null;s.picker=null;
    renderSide(was?`.side-scroll button[data-key="${was}"]`:"[data-do=pick-side]");
    $(".side-scroll").scrollTop=parentScroll;
    if(!aside.contains(document.activeElement))goTo("#beside [data-do=close-side]",true);
  }
  function toFace(face,id,reset=false){
    hideSide();
    s.page="matters";s.dir=false;s.face=face==="all"?"all":"line";
    if(id&&face==="line")s.id=id;
    if(face==="item"){s.owner=id;if(id!==s.id&&!$(anchorFor(id)))s.face="all";}
    paint({reset,focus:face==="item"?null:".subject",show:face==="item"?anchorFor(id):null});
    if(face==="item")goTo("#beside [data-do=close-side]",true);
  }
  function resumeDraft() {
    const field=$("#amend");
    if(!field||s.edit===null)return false;
    field.focus({preventScroll:true});
    if(s.caret){
      field.setSelectionRange(s.caret.start,s.caret.end);
      field.scrollTop=s.caret.offset;
    }
    return true;
  }
  function openObject(id,owner=null) {
    if(!objects[id]||objects[id].type==="denied")return;
    if(s.page==="matters"){s.source=owner||s.id;s.savedOwner=s.preview?null:s.owner;}
    if(owner&&!narrow.matches){
      s.owner=owner;s.peek=null;s.picker=null;s.preview=false;
    }else hideSide();
    s.page=id;s.recent=id;s.dir=false;
    paint({focus:".reading h1"});
  }
  function leaveDoc(){
    if(s.page==="matters")return;
    hideSide();s.page="matters";s.dir=false;
    s.owner=s.savedOwner||null;
    paint({focus:s.owner&&!narrow.matches?anchorFor(s.owner):".subject"});
    if(narrow.matches&&s.owner)goTo("#beside [data-do=close-side]",true);
    else resumeDraft();
  }
  function scheduleClose(){
    stopTimers();
    if(s.preview)peekTimers.close=setTimeout(()=>{
      if(s.preview&&!aside.matches(":hover,:focus-within"))closeSide(false);
    },245);
  }
  document.addEventListener("pointerover",e=>{
    if(e.pointerType!=="mouse"||narrow.matches||(s.owner&&!s.preview))return;
    if(aside.contains(e.target)){stopTimers();return;}
    const t=e.target.closest("[data-hover]");
    if(!t||t.contains(e.relatedTarget))return;
    stopTimers();
    if(s.owner===t.dataset.hover)return;
    peekTimers.open=setTimeout(()=>{
      if(t.isConnected&&t.matches(":hover"))showMatter(t.dataset.hover,true,t.querySelector("[data-do=pin]"));
    },s.preview?155:275);
  });
  document.addEventListener("pointerout",e=>{
    const t=e.target.closest("[data-hover],#beside");
    if(t&&!t.contains(e.relatedTarget))scheduleClose();
  });
  document.addEventListener("pointermove",e=>{
    if(!s.preview||e.movementX<=0||!recentAnchor||aside.contains(e.target)||e.target.closest("[data-hover]"))return;
    if(e.clientX>=recentAnchor.getBoundingClientRect().right&&e.clientX<aside.getBoundingClientRect().left)scheduleClose();
  });
  document.addEventListener("scroll",e=>{if(e.target.id==="scroll"&&s.preview)closeSide(false);},true);
  window.addEventListener("blur",()=>{stopTimers();if(s.preview)closeSide(false);});
  narrow.addEventListener("change",()=>{if(s.preview)closeSide(false);else refreshMarks();});
  $("#shade").onclick=()=>closeSide();
  function dialog(title, body, actions="", focus="input") {
    dialogTrigger=menu.contains(document.activeElement)?menuTrigger:document.activeElement;
    modal.innerHTML=`<form id="pop-form">
      <header><h2 id="dialog-title">${esc(title)}</h2>${tool("cancel","关闭","x")}</header>
      ${body}
      ${actions?`<footer>${btn("cancel","取消")}${actions}</footer>`:""}
    </form>`;
    modal.showModal();goTo(modal.querySelector(focus));
    $("#pop-form").onsubmit=e=>{
      e.preventDefault();
      modal.querySelector("footer .mw-btn--primary:not(:disabled)")?.click();
    };
  }
  modal.addEventListener("click",e=>{
    if(e.target===modal)modal.close();
  });
  modal.addEventListener("close",()=>{if(dialogTrigger?.isConnected && !modal.open && document.activeElement===document.body)goTo(dialogTrigger,true);});


  function pick(mode) {
    const all=mode==="matters";
    if(s.preview||narrow.matches)closeSide(false);
    dialog(all?"搜索事项":"项目资料",`<label class="query">${I("search")}<input type="search" class="mw-input" id="search-all" aria-label="搜索" placeholder="搜索"></label><div class="results"></div>`);
    const rows=all?matters.map(m=>[m.id,m.name,I("flag")]):Object.entries(objects).filter(([,o])=>o.type!=="denied").map(([id,o])=>[id,o.title,glyph(id)]);
    const draw=()=>{
      $(".results").innerHTML=rows.filter(([,name])=>name.includes($("#search-all").value.trim())).map(([id,name,icon])=>`<button type="button" class="choice" data-do="${all?"item":"open"}" data-key="${id}">${icon}<span>${esc(name)}</span>${I("chevron-right")}</button>`).join("")||`<p class="none">没有匹配的内容</p>`;
    };
    $("#search-all").oninput=draw;draw();
  }
  function addLink(m,id,auto=false){
    if(m.links.includes(id))return;
    m.links.push(id);s.picker=null;s.peek=null;
    const target=`.resource[data-object="${id}"] button`;
    s.selected=id;
    renderSide(target,target);
    tell(auto?"已生成短信草稿并自动关联":`已关联「${objects[id].title}」`,()=>{
      m.links=m.links.filter(v=>v!==id);
      if(s.owner===m.id){s.selected=null;s.peek=null;}
      renderSide();tell(auto?"已撤销关联，草稿仍在项目资料里":"已撤销关联");
    },"撤销关联");
  }
  function removeObject(m,id){
    const index=m.links.indexOf(id);
    if(index<0)return;
    m.links.splice(index,1);
    const candidate=m.suggestions?.find(a=>a.id===id);
    if(candidate)candidate.skipped=true;
    s.peek=null;renderSide("[data-do=pick-side]");
    tell("已移出事项，原件保留",()=>{
      m.links.splice(index,0,id);
      if(candidate)candidate.skipped=false;
      renderSide();tell("已恢复关联");
    });
  }
  function generate(m) {
    if(m.id!=="entry"||objects.sms)return;
    objects.sms={title:"观影提醒短信",type:"page",when:"刚刚",by:"助理",madeFor:m.id,note:"草稿",
      text:"周六 17:30 东门签到，沿栈道步行约 5 分钟到放映草坪。南门施工，记得带上报名二维码！"};
    addLink(m,"sms",true);
  }
  function applyRevision(){
    const previous=s.drafts.guide, source=bodyOf("guide");
    if(source!==objects.guide.text){
      tell("原文已更改，请对照提醒修改指引");
      openObject("guide","entry");if(!narrow.matches)peek("reminder","entry");return;
    }
    s.drafts.guide=window.screening.guideWithRoute(bodyOf("reminder"));
    const inserted=s.drafts.guide;
    s.applied=true;paint({focus:".major [data-do=finish]"});
    tell("已更新「周六入场指引」",()=>{
      if(s.drafts.guide!==inserted){tell("已保留后来修改的内容");return;}
      s.drafts.guide=previous;s.applied=false;paint();tell("已恢复原文");
    });
  }
  function finish(id){
    const m=byId(id),old=s.id;
    m.done=!m.done;
    if(cur().done)s.id=matters.find(t=>!t.done)?.id||id;
    hideSide();paint({focus:".subject"});
    tell(m.done?"已完成「"+m.name+"」":"已重新打开",()=>{
      m.done=!m.done;s.id=old;hideSide();paint();tell("已撤销");
    });
  }
  function newItem() {
    dialog("记一件事",`<input class="mw-input" id="new-name" type="text" placeholder="你想做什么？" aria-label="事项名称" required autocomplete="off">`,
      btn("save-item","记下",null,"","primary"),"#new-name");
  }
  function saveItem(key) {
    const field=$("#new-name"),name=field.value.trim();
    if(!name){goTo(field);return;}
    const id=`new${++createNumber}`;
    matters.unshift({id,name,lead:"还没开始",due:"",body:"",group:"现在",links:[]});
    if(key==="draft")s.draft="";
    modal.close();toFace("item",id,true);
  }
  function options(button) {
    const theme=document.documentElement.dataset.resolvedTheme;
    const list=item("face","顺着做","list","line")+item("face","全部事项","flag","all")+
      item("item","当前事项","folder",s.id)+item("item","空事项","plus","party")+
      "<hr>"+item("theme",theme==="dark"?"浅色外观":"深色外观",theme==="dark"?"sun":"moon")+
      item("fail","模拟下次添加失败",null,"",{checked:s.fail})+item("reset","重置样稿","refresh");
    pop(button,`<div class="hint">交互样稿 · 仅含示例数据</div>${list}`,"样稿设置");
  }

  function act(button){
    const {do:a,key:id}=button.dataset;
    if(!a)return;
    const from=menu.contains(button)?menuTrigger:button;
    const inSide=aside.contains(from);
    if(inSide)keepOpen();
    else if(s.preview&&a!=="pin")closeSide(false);
    const owner=inSide?panelMatter():cur();
    if(menu.matches(":popover-open")){menu.hidePopover();if(menu.contains(button))goTo(menuTrigger,true);}
    if(modal.open&&["open","item"].includes(a))modal.close();
    switch(a) {
      case "pin":
        if(s.owner===id&&!s.preview)closeSide();
        else {
          showMatter(id,false,button);
          if(button.matches(":focus-visible"))goTo("#beside [data-do=pick-side]",true);
        }
        break;
      case "close-side":closeSide();break;
      case "side-list":sideList();break;
      case "peek":peek(id,owner.id);break;
      case "branch":{
        const target=keyOf("branch",id);
        if(!s.folders.delete(id))s.folders.add(id);
        renderSide(target,target);break;
      }
      case "pick-side":
        if(!s.owner||s.owner!==id)showMatter(id);
        parentScroll=$(".side-scroll").scrollTop;s.peek=null;
        s.picker={dir:true,id:null,query:""};renderSide("[data-do=side-list]");break;
      case "scope":s.picker.dir=id==="folders";s.picker.query="";renderSide(keyOf("scope",id));break;
      case "choose":s.picker.id=id;renderSide("[data-do=bind]");break;
      case "bind":
        if(s.fail){s.fail=false;s.picker.error=true;renderSide("[data-do=bind]","[data-do=bind]");}
        else addLink(owner,id);break;
      case "accept":addLink(owner,id);break;
      case "skip":{
        const suggestion=pending(owner).find(t=>t.id===id);
        suggestion.skipped=true;s.peek=null;renderSide("[data-do=pick-side]");
        tell("已忽略建议",()=>{suggestion.skipped=false;renderSide();tell("已恢复建议");});break;
      }
      case "generate":generate(owner);break;
      case "object-menu":
        pop(button,(objects[id].type!=="denied"?item("open","打开原件","external",id)+"<hr>":"")+item("remove","移出事项","minus",id),"操作");break;
      case "remove":removeObject(owner,id);break;
      case "open":openObject(id,inSide?owner.id:(button.closest(".matter")?s.id:null));break;
      case "tab":id==="matters"?leaveDoc():openObject(id);break;
      case "return":leaveDoc();break;
      case "back":if(s.page!=="matters")leaveDoc();else toFace("line");break;
      case "dir":s.dir=!s.dir;if(s.dir&&innerWidth<=1100)hideSide();paint({focus:s.dir?"#directory [data-do=dir]":"#tabs [data-do=dir]"});break;
      case "face":toFace(id);break;
      case "item":toFace("item",id);break;
      case "first":toFace("line",id,true);break;
      case "matter-menu": {
        const m=byId(id);
        pop(button,(m===cur()||m.done?"":item("first","先做这件","chevron-up",id))+
          item("finish",m.done?"重新打开":"标为完成",m.done?"undo":"check",id),"事项操作");break;
      }
      case "apply":applyRevision();break;
      case "revise":s.caret=null;s.edit=bodyOf("reminder");paint({focus:"#amend",show:"#amend"});break;
      case "save-revision":
        if(!s.edit.trim()){goTo("#amend");tell("请先填写入场提醒");return;}
        s.drafts.reminder=s.edit.trim();s.edit=null;paint({focus:"[data-do=apply]"});break;
      case "cancel-revision":s.edit=null;paint({focus:"[data-do=revise]"});break;
      case "finish": finish(id);break;
      case "new":newItem();break;
      case "save-item":saveItem(id);break;
      case "cancel":modal.close();break;
      case "undo":$("#notice").hidden=true;undo?.();break;
      default:utility(button,a,id);
    }
  }
  function utility(button,a,id){
    switch(a){
      case "project":case "queue":
        pop(button,`<div class="hint">河畔放映会</div>${item("face","全部事项","list","all")}${item("new","记一件事","plus")}<hr>`+
          matters.filter(m=>!m.done).slice(0,7).map(m=>item("item",m.name,"flag",m.id)).join(""),"项目与事项");break;
      case "more":
        pop(button,item("files","项目资料","folder-tree")+item("discussion","讨论","message")+item("find","搜索事项","search"),"更多工具");break;
      case "layout":pop(button,item("face","顺着做","list","line")+item("face","全部事项","flag","all"),"视图");break;
      case "places":case "new-tab":
        pop(button,item("face","事项","flag","all")+item("files","项目资料","folder-tree")+item("discussion","讨论","message")+"<hr>"+
          Object.keys(objects).filter(id=>objects[id].type==="page").map(id=>item("open",objects[id].title,kinds[objects[id].type].icon,id)).join(""),"打开页面");break;
      case "files":pick("library");break;
      case "discussion":openObject("light");break;
      case "find":pick("matters");break;
      case "later":
        pop(button,item("delay","下午再看","clock","今天下午")+item("delay","明天再看","calendar","明天"),"先放一放");break;
      case "delay": {
        const current=cur(), old=current.due, group=current.group, lead=current.lead;
        current.due=id;current.group="等别人";current.lead="先放一放";
        toFace("line",others()[0]?.id||current.id,true);
        tell(`已放到${id}`,()=>{Object.assign(current,{due:old,group,lead});toFace("line",current.id,true);});break;
      }
      case "sample":options(button);break;
      case "fail":s.fail=!s.fail;tell(s.fail?"下次添加将模拟失败":"已关闭失败模拟");break;
      case "theme": {
        const html=document.documentElement,mode=html.dataset.resolvedTheme==="dark"?"light":"dark";
        html.dataset.theme=mode;html.dataset.resolvedTheme=mode;break;
      }
      case "reset":location.reload();break;
    }
  }

  document.addEventListener("click",e=>{
    const button=e.target.closest("button[data-do]");
    if(button&&!button.disabled)act(button);
  });
  document.addEventListener("input",e=>{
    if(e.target.id==="query"&&s.picker){
      s.picker.query=e.target.value;$("#choices").innerHTML=choiceRows(panelMatter());return;
    }
    if(e.target.id==="amend"){s.edit=e.target.value;return;}
    if(!e.target.matches("[data-editor]"))return;
    s.drafts[e.target.dataset.editor]=e.target.innerText;
    $("#save-state").textContent=" · 样稿中已修改";
    if(s.peek===s.page)renderSide();
  });
  document.addEventListener("keydown",e=>{
    if(modal.open||menu.matches(":popover-open")||e.defaultPrevented||e.isComposing)return;
    if(e.key==="Escape"){
      if(s.peek||s.picker)sideList();
      else if(s.owner)closeSide(!s.preview);
      else if(s.dir){s.dir=false;paint({focus:"#tabs [data-do=dir]"});}
      else if(s.page!=="matters")leaveDoc();
      else if(s.edit!==null){s.edit=null;paint({focus:"[data-do=revise]"});}
    }
    if((e.metaKey||e.ctrlKey)&&e.key==="k"){e.preventDefault();pick("matters");}
  });
  document.addEventListener("focusout",e=>{
    if(e.target.id==="amend")s.caret={start:e.target.selectionStart,end:e.target.selectionEnd,offset:e.target.scrollTop};
  });
  document.addEventListener("pointerdown",e=>{
    if(aside.contains(e.target))keepOpen();
    if(s.dir&&innerWidth<=1100&&!modal.open&&!e.target.closest("#directory,#actions,[data-do=dir]")){
      s.dir=false;root.classList.remove("has-dir");$("#directory").hidden=true;
      $("#tabs [data-do=dir]").setAttribute("aria-expanded","false");
    }
  });
  for(const m of matters)m.primary=m.links[0];
  if(["item","pinned","folder","empty","review"].includes(start))s.owner=start==="empty"?"party":"entry";
  if(start==="folder")s.picker={query:"",dir:true,id:null};
  if(start==="review")s.peek="letter";
  paint();

})();
