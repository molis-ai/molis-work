/* 对话（117-1 的细化在 b-assistant-117.js）· 120-1 输入与回执 · 121-1 呈现（118-1 引导在 b-onboard.js） */
const pickRow = (k, v, t, r) => `<button class="rw" style="min-height:38px" data-a="seat" data-v="${v}" role="${F().single?"radio":"checkbox"}" aria-checked="${!!F()[k + v]}"><span class="ck" style="display:grid;${F()[k + v] ? "background:var(--ink);box-shadow:none;color:var(--paper)" : ""}">${I("check")}</span><span class="nm">${t}</span><span class="r">${r}</span></button>`;
const GUIDE = () => {
  const cv = F().cv, done = isDone("guide"), ask = F().ask;
  return `${F().ag ? GOALBOX() : ""}<div class="me">${L("把入场时间的变化写进指引，顺便告诉志愿者。", "Write the new entry time into the guide, and let the volunteers know.")}</div><div class="rc"><button data-a="spot">${L("用在指引第二段", "used in paragraph 2")}</button><span>·</span><button data-a="set" data-v="why=!">${F().why === "use" ? L("照片用在封面", "photo on the cover") : L("照片没用上", "photo unused")}</button></div>${F().why && F().why !== "use" ? `<div class="box fx" style="align-self:flex-end;padding:9px 10px 9px 15px;margin-top:-8px;font-size:13px">${L("拍的是去年的场地，今年换了露台", "It shows last year's venue")}${bt(L("还是要用", "Use it anyway"), "set", "why=use", "s")}</div>` : ""}${says(0, (done ? L("场地改从东门入场，早半小时。指引更新了，", "Entry moves to the east gate, half an hour earlier. The guide is updated, ") : L("场地改从东门入场，早半小时。指引改好了等你确认，", "Entry moves to the east gate, half an hour earlier. The guide is ready to confirm, ")) + (ask && !isDone("step") ? L("下一步写志愿者提醒，先问你。", "and the volunteer reminder is next. I will ask first.") : L("提醒交给编辑在写。", "and the editor is on the reminder.")))}${ask ? STEP() : ""}
    ${cv==="accepted"?says(0,L("已收下这版，英文版仍未改。","Accepted this version. English is still pending.","この版を受け取りました。英語版は未変更です。")):cv==="revise"?says(0,L("先改英文版，再交给你确认。","I’ll update the English version before review.","英語版を直してから再提出します。")):""}
    ${cv === "accept" ? `<div class="card"><div class="q">${L("入场指引做好了，收下吗？", "The entry guide is done. Accept it?")}</div><div class="bd" style="margin:10px 0 14px">${cell("ok", L("时间和入口，跟场地通知一致", "Time and gate match the venue notice"), null)}${cell("ok", L("雨天安排没动", "Rain plan unchanged"), null)}${cell("you", L("英文版还没改", "English version not updated yet"), null)}</div><div class="fx wrap">${bt(L("收下", "Accept"), "set", "cv=accepted", "p")}${bt(L("英文版也改了再给我", "Do the English one first"), "set", "cv=revise", "")}</div></div>` : ""}
    ${cv === "arrive" || cv === "limit" ? `<div class="stop" style="margin:4px 0 0">${I("mail")}${L("场地通知更新了，14:20", "Venue notice updated, 14:20")}</div>${says(0, L("露台 18:00 才通电。两处受影响，我接着改了。", "Power on the terrace only comes on at 18:00. Two places are affected, so I carried on."), `<div class="bd">${cell("run", L("志愿者提醒：集合改到 18:00", "Reminder: meet at 18:00"), 1)}${cell("", L("设备清单：加一组电池", "Equipment: add a battery pack"), 2)}</div>`)}` : ""}${cv === "limit" ? `<div class="card"><div class="q">${L("这件事自己接着办了 3 次，先停下问你", "It has carried on by itself 3 times, so it paused to ask")}</div><p class="low" style="margin-top:4px">${L("上限是你在「主动帮手」里定的。", "You set the limit under Proactive help.")}</p><div class="fx wrap" style="margin-top:14px">${bt(L("接着办", "Carry on"), "set", "cv=arrive", "p")}${bt(L("到这里", "Stop here"), "set", "cv=", "")}</div></div>` : ""}${CONT()}`;
};
/* 问你选什么：选完收成一行 */
A.seat = key => {
  if(F().single) for (const option of ["a","b","c"]) F()["s_"+option]=option===key;
  else F()["s_"+key]=!F()["s_"+key];
  draw(); $(`[data-a=seat][data-v="${key}"]`)?.focus();
};
A.homeCard = () => { Object.assign(F(),{cv:"card",txt:false});open("data:signup");S.conv=true;draw(); };
const DATA = () => {
  const cv = F().cv, pk = ["a","b","c"].filter(x => F()["s_" + x]); if (cv === "pick") return `<div class="me">${L("周六给人多的场次加椅子。", "Add chairs to the busier shows on Saturday.")}</div>${F().pkd ? `<div class="an">${who(2)}<span class="low">${L("加椅子：", "Extra chairs: ")}${pk.map(QN).join(L("、", ", "))} <button class="tok" style="font-weight:500;color:var(--ink)" data-a="set" data-v="pkd=">${L("改", "Change")}</button></span></div>${says(2, L("每场多借 20 把，露台还坐得下。", "Borrowing 20 more for each. The terrace has room."))}` : says(2, F().single?L("先给哪一场加？","Which show comes first?","どの回を優先しますか？"):L("哪几场要加？", "Which shows?"), `<div class="bd">${Q().filter(([x])=>["a","b","c"].includes(x)).map(([x,,taken,max])=>pickRow("s_", x, QN(x), L("剩 "+(max-taken), (max-taken)+" left", "残り"+(max-taken)+"席"))).join("")}<div class="fx" style="margin-top:8px">${bt(L("定了", "Done"), "set", "pkd=1", "p s", pk.length ? "" : "disabled")}<span class="low sm">${L("也可以直接在下面说", "Or just say it below")}</span></div></div>`)}`;
  if (cv === "card") return `<div class="me">${L("周六的人手够不够？", "Do we have enough hands on Saturday?")}</div>${F().txt ? says(0, `${L("差 2 位，都在东门。", "Two short, both at the east gate.")}<br>${L("报名 206 人。志愿者 16 位确定，2 位没回。18:30 开门，19:00 放映。", "206 signed up. 16 volunteers confirmed, 2 haven't replied. Doors 18:30, film 19:00.")}`) : says(0, L("差 2 位，都在东门。", "Two short, both at the east gate."), `<div class="bd card" style="margin-top:8px;padding:16px 18px">${[[L("报名", "Signed up"), "206", "data:signup"], [L("志愿者", "Volunteers"), L("16 位确定，2 位没回", "16 in, 2 pending"), "todos"], [L("开门", "Doors"), L("18:30 东门", "18:30, east gate"), "doc:guide"]].map(([a, b, v]) => `<button class="kv" style="width:100%" data-a="open" data-v="${v}"><span>${a}</span><span class="num" style="font-weight:560">${b}</span></button>`).join("")}<div class="fx wrap" style="margin-top:12px">${bt(L("问一下没回的 2 位", "Ask the 2 who haven't"), "set","follow=!","p s",`aria-expanded="${!!F().follow}"`)}${bt(F().pinned ? L("在首页了", "On the home page") : L("钉到首页", "Pin to home"), "set", "pinned=!", "s")}</div>${F().follow?`<div class="box" style="margin-top:12px">${L("草稿 · 两位志愿者","Draft · 2 volunteers","下書き · スタッフ2名")}<p>${L("周六 18:00 能到东门帮忙吗？","Can you help at the east gate at 18:00 on Saturday?","土曜18時に東門でお手伝いできますか？")}</p>${bt(L("收起草稿","Close draft","下書きを閉じる"),"set","follow=","s")}</div>`:""}</div>`)}`;
  return "";
};
REG.chat = {
  meta: () => ({ t: CX.place === "conv" ? L("对话 · ", "Conversation · ") + meta(S.last).t : L("助理", "Assistant"), i: "chat" }),
  render(id) {
    const key = S.last, body = key === "doc:guide" ? GUIDE() : key === "data:signup" ? DATA() : "", h = hd(id, `${ib("send", L("在别处打开或继续", "Open or continue elsewhere", "ほかの場所で開く・続ける"), "pop", "at|cont", "", 'id="contb"')}${ib("term", L("开终端，带着这件事", "Terminal, with this context", "この件を持ってターミナルを開く"), "term", "")}${ib("branch", L("从这里分叉", "Fork from here"), "toast", L("分出一条新对话，原来的不动", "Forked. The original is untouched"))}`);
    return `${h}<div class="sc"><div class="th">${body || ((S.msgs[key] || []).length ? "" : `<p class="low">${L("说的话只跟「" + meta(key).t + "」有关。输入 @ 可以直接交给某个角色。", "Anything here is about " + meta(key).t + ". Type @ to hand it to a role.")}</p>`)}${msgs(key)}</div></div>`;
  }
};
let INFO = () => ""; /* 对话旁边那一块在 b-board.js */
/* 121-1 · 首页。栏目由各自页面提供，模拟布局按空间保留，不保存另一份事项。 */
const homePreview = () => ((F().homePreview ??= {})[S.m] ??= { edit:false, order:null, notes:[], hidden:[], preview:null });
const homeLabel = () => L("自定义首页","Customize home","ホームを編集");
const addLabel = () => L("添加栏目","Add section","セクション追加");
const tidyLabel = () => L("智能整理","Organize for me","自動整理");
const homeList = ({order,keys=[],hidden}) => [...new Set([...(order || []),...keys])].filter(k=>keys.includes(k) && !hidden.includes(k));
const homeActions = () => {
  const s=homePreview();
  if(!s.edit) return bt("•••","homeMenu","more","s q",`id="hp-more" aria-label="${L("更多","More","その他")}"`);
  return `<div class="fx wrap">${bt(addLabel()+I("down"),"homeMenu","add","s",'id="hp-add"')}${s.undo?bt(L("撤销","Undo","元に戻す"),"homeEdit","undo","q s"):""}${bt(L("恢复默认","Reset layout","標準に戻す"),"homeEdit","reset","q s")}${bt(L("完成","Done","完了"),"homeEdit","close","s p")}</div>`;
};
const homeArrange = blocks => {
  const s=homePreview();
  if(s.loading) return `<div class="fx wrap"><p role="status" aria-busy="true">${L("正在读取首页…","Loading home…","ホームを読み込んでいます…")}</p>${bt(L("模拟读取完成","Simulate success","読込完了を試す"),"homeEdit","loaded","s q",'id="hp-loaded"')}</div>`;
  if(s.error==="load") return `<p class="fx wrap" role="status">${L("首页没读到","Home couldn’t load","ホームを読み込めません")}${bt(L("重试","Retry","再試行"),"homeEdit","retry","s")}</p>`;
  if(s.error==="access") return `<p role="status" class="low">${L("已无权查看项目。","You no longer have project access.","このプロジェクトは閲覧できません。")}</p>`;
  const names=Object.keys(blocks);
  if (!names.length) return "";

  const all={...blocks};
  s.notes.forEach((text,i)=>{all["note"+i]=[L("文字","Text","テキスト"),`<p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(text)}</p>`];});
  s.keys=Object.keys(all);
  s.labels=Object.fromEntries(s.keys.map(k=>[k,all[k][0]]));
  const order=homeList(s), preview=s.preview?.filter(k=>order.includes(k));
  const list=preview?.length===order.length?preview:order;
  const methods = (k,i) => `<span class="fx">${i>0?ib("up",L("上移","Move up","上へ"),"homeEdit","up:"+k):""}${i+1<list.length?ib("down",L("下移","Move down","下へ"),"homeEdit","down:"+k):""}${bt(L("隐藏","Hide","隠す"),"homeEdit","hide:"+k,"s q")}</span>`;
  const sections=list.map((k,i)=>{
    const [name,body,tools=""]=all[k];
    return `<section data-home-block="${k}"><div class="h2 wrap" style="height:auto;min-height:38px">${name}<span class="sp"></span>${s.edit?methods(k,i):tools}</div>${body}</section>`;
  }).join("");
  const arrange=!s.edit && order.length>1 && !preview && !s.error?bt(I("spark")+tidyLabel(),"homeEdit","suggest","q s"):"";
  const info=s.error==="sort"?`<div class="box fx wrap" role="status">${L("没排好，保留了原顺序。","Couldn’t sort. Kept your order.","整理できず、元の順序を維持しました。")}${bt(L("再试","Retry","再試行"),"homeEdit","suggest","s")}${bt(homeLabel(),"homeEdit","edit","s q")}</div>`:
    preview && list[0]===order[0]?`<div class="box fx wrap"><span role="status">${L("现在的顺序就合适，建议保留。","Your current order works well.","今の順序のままがおすすめです。")}</span>${bt(L("知道了","Got it","閉じる"),"homeEdit","cancel","s q")}</div>`:
    preview?`<div class="box fx wrap"><span style="flex:1 1 200px">${L("把「","Move “","「")+s.labels[list[0]]+L("」放到最前，先看今天要做的。","” first to see today’s work.","」を先頭にして今日の用事を確認します。")}</span>${bt(L("保留原样","Cancel","元のまま"),"homeEdit","cancel","s q")}${bt(L("这样排","Apply","適用"),"homeEdit","apply","s p")}</div>`:"";
  const writing=s.writing?`<div class="fx wrap"><textarea id="hp-note" aria-label="${L("添加文字","Add text","テキストを追加")}" class="tx" style="flex:1 1 180px;height:72px">${esc(s.draft||"")}</textarea>${bt(L("取消","Cancel","中止"),"homeEdit","cancelNote","q s")}${bt(L("添加","Add","追加"),"homeEdit","save","s p")}</div>`:"";
  return `<div class="fx wrap" style="margin-top:12px">${s.edit?`<span class="sm low">${L("改动自动保存","Changes save automatically","変更は自動保存")}</span>`:""}<span class="sp"></span>${arrange}${homeActions()}</div>${info}${writing}${sections}`;
};
A.homeMenu = v => { A.pop("at|hp"+v); $("#pop button")?.focus(); };
POPS.hpmore = () => ({at:"#hp-more",right:1,w:240,h:rw({n:homeLabel(),i:"edit",a:"homeEdit",v:"edit"})});
POPS.hpadd = () => {
  const s=homePreview();
  return {at:"#hp-add",w:275,h:s.hidden.filter(k=>s.keys.includes(k)).map(k=>rw({n:s.labels[k],a:"homeEdit",v:"show:"+k,i:"plus"})).join("")+
    rw({n:L("添加文字","Add text","テキストを追加"),i:"edit",a:"homeEdit",v:"write"})+
    `<p class="low sm" style="padding:6px 12px">${L("有周期报告后，可以在这里添加。","Reports can be added once available.","定期レポートが届くと追加できます。")}</p>`};
};
A.homeEdit = v => {
  const s=homePreview(), [op,k]=v.split(":"), prev=homeList(s), i=prev.indexOf(k);
  const before={order:s.order,hidden:s.hidden,notes:s.notes};
  S.pop=null;
  if(op==="edit"){s.edit=true;s.preview=null;s.error="";}
  if(op==="close"){s.edit=false;s.writing=false;}
  if(op==="retry"){s.loading=true;s.error="";}
  if(op==="loaded") s.loading=false;
  if(op==="write") s.writing=true;
  if(op==="cancelNote"){s.writing=false;s.draft="";}
  if(op==="cancel") s.preview=null;
  if(op==="suggest"){
    s.error="";
    const first=prev.find(x=>x==="next"||x==="recent");
    s.preview=first && prev[0]!==first ? [first,...prev.filter(x=>x!==first)] : prev;
  }
  if(op==="undo"){Object.assign(s,s.undo);s.undo=null;}
  if(["up","down","hide","show","reset","save","apply"].includes(op)){
    if(op==="save" && !s.draft?.trim()) return $("#hp-note").focus();
    if(op==="up" || op==="down"){
      const target=i+(op==="up"?-1:1);
      if (i<0 || target<0 || target>=prev.length) return;
      [prev[i],prev[target]]=[prev[target],prev[i]];s.order=prev;
    }
    if(op==="hide") s.hidden=[...s.hidden,k];
    if(op==="show") s.hidden=s.hidden.filter(x=>x!==k);
    if(op==="reset"){s.hidden=[];s.order=null;s.notes=[];}
    if(op==="save"){s.notes=[...s.notes,s.draft];s.writing=false;s.draft="";}
    if(op==="apply"){s.order=s.preview;s.preview=null;}
    s.undo=before;
    if(!s.edit) {const owner=S.m;toast(L("已更新首页","Home updated","ホームを更新しました"),()=>{if(owner===S.m && homePreview()===s && s.undo===before) A.homeEdit("undo");});}
  }
  draw();
  const focus=s.loading?"#hp-loaded":s.writing?"#hp-note":k && op!=="hide"?`[data-home-block="${k}"] button`:s.edit?"#hp-add":"#hp-more";
  $(focus)?.focus();
};
document.addEventListener("input",e=>{if(e.target.id==="hp-note") homePreview().draft=e.target.value;});
document.addEventListener("keydown",e=>{
  if(e.isComposing || e.keyCode===229 || cur()!=="home") return;
  if(e.target.id==="hp-note" && e.key==="Enter" && (e.metaKey||e.ctrlKey)){e.preventDefault();A.homeEdit("save");}
  if(e.key==="Escape" && S.pop?.startsWith("at|hp")){ e.stopPropagation();S.pop=null;pops();$(homePreview().edit?"#hp-add":"#hp-more")?.focus(); }
},true);
function homeScene(options={}, personal=false, split=false){
  const m=personal?"p:me":"p:river";
  $(".toast")?.remove();
  F().fresh=false;F().homePreview={};F().pinned=false;
  if(personal) PB.noted=[];
  if(split) at([[["home"],"home"],[["doc:guide"],"doc:guide"]],{m,ratio:Math.min(.58,600/Math.max(1,W()-10))});
  else one("home",{m});
  Object.assign(homePreview(),options);draw();
}
Object.assign(JA,{
  "Website signups arrive here":"サイトからの申込を自動登録","Chart beside":"グラフを横に表示","Add a show":"上映回を追加","The website added a late show, 35 signed up":"サイトで追加上映を公開、35人が申し込みました","Which show is nearly full?":"もうすぐ満席になるのはどの回？",
  "Cut the night show from 120 to 100 seats?":"夜の回の定員を120人から100人に変更しますか？","The venue limits the terrace to 100. The night show has 96 signed up, so nobody is affected.":"テラスの定員は100人です。夜の回の申込は96人なので影響はありません。","Work list":"作業一覧","Add it":"追加する","Leave it":"そのままにする",
  "Matinee":"昼の回","Dusk":"夕方の回","Night":"夜の回","Late":"追加上映",
  "Saturday, December 19, 19:00":"12月19日（土）19時","A river under the moon":"月夜の川","Conversations and work under way":"進行中の会話と依頼",
  "Confirm the entry guide":"入場案内を確認","The venue moved the time and gate · document":"会場から時刻と入口の変更 · 文書",
  "Confirm the terrace booking":"テラスの予約を確認","Waiting on the venue, 3 days · to-do":"会場の返事待ち3日目 · ToDo",
  "Add sessions to the signup page":"申込ページに回を追加","Needs 2 packages approved · Coding":"依存関係2件の承認待ち · Coding",
  "Remind the volunteers":"スタッフに通知","you set Friday at 15:00":"金曜15時に設定済み","Organize":"事項を整理",
  "Me":"自分","To confirm":"確認待ち","To confirm ":"確認待ち ","Running ":"作業中 ","Next":"次","Move entry to the east gate, from 18:30?":"東門から18時半に入場に変更しますか？",
  "Extra chairs: ":"椅子を追加：","Change":"変更","Borrowing 20 more for each. The terrace has room.":"各回20脚追加します。テラスに置けます。",
  "Add chairs to the busier shows on Saturday.":"土曜日の混む回に椅子を追加して。","Which shows?":"どの回ですか？","Or just say it below":"下に入力しても構いません",
  "Do we have enough hands on Saturday?":"土曜の人手は足りますか？","Two short, both at the east gate.":"東門で2人足りません。",
  "206 signed up. 16 volunteers confirmed, 2 haven't replied. Doors 18:30, film 19:00.":"申込206人。スタッフ16人確定、未返信2人。18時半開場、19時上映。",
  "Signed up":"申込","Volunteers":"スタッフ","16 in, 2 pending":"確定16人、未返信2人","Doors":"開場","18:30, east gate":"18時半、東門",
  "Ask the 2 who haven't":"未返信の2人に確認","On the home page":"ホームに追加済み","Pin to home":"ホームに追加","Pinned":"固定済み","Saturday hands: two short, east gate":"土曜の人手：東門で2人不足",
  "The entry guide is done. Accept it?":"案内ができました。受け取りますか？","Time and gate match the venue notice":"時刻と入口は会場案内と一致","Rain plan unchanged":"雨天の案内は変更なし",
  "English version not updated yet":"英語版は未更新","Accept":"受け取る","Do the English one first":"英語版も直してから",
});


