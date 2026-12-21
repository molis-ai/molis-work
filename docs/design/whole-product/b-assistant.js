/* 对话（117-1 的细化在 b-assistant-117.js）· 120-1 输入与回执 · 121-1 呈现（118-1 引导在 b-onboard.js） */
const pickRow = (k, v, t, r) => `<button class="rw" style="min-height:38px" data-a="set" data-v="${k}${v}=!" role="checkbox" aria-checked="${!!F()[k + v]}"><span class="ck" style="display:grid;${F()[k + v] ? "background:var(--ink);box-shadow:none;color:var(--paper)" : ""}">${I("check")}</span><span class="nm">${t}</span><span class="r">${r}</span></button>`;
const GUIDE = () => {
  if (F().cv === "steer") return receiptMessages();
  if (F().cv === "handover") return handoverReceipt();
  const cv = F().cv, done = isDone("guide"), ask = F().ask;
  return `${F().ag ? GOALBOX() : ""}<div class="me">${L("把入场时间的变化写进指引，顺便告诉志愿者。", "Write the new entry time into the guide, and let the volunteers know.")}</div><div class="rc"><button data-a="spot">${L("用在指引第二段", "used in paragraph 2")}</button><span>·</span><button data-a="set" data-v="why=!">${F().why === "use" ? L("照片用在封面", "photo on the cover","表紙に写真を使用") : L("照片没用上", "photo unused")}</button></div>${F().why && F().why !== "use" ? `<div class="box fx wrap" style="align-self:flex-end;padding:9px 10px 9px 15px;margin-top:-8px;font-size:13px">${L("拍的是去年的场地，今年换了露台", "It shows last year's venue","昨年の会場です。今年はテラスです")}${bt(L("还是要用", "Use it anyway","それでも使用"), "set", "why=use", "s")}</div>` : ""}${says(0, (done ? L("场地改从东门入场，早半小时。指引更新了，", "Entry moves to the east gate, half an hour earlier. The guide is updated, ") : L("场地改从东门入场，早半小时。指引改好了等你确认，", "Entry moves to the east gate, half an hour earlier. The guide is ready to confirm, ")) + (ask && !isDone("step") ? L("下一步写志愿者提醒，先问你。", "and the volunteer reminder is next. I will ask first.") : L("提醒交给编辑在写。", "and the editor is on the reminder.")))}${ask ? STEP() : ""}
    ${cv === "accept" ? `<div class="card"><div class="q">${L("入场指引做好了，收下吗？", "The entry guide is done. Accept it?")}</div><div class="bd" style="margin:10px 0 14px">${cell("ok", L("时间和入口，跟场地通知一致", "Time and gate match the venue notice"), null)}${cell("ok", L("雨天安排没动", "Rain plan unchanged"), null)}${cell("you", L("英文版还没改", "English version not updated yet"), null)}</div><div class="fx wrap">${bt(L("收下", "Accept"), "set", "cv=", "p")}${bt(L("英文版也改了再给我", "Do the English one first"), "set", "cv=", "")}</div></div>` : ""}
    ${["arrive","limit","unread","stop"].includes(cv) ? arrival() : ""}${CONT()}`;
};
/* 问你选什么：选完收成一行 */
const DATA = () => {
  const cv = F().cv, pk = ["b", "c"].filter(x => F()["s_" + x]); if (cv === "pick") return `<div class="me">${L("周六给人多的场次加椅子。", "Add chairs to the busier shows on Saturday.")}</div>${F().pkd ? `<div class="an">${who(2)}<span class="low">${L("加椅子：", "Extra chairs: ")}${pk.map(QN).join(L("、", ", "))} <button class="tok" style="font-weight:500;color:var(--ink)" data-a="set" data-v="pkd=">${L("改", "Change")}</button></span></div>${says(2, L("每场多借 20 把，露台还坐得下。", "Borrowing 20 more for each. The terrace has room."))}` : says(2, L("哪几场要加？", "Which shows?"), `<div class="bd">${[["a", "18"], ["b", "12"], ["c", "24"]].map(([x, n]) => pickRow("s_", x, QN(x), L("剩 " + n, n + " left"))).join("")}<div class="fx" style="margin-top:8px">${bt(L("定了", "Done"), "set", "pkd=1", "p s", pk.length ? "" : "disabled")}<span class="low sm">${L("也可以直接在下面说", "Or just say it below")}</span></div></div>`)}`;
  if (cv === "card") return `<div class="me">${L("周六的人手够不够？", "Do we have enough hands on Saturday?")}</div>${F().txt ? says(0, `${L("差 2 位，都在东门。", "Two short, both at the east gate.")}<br>${L("报名 206 人。志愿者 16 位确定，2 位没回。18:30 开门，19:00 放映。", "206 signed up. 16 volunteers confirmed, 2 haven't replied. Doors 18:30, film 19:00.")}`) : says(0, L("差 2 位，都在东门。", "Two short, both at the east gate."), `<div class="bd card" style="margin-top:8px;padding:16px 18px">${[[L("报名", "Signed up"), "206", "data:signup"], [L("志愿者", "Volunteers"), L("16 位确定，2 位没回", "16 in, 2 pending"), "todos"], [L("开门", "Doors"), L("18:30 东门", "18:30, east gate"), "doc:guide"]].map(([a, b, v]) => `<button class="kv" style="width:100%" data-a="open" data-v="${v}"><span>${a}</span><span class="num" style="font-weight:560">${b}</span></button>`).join("")}<div class="fx wrap" style="margin-top:12px">${bt(L("问一下没回的 2 位", "Ask the 2 who haven't"), "toast", L("写好草稿了，等你确认再发", "Drafted, waiting for you to confirm"), "p s")}${bt(F().pinned ? L("在首页了", "On the home page") : L("钉到首页", "Pin to home"), "set", "pinned=!", "s")}</div></div>`)}`;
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
/* 项目首页「智能整理」：排出来，说清理由，不对就说 */
const TIDY = () => `<div class="box" style="margin:4px 0 8px"><div class="fx wrap"><span style="flex:1;min-width:220px"><span class="b">${F().ts === "due" ? L("按哪个先到时间排", "By what comes due first") : L("按谁在等谁排", "By who waits on whom")}</span><br><span class="low sm">${F().ts === "due" ? L("志愿者周五要通知到，指引周五发。", "Volunteers need to hear by Friday, and the guide goes out Friday.") : L("指引定了，报名页才能改，志愿者才有准信。", "The guide unlocks the signup page and the volunteers.")}</span></span>${bt(L("就这样", "Good"), "toast", L("记住这个排法了", "This order is kept"), "s")}${bt(L("不是这样", "Not quite"), "pop", "at|tidy", "s q", 'id="tidyb"')}</div></div>`;
POPS.tidy = () => ({ at: "#tidyb", w: 260, right: 1, h: gh(L("换个排法", "Sort another way")) + rw({ n: L("谁在等谁", "Who waits on whom"), a: "set", v: "ts=", r: F().ts ? "" : st("ok") }) + rw({ n: L("哪个先到时间", "What comes due first"), a: "set", v: "ts=due", r: F().ts === "due" ? st("ok") : "" }) + "<hr>" + rw({ i: "redo", n: L("还原我的顺序", "Back to my order"), a: "set", v: "sorted=" }) });

/* 118-1 引导在 b-onboard.js */
/* 120-1 · 录音、权限、转写和回执都用样例，绝不访问设备或服务。 */
Object.assign(JA,{
  "Enter by the <del>south</del> <ins>east</ins> gate, open from <del>19:00</del> <ins>18:30</ins>. The film still starts at 19:00.":"<del>南門</del> <ins>東門</ins>から入場。開場は<del>19:00</del> <ins>18:30</ins>。上映は19時のままです。",
  "Now":"今すぐ", "Queue":"次の回", "Just ask":"質問のみ", "and 2 more":"ほか2件", "and 1 more":"ほか1件"
});
const voiceOwner = () => JSON.stringify([S.m,scope(),S.tag]);
const dictation = () => L("周六提前半小时开门。","Doors open half an hour early on Saturday.","土曜の開場を30分早めます。");
const voiceBusy = () => S.rec || !!F().voice;
const stopVoiceClock = () => { clearInterval(F().voice?.clock); S.rec = false; };
const clearVoice = () => { stopVoiceClock(); delete F().voice; };
const voiceDuration = () => {
  const seconds = Math.floor((performance.now() - F().voice.started)/1000);
  return [Math.floor(seconds/60), seconds%60].map(n => String(n).padStart(2,"0")).join(":");
};
function recordingStatus() {
  const remote = F().micok === "remote", mobile = kind() === "phone";
  const route = remote ? L("远端","Remote","外部") : L("本机","Local","端末");
  const details = remote ? "voice.example.org" : L("转完即删","Deleted after transcription","変換後に削除");
  const bars = Array.from({length:mobile ? 6 : 18},(_,i)=>`<i style="height:${5+(i*17)%18}px"></i>`).join("");
  return `<strong style="font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums">${route} <time>${voiceDuration()}</time></strong>${bars}<span>${details}</span>`;
}
function recordingActions(){
  const cancel=L("取消","Cancel","中止"), done=L("说完了","Done","完了");
  return kind()==="phone" ? ib("x",cancel,"voiceCancel")+ib("check",done,"rec") : bt(cancel,"voiceCancel","","q s")+bt(done,"rec","","s");
}
function voiceControls() {
  const v = F().voice;
  if (!v) return "";
  const cancel = bt(L("丢弃","Discard","破棄"),"voiceCancel","","s q");
  if (v.phase === "failed") return `<span role="status" class="sm">${L("没转成，录音还在","Audio kept","変換失敗・録音あり")}</span>${bt(L("重试","Retry","再試行"),"voiceWait","","s")}${cancel}`;
  if (v.phase === "ready") return `<span class="sm" role="status" style="overflow-wrap:anywhere">${v.text}</span>${bt(L("插到光标处","Insert here","ここに挿入"),"voiceInsert","","s")}${cancel}`;
  if (v.phase === "wait") return `<span class="sm" role="status">${L("转写中…","Transcribing…","文字起こし中…")}</span>${bt(L("取消","Cancel","中止"),"voiceCancel","","s")}${bt(L("模拟完成","Simulate result","成功を再現"),"voiceResult","ok","q s")}${bt(L("模拟失败","Simulate failure","失敗を再現"),"voiceResult","fail","q s")}`;
  return "";
}
POPS.mic = () => {
  const phase = F().micStep, remote = phase === "remote", denied = phase === "denied";
  const title = remote ? L("改用已连接的服务？","Use your connected service?","接続済みのサービスを使用しますか？") :
    denied ? L("麦克风没有开启","Microphone unavailable","マイクが無効です") : L("在这台 Mac 上听写","Dictate on this Mac","このMacで音声入力");
  const info = remote ? L("将把每次听写的录音发到 voice.example.org 转写。可在语音设置改回本机。样稿不会上传。","Dictation audio goes to voice.example.org. Switch back in Voice settings. This demo never uploads.","録音を voice.example.org に送信して文字にします。音声設定で端末に戻せます。このデモは送信しません。") :
    denied ? L("在系统设置里允许麦克风和语音识别，也可以继续打字。","Allow the microphone and speech recognition in System Settings or keep typing.","システム設定でマイクと音声認識を許可するか、入力を続けてください。") :
    L("允许麦克风和语音识别后，离线也能转成文字。转完就删录音。","Allow the microphone and speech recognition for offline dictation. Audio is deleted after transcription.","マイクと音声認識を許可するとオフラインで使えます。変換後は録音を削除します。");
  const actions = remote ? bt(L("用本机","Use this Mac","このMacを使う"),"micStep","","s")+bt(L("使用此服务","Use service","サービスを使う"),"micok","remote","s p") :
    denied ? bt(L("继续打字","Keep typing","入力に戻る"),"voiceCancel","","s")+bt(L("已允许，再试","Retry after allowing","許可後に再試行"),"micStep","","p s") :
    bt(L("开始听写","Dictate","音声入力"),"micok","local","s p")+bt(L("选其他服务","Other service","別のサービス"),"micStep","remote","s")+bt(L("模拟拒绝","Simulate denial","拒否を再現"),"micStep","denied","q s");
  return {at:"#tl [data-a=rec]",w:328,right:1,h:`<div style="padding:12px"><div class="b">${title}</div><p class="low sm" style="margin:4px 0 12px">${info}</p><div class="fx wrap">${actions}</div></div>`};
};
A.micStep = v => { F().micStep = v; pops(); $("#pop button")?.focus(); };
A.micok = service => {
  if (voiceBusy()) return;
  const ta = $("#say");
  S.pop = null; F().micok = service; S.rec = true;
  const v = F().voice = { owner:voiceOwner(), phase:"record", started:performance.now(), draft:ta.value, position:ta.selectionStart, edited:false };
  v.clock = setInterval(()=>{
    if (!S.rec || F().voice !== v) return clearInterval(v.clock);
    const timer = $("#rec time");
    if (timer) timer.textContent = voiceDuration();
  },1000);
  pops(); foot(); $("#tl button")?.focus();
};
A.rec = () => {
  if (S.rec) return A.voiceWait();
  if (F().voice) return;
  if (F().micok) return A.micok(F().micok);
  F().micStep = ""; A.pop("at|mic"); $("#pop button")?.focus();
};
A.voiceCancel = () => { S.pop=null; clearVoice(); pops(); foot(); $("#say").focus(); };
A.voiceWait = () => {
  if (!F().voice) return;
  stopVoiceClock(); F().voice.phase="wait"; foot(); $("#say").focus();
};
A.voiceInsert = () => {
  const ta = $("#say"), v = F().voice;
  if (!v || !v.text || voiceOwner()!==v.owner) return;
  const pos = v.phase === "ready" ? ta.selectionStart : v.position;
  ta.setRangeText(v.text,pos,pos,"end"); clearVoice(); foot(); ta.focus();
};
A.voiceResult = result => {
  const v = F().voice;
  if (!v || v.phase!=="wait" || voiceOwner()!==v.owner) return;
  if (result==="fail") {v.phase="failed"; foot(); return;}
  v.text = dictation();
  if (!v.edited && $("#say").value===v.draft) return A.voiceInsert();
  v.phase="ready"; foot(); $("#say").focus();
};
document.addEventListener("input",e=>{if(e.target.id==="say" && F().voice)F().voice.edited=true;});
document.addEventListener("keydown",e=>{
  if(e.isComposing || e.keyCode===229 || e.key!=="Escape" || !voiceBusy() || S.pop || S.dlg) return;
  e.preventDefault(); e.stopPropagation(); A.voiceCancel();
},true);

/* 回执打开本次生成的草稿，保留其他场景的原始提醒。 */
REG.vol120 = {
  meta: id => ({t:id==="vol120:en" ? L("志愿者提醒 · 英文","Volunteer reminder · English","スタッフへの案内・英語") : L("志愿者提醒","Volunteer reminder","スタッフへの案内"), list:"pages"}),
  render: id => `${hd(id)}<div class="sc"><article class="doc"><h1>${meta(id).t}</h1>${id==="vol120:en" ?
    `<div lang="en"><p>Thank you for helping at Saturday’s screening.</p><p>Please meet the audience at the east gate from 18:30. The screening starts at 19:00.</p></div>` :
    `<p>${L("露台 18:00 供电，志愿者请在 18:00 集合。","Power comes on at 18:00. Volunteers, please meet at 18:00.","テラスは18:00に通電します。スタッフは18:00に集合してください。")}</p>
    <p>${L("设备清单里请多带一组备用电池。","Bring a spare set of batteries with the equipment.","機材と一緒に予備の電池を1組お持ちください。")}</p>`}
    </article></div>`
};
const arrival = () => {
  const pending = F().cv === "limit", blocked = F().cv === "unread";
  const notice = `<div class="stop">${I("mail")}${L("场地通知更新了，14:20","Venue notice updated, 14:20","会場からのお知らせが更新されました 14:20")}</div>`;
  if (blocked) return notice+says(0,L("读不到新通知，提醒还没改。","No access to the new notice. The reminder is unchanged.","新しいお知らせが読めず、リマインダーはそのままです。"),bt(L("重新读取","Read again","再読込"),"set","cv=arrive","s"));
  if (pending) return notice+says(0,L("已到你设的次数。要按新通知再改一次吗？","Your limit was reached. Update once more?","設定した回数に達しました。もう一度更新しますか？"),`<div class="fx wrap">${bt(L("到这里","Stop here","ここで終了"),"set","cv=stop","s")}${bt(L("再办一次","Continue once","今回だけ続ける"),"set","cv=arrive","p s")}</div>`);
  if (F().cv==="stop") return notice+says(0,L("已停下，原稿保留。","Stopped. The draft is unchanged.","停止しました。元の下書きはそのままです。"));
  return notice+says(0,L("露台 18:00 才通电。志愿者集合改到 18:00，设备清单加一组电池。","Power starts at 18:00. Volunteers now meet at 18:00 and the equipment list includes spare batteries.","電源は18時からです。集合を18時に変更し、機材表に予備電池を追加しました。"),bt(L("查看志愿者提醒","See reminder","リマインダーを見る"),"open","vol120:notice","s"));
};
const voiceScene = phase => () => {
  one("doc:guide"); F().micok=""; F().micStep="";
  if (phase === "first" || phase === "denied") { F().micStep=phase; A.pop("at|mic"); return; }
  if (phase === "blank") return;
  $("#say").value=L("发给志愿者。","Tell the volunteers.","スタッフに連絡。");
  $("#say").setSelectionRange(0,0); A.micok("local");
  if (phase!=="record") A.voiceWait();
  if (phase==="failed") A.voiceResult("fail");
};
const arriveScene = cv => () => {chatAt({cv});const body=$("#cv .ct .sc");if(body)body.scrollTop=body.scrollHeight;};
const inputExamples = () => ({n:L("输入与回执","Input and receipts","入力と反映先"),s:[
  ["mic-first", L("第一次听写","First use","初回"), L("模拟 · 本机听写或选择服务，麦克风不会打开","Demo · No microphone access","デモ · マイクは使いません"),voiceScene("first")],
  ["voice-denied",L("权限关闭","Denied","権限なし"), L("可以先打字","Keep typing","入力は続けられます"),voiceScene("denied")],
  ["voice",L("录音","Recording","録音"), L("模拟 · 在光标处插入，Esc 取消","Demo · Insert at caret, Esc cancels","デモ · カーソル位置に挿入、Escで中止"),voiceScene("record")],
  ["voice-wait",L("转写中","Transcribing","変換中"), L("试试先改草稿再模拟完成","Edit before simulating completion","先に下書きを編集してから完了"),voiceScene("wait")],
  ["voice-fail",L("没转成","Failed","変換失敗"), L("录音可重试或丢弃","Retry or discard","再試行または破棄"),voiceScene("failed")],
  ["voice-empty",L("空稿","Empty","空欄"), L("从麦克风开始","Start with the microphone","マイクで開始"),voiceScene("blank")],
  ["receipt",L("用上了没有","Used?","反映先"),L("在原话旁看出处和原因","Sources and reasons beside the message","元の発言で理由を確認"),()=>chatAt({why:true})],
  ["receipt-handoff", L("接手续办","Handoff","引き継ぎ"),L("点回执核对上轮要求和新材料","Check the earlier request and new source","前回の依頼と新しい資料を確認"),()=>chatAt({cv:"handover",sourceVisible:false})],
  ["steer",L("忙时插话","Interrupt","実行中"),L("补充、排队和只问不改","Steer, queue or ask","補足、予約、質問"),()=>chatAt({cv:"steer"})],
  ["arrive",L("新材料","New material","新しい資料"),L("只改受影响的部分","Only affected work changes","必要な箇所だけ変更"),arriveScene("arrive")],
  ["arrive-limit",L("到上限","Limit","上限"),L("等你决定再继续","Wait for your decision","決定を待つ"),arriveScene("limit")],
  ["arrive-off",L("读不到","Unavailable","読込不可"),L("保留原稿","Preserve draft","下書きを保持"),arriveScene("unread")],
  ["receipt-else",L("置物架","Shelf","シェルフ"), L("看每份材料是否用上","See which items were used","資料ごとの利用を確認"),()=>{Object.assign(F(),{sa:true,sc:true,sout:1,shs:""});one("home",{side:"shelf"});}]
]});
const handoverReceipt = () => {
  const used = F().sourceVisible;
  return `<div class="me">${L("英文版也从东门入场。","Use the east gate in English too.","英語版も東門にしてください。")}</div>
    <div class="rc">${bt(L("接手后用在第 2 段","Carried into paragraph 2","引き継ぎ後、第2段落に反映"),"set","sourceVisible=!","q s")}</div>
    ${used?says(1,L("沿用上一轮的入场要求。时间来自新版场地通知。","The entry rule carried over. The time comes from the new venue notice.","前回の入場条件を維持し、更新された会場案内の時刻を使いました。"),bt(L("看场地通知","Check notice","会場案内へ"),"open","src:venue","s")):""}
    ${says(0,L("英文提醒已起草，等你确认。","The English reminder is drafted for review.","英語の案内を下書きしました。確認をお願いします。"),bt(L("查看提醒","See reminder","案内を確認"),"open","vol120:en","s"))}`;
};
const receiptMessages = () => {
  const question=L("只问不改","Just ask","質問のみ");
  const entries = [
    [L("开门时间用粗体。","Bold the opening time.","開場時刻を太字にして。"),L("已收到，等这一步读到","Received · not read yet","受信済み・未読")],
    [L("标题也短一点。","Shorten the title too.","見出しも短く。"),L("已读，用在标题","Applied to the title","見出しに反映")],
    [L("做完再改英文版。","Then update the English version.","その後に英語版も直して。"),L("排在本轮后面","Queued after this turn","この後に予約")],
    [L("能带狗来吗？","Can I bring a dog?","犬も入れますか？"),question]
  ];
  return entries.map(([text,receipt])=>`<div class="me">${text}</div><div class="rc">${receipt}</div>`).join("")+says(0,L("可以，坐最外侧一排，牵好。","Yes, on a lead in the outer row.","リードを付けて端の列にお座りください。"));
};


const chatAt = (o = {}, k = "doc:guide", p = {}) => { Object.assign(F(), { cv: "", ask: false, ag: false, inc: false, why: "", txt: "", pkd: "", s_a: false, s_b: false, s_c: false, ...o }); S.msgs = {}; one(k, { conv: 1, ...p }); };
batch("118-1", () => (window.OB_BATCH_X || OB_BATCH)());
batch("120-1", inputExamples);
batch("121-1", () => ({ n: L("智能呈现", "Cards and next steps"), s: [
  ["next-in", L("下一步建议", "Next steps"), L("收在输入框里，不另占一行；一开始打字就让开", "Inside the input, no extra row. Gone once you type"), () => chatAt()],
  ["next-split", L("分屏里的下一步", "Next steps in a split"), L("窄到 600 左右也是同一个位置", "Same place near 600 wide"), () => { Object.assign(F(), { cv: "", ask: false, ag: false }); at([[["home", "doc:guide"], "doc:guide"], [["chat"], "chat"]], { f: 1 }); }],
  ["choose", L("让你选", "Choices"), L("能多选；选完收成一行，随时改", "Pick several. Collapses to one line"), () => chatAt({ cv: "pick", s_b: true, s_c: true }, "data:signup")],
  ["workcard", L("临时工作卡", "Work card"), L("把几处的东西拼成一张，能钉到首页", "Pulls several places together. Pin it home"), () => chatAt({ cv: "card" }, "data:signup")],
  ["workcard-text", L("只有文字时", "Text only"), L("同一件事，纯文字也说得清", "The same thing in plain text"), () => chatAt({ cv: "card", txt: 1 }, "data:signup")],
  ["home", L("项目首页", "Project home"), L("在办的、跨对话等着的；闲聊不进", "Work under way, across conversations"), () => { F().sorted = ""; one("home"); }],
  ["tidy", L("智能整理", "Sort for me"), L("点了才排，说清理由，不对就说", "Only when asked. Says why, and takes corrections"), () => { F().sorted = true; F().ts = ""; one("home"); }],
  ["confirm", L("待确认", "To confirm"), L("从框里那个圆长出来，一次一件", "Grows from the circle, one at a time"), () => { S.done = {}; one("doc:guide", { pop: "card" }); }],
  ["worklist", L("事项清单", "Work list"), L("待确认、在办、办完、接下来", "To confirm, running, done, next"), () => { F().wl = "run"; one("doc:guide", { pop: "list" }); }],
  ["accept", L("收货", "Accepting work"), L("做到了什么、差什么，再问收不收", "What was done and what is missing"), () => { chatAt({ cv: "accept" }); const b = $("#cv .ct .sc"); if (b) b.scrollTop = 1e5; }]
] }));
