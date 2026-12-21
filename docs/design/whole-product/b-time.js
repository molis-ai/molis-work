/* 122-1 · 只在样稿中模拟来源对象、项目板与空间授权。 */
{
  Object.assign(JA, {"Organize matters":"事項を整理","Entry guide":"入場案内","Signup page":"申込ページ","Editor":"編集","Producer":"制作","Developer":"開発者","Save this setup":"この配置を保存"});
  const project = () => WS()[S.m].p || S.m;
  const groups = () => [L("现在", "Now", "今"), L("接下来", "Next", "次"), L("等别人", "Waiting", "返事待ち")];
  const kinds = () => [L("轻事项", "Note", "メモ"), L("待办", "To-do", "ToDo"), L("日程", "Event", "予定"), "Issue"];
  const demo = (status = "") => ({
    status, draft: "", editing: false, timeline: false, by: 0, menu: "", scope: [], across: false, dismissed: [], links: [],
    order: ["guide","signup","venue","feedback","boat","film"], group: {venue: 2, feedback: 1, boat: 1},
    types: {}, added: {}, pin: {}, custom: []
  });
  const state = () => ((F().matters ??= {})[project()] ??= demo());
  const names = () => [...groups(), ...state().custom.map(esc)];
  const visibleSource = p => F().matters?.[p]?.status !== "off";
  const items = () => {
    const s = state(), here = project(), status = ["off","load","error"].includes(s.status);
    if (status) return [];
    const docs = L("文稿", "Document", "文書"), chat = L("对话", "Conversation", "会話");
    const data = {
      guide: ["p:river", L("更新入场指引", "Update the entry guide", "入場案内を更新"), docs, 1, L("核对第二段", "Check paragraph two", "第2段落を確認"), "m:guide", 0, 2],
      signup: ["p:river", L("报名页加场次选择", "Add sessions to signup", "申込時に回を選べるようにする"), chat, 3, L("等入场时间", "Waiting for entry time", "入場時刻待ち"), "m:signup", 1, 2],
      venue: ["p:river", L("确认露台借用时间", "Confirm terrace hours", "テラスの利用時間を確認"), "", null, L("给场地方的信", "Letter to the venue", "会場への手紙"), "", 1, 3],
      feedback: ["p:river", L("试映反馈汇总", "Preview feedback", "試写の感想をまとめる"), "", 2, "", "", 3, 1],
      boat: ["p:boat", L("校对节目单", "Proof the programme", "プログラムを校正"), docs, 1, L("片尾名单", "End credits", "エンドロール"), "", 2, 2],
      film: ["p:me", L("整理片单 2027", "Films for 2027", "2027年の作品一覧"), "", null, "", "", 1, 2]
    };
    return s.order.flatMap(k => {
      if (s.status === "empty" && !s.added[k]) return [];
      const [p, title, type, who, step, target, start, span] = data[k] || [here, esc(s.added[k]), "", null, "", "", 0, 1];
      if (p !== here && !(here === "p:me" && s.across && visibleSource(p) && s.scope.includes(p))) return [];
      return [{k, p, title, type, who, step, target, start, span, group:s.group[k] || 0}];
    });
  };
  const offers = () => {
    const s = state(), has = k => items().some(x => x.k === k);
    if (!has("guide") || !has("signup")) return [];
    const pair = has("boat") && project() === "p:me";
    if (s.across && !pair) return [];
    return pair ? [
      ["gear", L("周六下午，两个项目都要用投影仪", "Both projects need the projector on Saturday", "土曜は両方のプロジェクトで映写機を使用"),
        L("纸船工作室 16:00 结束，放映会 15:30 开始布场。", "Paper Boat finishes at 16:00. Setup starts at 15:30.", "紙舟スタジオは16時まで。上映会の設営は15時半から。"),
        L("关联两项安排", "Link bookings", "予定を関連付ける"), L("设备占用有重叠", "Booking overlap", "機材の重複")]
    ] : [
      ["file",L("两段对话都在改入场指引", "Two conversations are editing the guide", "二つの会話で案内を編集中"),
        L("报名页还在用旧的开门时间。先定指引，再改报名页。", "Signup still has the old opening time. Finish the guide first.", "申込ページは古い開場時刻のまま。先に案内を確定します。"),
        L("让报名页等它", "Make signup wait", "申込を後にする"), L("报名页等入场指引", "Signup waits for the guide", "申込は案内待ち")],
      ["time", L("露台还没定，场次怎么排？", "Terrace hours affect the schedule", "テラスの時間が未定です"),
        L("场地确认后，才能排好夜场。", "The evening slot depends on the venue.", "夜の回は会場の返事待ちです。"),
        L("关联场地确认", "Link the venue", "会場と関連付ける"), L("夜场等场地确认", "Evening slot waits for venue", "夜の回は会場待ち")]
    ];
  };
  function renderOffers() {
    const s = state(), all = offers(), next = all.find(([k]) => !s.dismissed.includes(k) && !s.links.includes(k));
    const linked = all.filter(([k]) => s.links.includes(k)).map(([k,,,,t]) => `<div class="fx wrap sm">${I("check")}${t}${bt(L("解除","Unlink","解除"),"lineLink",k,"s q")}</div>`).join("");
    if (!next) return linked;
    const [k,title,why,accept] = next;
    return linked + `<div class="box fx wrap" style="margin:12px 0"><div style="flex:1 1 236px"><div class="b">${title}</div><div class="low sm">${why}</div></div>${bt(accept,"lineLink",k,"s")}${bt(L("略过","Skip","見送る"),"linePass",k,"s q")}</div>`;
  }
  A.lineLink = k => {
    const s = state();
    if (!offers().some(row => row[0] === k)) return;
    if (s.links.includes(k)) { s.links = s.links.filter(x => x !== k); s.dismissed.push(k); }
    else s.links.push(k);
    draw();
  };
  A.linePass = k => { state().dismissed.push(k); draw(); };
  const showScope = () => {
    if (project() !== "p:me") return "";
    const s = state(), title = L("空间配置 · 跨空间", "Space settings · Include projects", "スペース設定 · 横断表示");
    return `<div class="fx wrap sm" style="margin-block:12px">${title}${sw(s.across,"lineScope","",title)}${s.across ? ["p:river","p:boat"].filter(visibleSource).map(p => bt((s.scope.includes(p)?I("check"):"")+WS()[p].t, "lineScope",p,"s", `aria-pressed="${s.scope.includes(p)}"`)).join(""):""}</div>`;
  };
  A.lineScope = p => {
    const s = state();
    if (!p) { s.across = !s.across; s.scope = []; }
    else if (s.across && visibleSource(p)) s.scope = s.scope.includes(p) ? s.scope.filter(x => x !== p) : s.scope.concat(p);
    s.links = []; s.dismissed = []; s.menu = ""; S.pop = null; draw();
    $(`[data-a=lineScope][data-v="${p}"]`)?.focus();
  };
  const groupKey = r => state().across ? r.p : state().by===1 ? r.who : state().by===2 ? progress(r)[0] : r.group;
  const groupName = r => {
    const s=state();
    if (s.across) return WS()[r.p].t;
    if (s.by===1) return r.who===null ? L("我","Me","自分") : ROLES()[r.who][0];
    if (s.by===2) return progress(r)[1];
    return names()[r.group];
  };
  const progress = r => r.k === "guide" ? isDone("guide") ? ["ok", L("办完","Done","完了")] : ["you",L("待确认","Review","確認待ち")] :
    r.step ? ["run", L("在办","Running","作業中")] : ["", L("未开始","Next","未着手")];
  const canMove = () => !state().by && !state().across && !state().timeline;
  const ordered = () => items().sort((a,b) => a.group-b.group || +!!state().pin[b.k] - +!!state().pin[a.k]);
  const row = r => {
    const s = state(), [mark, status] = progress(r), local = project() === r.p, key = r.k;
    const title = r.target && local ? bt(r.title, "ws",r.target,"s q",'style="max-width:100%;white-space:normal;height:auto;min-height:32px;text-align:left;padding:3px 6px;overflow-wrap:anywhere"') : r.title;
    const type = r.type || kinds()[s.types[key] || 0], menu = local && (!r.type || canMove()) ? bt(type + I("down"),"lineMenu",key,"s q",`id="ml-${key}" aria-label="${r.title} · ${type}"`) : type;
    const first = `<td style="overflow-wrap:anywhere;width:42%">${s.pin[key] ? I("pin") : ""}${title}</td>`;
    if (s.timeline) return `<tr>${first}<td colspan="4"><div style="display:grid;grid-template-columns:repeat(4,1fr)"><span class="el" style="grid-column:${r.start+1}/span ${r.span};border-radius:8px;background:var(--hov2);padding:5px">${mark?st(mark):""} ${r.step || status}</span></div></td></tr>`;
    return `<tr data-ml="${key}" ${canMove()?'draggable="true"':""}>${first}<td><span class="fx sm">${mark?st(mark):""}${status}</span></td><td class="hidn">${r.who===null ? L("我","Me","自分") : who(r.who)}</td><td class="hidn low sm">${r.step}</td><td>${menu}</td></tr>`;
  };
  const addForm = () => {
    const s = state(), label = s.editing === "group" ? L("组名","Group name","グループ名") : L("事项名","Matter name","事項名");
    return s.editing ? `<div class="fx wrap"><input class="tx" style="min-width:100px;flex:1" id="ml-title" aria-label="${label}" placeholder="${label}" value="${esc(s.draft)}">${bt(L("取消","Cancel","キャンセル"),"lineEdit","","s q")}${bt(L("添加","Add","追加"),"lineSave","","p s")}</div>` :
      bt(I("plus")+L("添加事项","Add a matter","事項を追加"),"lineEdit","matter","q") + (canMove()?bt(L("新建组","New group","グループを追加"),"lineEdit","group","q"):"");
  };
  REG.lines.render = id => {
    const s = state(), rows = ordered(), tabs = [L("按组","By group","グループ"), L("按经手人","By person","担当者"), L("按状态","By status","状態")];
    const head = `${hd(id)}<div class="sc"><div class="fx wrap"><h1 class="pg">${meta(id).t}</h1><span class="sp"></span>${seg(s.timeline?"time":"table",[["table",L("表格","Table","表")],["time",L("时间线","Timeline","時間軸")]],"lineView")}</div>${showScope()}`;
    const msg = {load:L("正在读取事项…","Loading matters…","読み込み中…"),off:L("已无权查看这个项目。","Access to this project ended.","このプロジェクトは閲覧できません。"),error:L("没读到事项。","Couldn’t load matters.","読み込めませんでした。")}[s.status];
    if (msg) return head + `<div role="status" class="box fx wrap">${msg}${s.status==="off"?bt(L("返回个人空间","Back to Personal","個人スペースに戻る"),"ws","p:me"):bt(s.status==="load"?L("模拟读完","Simulate completion","読み込みを再現"):L("重试","Retry","再試行"),"lineRead")}</div></div>`;
    const cols = s.timeline ? [L("周四","Thu","木"),L("周五","Fri","金"),L("周六","Sat","土"),L("周日","Sun","日")] : [L("状态","Status","状態"),L("经手","Owner","担当"),L("停在","Last step","前回"),L("类型","Type","種類")];
    const sections = new Map();
    for (const item of rows) {
      const key=groupKey(item);
      if (!sections.has(key)) sections.set(key,[]);
      sections.get(key).push(item);
    }
    const body = [...sections.values()].map(list => `<tr><td colspan="5" class="low sm" style="padding:14px 0 4px">${groupName(list[0])}</td></tr>`+list.map(row).join("")).join("");
    return head + (s.across ? "" : bt(tabs[s.by]+I("redo"),"lineBy","","q s")) + renderOffers() +
      (rows.length ? `<table class="tb"><thead><tr><th>${L("事项","Matter","事項")}</th>${cols.map((c,i)=>`<th class="${!s.timeline && (i===1||i===2)?"hidn":""}">${c}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>` : `<p class="low">${L("还没有事项，先记个名字。","Start with a name.","名前を付けて始めましょう。")}</p>`) + `<div class="fx wrap" style="margin:16px 0">${addForm()}</div></div>`;
  };
  A.lineRead = () => { state().status = ""; draw(); };
  A.lineBy = () => { const s = state(); s.by = (s.by + 1) % 3; draw(); $("[data-a=lineBy]").focus(); };
  A.lineView = v => { state().timeline = v === "time"; draw(); $(`[data-a=lineView][data-v="${v}"]`).focus(); };
  A.lineEdit = v => { const s = state(); s.editing = v; s.draft = ""; draw(); $(v?"#ml-title":"[data-a=lineEdit]")?.focus(); };
  A.lineSave = () => {
    const s = state(), title = s.draft.trim();
    if (!title) return $("#ml-title").focus();
    if (s.editing === "group") { s.custom.push(title); toast(L("从事项菜单移入这组","Move items here from their menus","各項目からこのグループに移動できます")); }
    else { const k = "new"+s.order.length; s.added[k] = title; s.order.push(k); }
    A.lineEdit("");
  };
  document.addEventListener("input",e=>{if(e.target.id==="ml-title")state().draft=e.target.value;});
  A.lineMenu = k => { state().menu = k; $("#ml-"+k)?.scrollIntoView({block:"center"}); A.pop("at|matter"); $("#pop button")?.focus(); };
  const finish = k => { S.pop = null; draw(); $("#ml-"+k)?.focus(); };
  POPS.matter = () => {
    const s = state(), k = s.menu, r = items().find(x=>x.k===k);
    const option = (n,v) => rw({n,a:"lineChange",v});
    let h = "";
    if (r && !r.type) h = s.types[k] ? option(L("变回轻事项，保留原对象","Detach and keep original","元の項目を残しメモに戻す"),"type0") :
      gh(L("变成","Turn into","変換先")) + kinds().slice(1).map((n,i)=>option(n,"type"+(i+1))).join("");
    if (r && canMove()) h += "<hr>"+option(s.pin[k]?L("取消置顶","Unpin","固定解除"):L("置顶","Pin","固定"),"pin")+
      gh(L("移到","Move to","移動先"))+names().map((n,i)=>i!==r.group?option(n,"group"+i):"").join("");
    return {at:"#ml-"+k,right:1,w:275,h:h || gh(r?.step || L("没有更多操作","No other actions","操作はありません"))};
  };
  A.lineChange = v => {
    const s = state(), k = s.menu, r = items().find(x=>x.k===k);
    if (!r || r.p !== project()) return finish(k);
    if (v.startsWith("type")) s.types[k] = +v.slice(4);
    if (v==="pin") s.pin[k]=!s.pin[k];
    if (v.startsWith("group")) s.group[k]=+v.slice(5);
    finish(k);
  };
  const move = (from,to) => {
    const s = state(), list=ordered(), a=list.find(r=>r.k===from), b=list.find(r=>r.k===to);
    if(!canMove() || !a || !b || a.group!==b.group || !!s.pin[from]!==!!s.pin[to]) return;
    const pos=s.order.indexOf(to); s.order.splice(s.order.indexOf(from),1); s.order.splice(pos,0,from); finish(from);
  };
  document.addEventListener("keydown", e=>{
    if (e.isComposing || e.keyCode===229) return;
    if(e.target.id==="ml-title" && ["Enter","Escape"].includes(e.key)) {e.preventDefault();e.stopPropagation(); e.key==="Enter"?A.lineSave():A.lineEdit("");}
    if(S.pop==="at|matter" && e.key==="Escape"){e.stopPropagation();finish(state().menu);}
    if(e.altKey && ["ArrowDown","ArrowUp"].includes(e.key) && e.target.closest?.("[data-ml]")){
      e.preventDefault(); const k=e.target.closest("[data-ml]").dataset.ml, rows=ordered();move(k,rows[rows.findIndex(r=>r.k===k)+(e.key==="ArrowDown"?1:-1)]?.k);
    }
  },true);
  let dragging;
  document.addEventListener("dragstart",e=>{const r=e.target.closest?.("[data-ml][draggable]");if(r){e.stopPropagation();dragging=r.dataset.ml;e.dataTransfer.setData("text/plain",dragging);}},true);
  document.addEventListener("dragover",e=>{if(dragging && e.target.closest?.("[data-ml]"))e.preventDefault();});
  document.addEventListener("drop",e=>{const r=e.target.closest?.("[data-ml]");if(dragging && r){e.preventDefault(); move(dragging,r.dataset.ml);}dragging=null;});
  document.addEventListener("dragend",()=>dragging=null);
  const scene = (patch={},m="p:river") => () => {F().matters={[m]:Object.assign(demo(),structuredClone(patch))}; one("lines",{m});};
  const personal = () => scene({across:true,scope:["p:river","p:boat"]},"p:me")();
  batch("122-1", () => ({n:L("主线","Matters","事項"),s:[
    ["lines",L("整理主线","Organize","整理"),L("模拟 · 只列在办或有交办的对话","Demo · Active work and handoffs only","デモ · 作業中と引き継ぎだけ"),scene()],
    ["lines-group",L("换个分法","Group","分類"),L("按经手人或状态临时看","Regroup without losing order","元の順を維持"),scene({by:1})],
    ["lines-time",L("时间线","Timeline","時間軸"),L("同一张表，换成时间看","Same matters over time","同じ事項を時間で表示"),scene({timeline:true})],
    ["lines-conv",L("变成待办","Convert","ToDoに変換"),L("原对话留在事项里","Keep the conversation","会話は保持"),()=>{scene()();A.lineMenu("venue");}],
    ["lines-all",L("跨项目","Projects","横断"),L("模拟 · 个人空间里逐个选","Demo · Choose projects in Personal","デモ · 個人スペースで選択"),scene({across:true},"p:me")],
    ["finds",L("关联建议","Links","関連付け"),L("取消勾选就撤下建议","Untick to drop the suggestion","選択解除で提案を取り下げる"),personal],
    ["switch-matter",L("换事项","Switch","切り替え"),L("选中才切换现场","Choose to switch contexts","選んだ時だけ切り替え"),()=>{one("doc:guide");A.pop("proj");}],
    ...[["empty",L("空白","Empty","空")],["load",L("读取中","Loading","読み込み中")],["error",L("读取失败","Read error","読込失敗")],["off",L("没权限","No access","権限なし")]].map(([k,t])=>["lines-"+k,t,L("模拟状态","Simulated","デモ"),scene({status:k})])
  ]}));
}

/* ---- 待办 ---- */
const REPS = () => [[L("每年 2 月最后一天", "Last day of February"), [L("2027 年 2 月 28 日", "February 28, 2027"), L("2028 年 2 月 29 日", "February 29, 2028"), L("2029 年 2 月 28 日", "February 28, 2029")]], [L("每月最后一天", "Last day of the month"), [L("12 月 31 日", "December 31"), L("1 月 31 日", "January 31"), L("2 月 28 日", "February 28")]], [L("每季度第一个周一", "First Monday of the quarter"), [L("1 月 4 日", "January 4"), L("4 月 5 日", "April 5"), L("7 月 5 日", "July 5")]], [L("每两周的周五", "Every other Friday"), [L("12 月 18 日", "December 18"), L("1 月 1 日", "January 1"), L("1 月 15 日", "January 15")]]];
POPS.rep = () => { const r = +(F().rp || 0); return { at: "#r-t3", w: 290, right: 1, h: gh(L("多久一次", "How often")) + REPS().map(([t], i) => rw({ n: t, a: "set", v: "rp=" + i, r: i === r ? st("ok") : "" })).join("") + `<hr>` + gh(L("接下来三次", "Next three")) + `<div style="padding:0 10px 8px;line-height:1.9" class="sm num">${REPS()[r][1].join("<br>")}</div>` }; };
A.nudge = v => { F().ng = v; open("nudge"); };
REG.nudge = { meta: () => ({ t: L("催一下", "Nudge"), place: "side" }), render: id => { const two = F().ng !== "n2"; return `${hd(id)}<div class="sc"><div class="low sm">${two ? L("发给场地方，一封信问两件", "To the venue, one letter for both") : L("发给陈默", "To Chen Mo")}</div><div class="box" contenteditable="true" style="outline:none;line-height:1.85;margin:10px 0 14px">${two ? L("您好，想再确认两件事：周六露台借用的时间，还有电源在哪一侧。周四前能告诉我们就来得及。谢谢。", "Hello, two things to confirm: the hours we have the terrace on Saturday, and which side the power is on. Hearing by Thursday would be perfect. Thank you.") : L("片尾名单方便今晚给我吗？印刷周四截止。", "Could I have the end credits tonight? Printing closes Thursday.")}</div><div class="fx wrap">${bt(L("发出", "Send"), "nudgego", "", "p")}${bt(L("先不催", "Not yet"), "shut", "side", "q")}</div></div>`; } };
A.nudgego = () => { F()[F().ng || "n1"] = true; drop("nudge"); draw(); toast(L("发出了", "Sent")); };
/* ---- 通知：谁能叫你、叫到什么程度 ---- */
SET.notify = () => { const g = (t, l) => `<span class="low sm" style="grid-column:1/-1;min-height:38px;align-items:flex-end;padding-bottom:6px;border-top:0">${t}</span>${l.map(([v, n, d]) => `<span class="el">${n}</span>${[0, 1, 2, 3].map(i => `<button data-a="set" data-v="${v}=${i}" aria-pressed="${+(F()[v] ?? d) === i}" aria-label="${n} ${i + 1}/4"></button>`).join("")}`).join("")}`; return `<div class="n4" role="group"><span class="h"></span>${[L("当场叫我", "Interrupt"), L("通知里", "Quietly"), L("只亮状态", "Status only"), L("不要", "Off")].map(x => `<span class="h">${x}</span>`).join("")}${g(L("助理和平台", "Assistant and platform"), [["n0", L("待确认的事", "To confirm"), 2], ["n4", L("办完了", "Work finished"), 2], ["n6", L("简报", "Briefs"), 1]])}${g(L("插件", "Plugins"), [["n1", L("讨论：有人 @我", "Discussion: mentions"), 0], ["n5", L("讨论：别的消息", "Discussion: the rest"), 2], ["n2", L("日历：到点", "Calendar: reminders"), 0], ["n3", L("待办：该催了", "To-dos: time to nudge"), 1], ["n7", L("夜场提醒", "Night show alert"), 0]])}</div><p class="say" style="font-size:16px;margin-top:22px">${L(`${tok("q1", ["22:00 到 08:00", "周末全天", "我在写的时候"])}，都先攒着。`, `Hold everything ${tok("q1", ["from 22:00 to 08:00", "all weekend", "while I am writing"])}.`)}</p><p class="low sm">${L("系统开了勿扰，这里也一起安静。", "Do Not Disturb on your computer applies here too.")}</p>`; };
const NOTES = () => [...(F().up === "ready" ? [["redo", L("1.1 备好了，重启就换上", "1.1 is ready, restart to switch"), "09:40", "set:about", 1]] : []), ["people", L("林夏在讨论里 @ 了你", "Lin Xia mentioned you"), L("刚刚", "now"), "talk", 1], ["cal", L("志愿者说明会，15:00", "Volunteer briefing, 15:00"), L("10 分钟后", "in 10 min"), "todos", 1], ["todo", L("场地方 3 天没回了", "No reply from the venue, 3 days"), "09:12", "todos", 0], ["doc", L("简报放在置物架了", "Your brief is on the Shelf"), "08:30", "doc:brief", 0]];
POPS.bell = () => ({ at: ".ring", w: 330, h: `<div class="fx" style="padding:8px 6px 4px 12px"><span class="b">${L("通知", "Notifications")}</span><span class="sp"></span>${bt(F().mute ? L("静音中，到 11:20", "Muted until 11:20") : L("静音一小时", "Mute an hour"), "set", "mute=!", "s q")}${ib("gear", L("通知设置", "Notification settings"), "open", "set:notify")}</div>${NOTES().map(([i, t, w, v, nw]) => rw({ i, n: nw && !F().seen ? `<span style="font-weight:600">${t}</span>` : `<span style="font-weight:450">${t}</span>`, v, r: w })).join("")}` });
/* 以后再说：到时候、或者有变化时再来 */
A.lateron = () => { if (S.pop === "card") { $(".later")?.remove(); const b = $("#pop").querySelector("[data-a=lateron]").getBoundingClientRect(), a = $(".app").getBoundingClientRect(); $(".app").insertAdjacentHTML("beforeend", `<div class="menu later" style="left:${b.left - a.left}px;bottom:${a.bottom - b.top + 6}px;width:230px;z-index:56">${[[L("一小时后", "In an hour"), "1"], [L("明早", "Tomorrow morning"), "2"], [L("有变化时", "When something changes"), "3"], [L("先看下一件", "Just show the next"), ""]].map(([n, v]) => rw({ n, a: "snooze", v })).join("")}</div>`); } };
A.snooze = v => { $(".later")?.remove(); S.wi++; pops(); if (v) toast(L("好，到时候再拿出来", "It will come back then"), () => { S.wi--; pops(); }); };
document.addEventListener("click", e => { if (!e.target.closest(".later,[data-a=lateron]")) $(".later")?.remove(); }, true);
DESK.dock = () => `<div class="card" style="position:absolute;right:18px;top:18px;width:min(340px,86%);padding:13px 15px;box-shadow:var(--pop)"><div class="fx">${I("logo")}<span class="b el">${L("林夏 @ 了你", "Lin Xia mentioned you")}</span><span class="sp"></span><span class="low xs">${L("现在", "now")}</span></div><p style="margin:3px 0 10px">${L("东门的路灯开到十点，够用吗？", "The east gate lights stay on until ten. Enough?")}</p><div class="fx">${bt(L("回复", "Reply"), "dockgo", "", "s")}${bt(L("一小时后再说", "In an hour"), "x", "", "s q")}</div></div><div style="position:absolute;left:50%;bottom:22px;transform:translateX(-50%);display:flex;gap:12px;padding:10px 14px;border-radius:22px;background:color-mix(in srgb,var(--paper) 72%,transparent);box-shadow:var(--pop)">${[0, 1, 2, 3].map(i => `<button style="width:52px;height:52px;border-radius:13px;background:${i === 1 ? "var(--ink)" : "var(--edge)"};color:var(--paper);display:grid;place-items:center;position:relative" ${i === 1 ? `data-a="dockgo" aria-label="Molis Work"` : "tabindex='-1' aria-hidden='true'"}>${i === 1 ? `<span style="transform:scale(1.5)">${I("logo")}</span><span style="position:absolute;right:-6px;top:-6px;min-width:21px;height:21px;border-radius:11px;background:var(--bad);color:#fff;font:600 12px/21px var(--face);text-align:center">${Math.max(1, left().length)}</span>` : ""}</button>`).join("")}</div><p class="low sm" style="position:absolute;left:50%;bottom:112px;transform:translateX(-50%);white-space:nowrap">${L("数字只算待确认的和 @ 你的", "The number counts only things to confirm and mentions")}</p><div class="bk" style="position:absolute;left:26px;top:22px">${bt(L("回到工作台", "Back to the workbench"), "x", "")}</div>`;
A.dockgo = () => { S.dsk = false; one("doc:guide", { side: "talk" }); $("#tkin")?.focus(); };
batch("125-1", () => ({ n: L("日程、待办与提醒", "Time and reminders"), s: [
  ["repeat", L("重复", "Repeats"), L("说人话，并写出接下来三次是哪天", "Plain words, plus the next three dates"), () => { F().rp = 0; one("todos", { m: "p:me" }); A.pop("at|rep"); }],
  ["todos", L("等回复", "Waiting"), L("按人放一起，写清等了几天", "Grouped by person, with days waited"), () => { F().n1 = F().n2 = false; one("todos", { m: "p:me" }); }],
  ["nudge", L("合着催", "One nudge"), L("同一个人的几件，一封信问完", "Several things to one person, one letter"), () => { F().ng = "n1"; F().n1 = false; one("todos", { m: "p:me", side: "nudge" }); }],
  ["notify", L("通知设置", "Notification settings"), L("四档，按平台和插件分", "Four levels, by platform and plugin"), () => one("set:notify")],
  ["bell", L("通知", "Notifications"), L("从你的圆点开，点一条直接到那儿", "From your circle. Tap one to go straight there"), () => { F().seen = ""; one("doc:guide"); A.pop("at|bell"); }],
  ["later", L("以后再说", "Later"), L("到时候、或者有变化时再来", "Comes back then, or when something changes"), () => { S.done = {}; one("doc:guide", { pop: "card" }); A.lateron(); }],
  ["dock-badge", L("横幅和角标", "Banner and badge"), L("角标只算待确认的和 @ 你的", "The badge counts only what needs you"), () => { one("doc:guide"); S.dsk = "dock"; pops(); }]
] }));