/* 118-1 引导在 b-onboard.js */
/* 第一次用麦克风 */
POPS.mic = () => ({ at: "#tl [data-a=rec]", w: 320, right: 1, h: `<div style="padding:12px 14px"><div class="b">${L("说话转成文字", "Turn speech into text")}</div><p class="low sm" style="margin:4px 0 14px">${L("用这台电脑自带的听写，断网也能用。转完就删录音。", "Uses this computer's own dictation, works offline, and deletes the audio after.")}</p><div class="fx wrap">${bt(L("允许用麦克风", "Allow the microphone"), "micok", "", "s p")}${bt(L("用别的转写服务", "Another service"), "open", "set:links", "s q")}</div></div>` });
A.micok = () => { F().micok = 1; S.pop = null; S.rec = true; foot(); pops(); };

const chatAt = (o = {}, k = "doc:guide", p = {}) => { Object.assign(F(), { cv: "", ask: false, ag: false, inc: false, why: "", txt: "", pkd: "", s_a: false, s_b: false, s_c: false, rerr: "", ...o }); S.msgs = {}; one(k, { conv: 1, ...p }); };
batch("118-1", () => (window.OB_BATCH_X || OB_BATCH)());
batch("120-1", () => ({ n: L("输入与回执", "Input and receipts"), s: [
  ["mic-first", L("第一次用麦克风", "First use of the mic"), L("先说清用什么听写、录音留不留", "Says what transcribes and what is kept"), () => { one("doc:guide"); F().micok = ""; A.pop("at|mic"); }],
  ["voice", L("在录", "Recording"), L("说完变成文字，改好再发", "Becomes text you can edit before sending"), () => { one("doc:guide"); S.rec = true; F().micok = 1; foot(); }],
  ["voice-fail", L("没转成", "Transcription failed"), L("录音还在，再试或换一种", "The audio is kept. Retry or switch"), () => { one("doc:guide"); F().rerr = 1; foot(); }],
  ["receipt", L("用上了没有", "Was it used"), L("每句话下面写清用在哪；没用上说原因", "Says where it went, or why not"), () => chatAt({ why: true })],
  ["steer", L("正忙时插话", "While it works"), L("马上说、排后面、只问不改", "Now, queued, or just ask"), () => { chatAt(); S.msgs["doc:guide"] = [{ me: L("标题别超过十个字。", "Keep the title under ten words."), att: [], to: null, ack: L("收到，现在办。", "On it."), cell: L("改标题", "Shorten the title") }, { me: L("做完再把英文版也改了。", "Then update the English version too."), q: 1, att: [], to: null, ack: L("排在现在这步后面。", "Queued behind the current step."), cell: L("改英文版", "Update the English version") }, { me: L("能带狗来吗？", "Are dogs allowed?"), btw: 1, att: [], to: null, ack: L("可以，坐最外侧一排，牵好。", "Yes. Outer row, on a lead.") }]; draw(); const b = $("#cv .ct .sc"); if (b) b.scrollTop = 1e5; }],
  ["arrive", L("材料到了", "New material"), L("说清变了什么，接着办受影响的", "Says what changed and carries on"), () => { chatAt({ cv: "arrive" }); const b = $("#cv .ct .sc"); if (b) b.scrollTop = 1e5; }],
  ["arrive-limit", L("自己接着办也有上限", "It has a limit"), L("到了次数就停下问", "Pauses to ask after a few rounds"), () => { chatAt({ cv: "limit" }); const b = $("#cv .ct .sc"); if (b) b.scrollTop = 1e5; }],
  ["receipt-else", L("别处的回执", "Receipts elsewhere"), L("置物架、创作台同一种写法", "Same on the Shelf and in Studio"), () => { Object.assign(F(), { sa: true, sc: true, sout: 1 }); one("home", { side: "shelf" }); }]
] }));
batch("121-1", () => ({ n: L("智能呈现","Cards and home","カードとホーム"), s: [
  ["next-in",L("下一步","Suggestions","次の操作"),L("输入框内，开始打字就让开","Inside the composer until you type","入力を始めると非表示"),()=>chatAt()],
  ["next-split",L("分屏建议","Split","分割表示"),L("同一位置，约 600 像素","Same place in a 600px pane","600pxでも同じ位置"),()=>{Object.assign(F(),{cv:"",ask:false,ag:false});S.msgs={};at([[["home","doc:guide"],"doc:guide"],[["chat"],"chat"]],{f:1,ratio:Math.max(.42,1-600/(W()-10))});}],
  ["choose",L("多选","Multiple","複数選択"),L("选完收成一行，能改","Collapse after choosing. Edit any time","後から変更可能"),()=>chatAt({cv:"pick",single:false,s_b:true,s_c:true},"data:signup")],
  ["choose-one",L("单选","One choice","単一選択"),L("只选一个场次","Pick one screening","一回だけ選択"),()=>chatAt({cv:"pick",single:true},"data:signup")],
  ["workcard",L("临时工作卡","Work card","作業カード"),L("只起草，等你决定","Draft only","下書きまで"),()=>chatAt({cv:"card",pinned:false,follow:false},"data:signup")],
  ["workcard-text",L("纯文字","Text only","テキスト"),L("只看内容","Same facts","内容のみ"),()=>chatAt({cv:"card",txt:1},"data:signup")],
  ["home-empty",L("第一次","Start","初回"),L("随手记一句后才有栏目","Jot something to start","メモで開始"),()=>homeScene({empty:true},true)],
  ["home-personal",L("个人首页","Personal","個人"),L("随手记和跨项目待办不动","Quick notes and to-dos stay put","メモと横断ToDoは固定"),()=>homeScene({},true)],
  ["home",L("项目首页","Project","プロジェクト"),L("在办与交办同源，点更多编辑","Open More to edit in place","その他から編集"),()=>homeScene()],
  ["home-split",L("分屏编辑","Edit in split","分割編集"),L("移动、隐藏、找回","Move, hide and restore","移動・非表示・再表示"),()=>homeScene({edit:true},false,true)],
  ["home-first-split",L("分屏首条","First note in split","分割で最初のメモ"),L("写下首条内容","Write the first note","最初の内容を入力"),()=>homeScene({empty:true},true,true)],
  ["tidy",L("智能整理","Organize","自動整理"),L("模拟 · 确认前只预览","Demo · Preview before applying","デモ · まずプレビュー"),()=>{homeScene();A.homeEdit("suggest");}],
  ["tidy-error",L("整理失败","Sort failed","整理失敗"),L("手动改或重试","Edit or retry","手動編集か再試行"),()=>homeScene({error:"sort"})],
  ["home-error",L("读取失败","Read failed","読込失敗"),L("原位重试","Retry here","ここで再試行"),()=>homeScene({error:"load"})],
  ["home-off",L("权限变化","Access","権限変更"),L("撤下不可见内容","Remove unavailable content","対象を非表示"),()=>homeScene({error:"access"})],
  ["confirm",L("待确认","Decisions","確認待ち"),L("在状态圆里一次一件","One at a time","一件ずつ確認"),()=>{S.done={};one("doc:guide",{pop:"card"});}],
  ["worklist",L("事项清单","Work list","作業一覧"),L("按当前对话查看","In this conversation","現在の会話のみ"),()=>{F().wl="run";one("doc:guide",{pop:"list"});}],
  ["accept",L("收货","Accept","受け取り"),L("看过缺项再决定","Review gaps first","不足を確認して決定"),()=>{chatAt({cv:"accept"});const b=$("#cv .ct .sc");if(b)b.scrollTop=b.scrollHeight;}]
]}));
