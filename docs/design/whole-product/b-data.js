/* 123-1 · 河岸放映会。各样例独立，在工作台页签、分屏和右栏之间保留同一份内存数据。 */
(() => {
  const table = "data:signup", slides = "ppt:intro", guide = "doc:guide", todo = "d123task", forms = "d123form";
  const state = () => F().d123, active = () => state() && state().batch === S.bat;
  Object.assign(JA, {"Screening intro":"上映案内", "Cover":"表紙", "The film":"作品紹介", "Getting here":"アクセス", "Thanks":"ご清聴ありがとうございました", "Add a slide":"スライドを追加"});
  const shows = () => [L("午后", "Matinee", "昼の回"), L("黄昏", "Dusk", "夕方の回"), L("夜场", "Night", "夜の回"), L("加映", "Late", "追加上映")];
  const show = () => L("场次", "Show", "上映回"), left = () => L("余座", "Seats left", "残席"), people = () => L("人数", "People", "人数");
  const signup = () => L("报名表", "Signups", "申込表"), title = () => L("周六入场指引", "Saturday entry guide", "土曜日の入場案内");
  const project = () => L("河岸放映会", "Riverside screening", "川辺の上映会"), version = n => L(`第 ${n} 版`, `Version ${n}`, `第 ${n} 版`);
  const sources = () => L("查看出处", "View sources", "出典を見る"), cancel = () => L("取消", "Cancel", "キャンセル");
  const compare = () => L("对比版本", "Compare versions", "バージョンを比較"), word = () => L("导出 Word", "Export Word", "Word に書き出す");
  const templates = () => L("从模板新建", "New from template", "テンプレートから作成");
  const comments = () => L("评论与备注", "Comments and notes", "コメントとメモ");
  const button = (v, t, c = "s", x = "") => bt(t, "d123", v, c, x);
  const icon = (v, i, t, x = "") => ib(i, t, "d123", v, "", x);
  const row = (v, i, t) => rw({ i, n: t, a: "d123", v });
  const link = (id, i, t) => button("go-" + id, I(i) + t, "s q");
  const select = (k, label, value, opts) => `<label class="d123pick">${label}<select data-choice="${k}">${opts.map(([v, t]) => `<option value="${v}" ${String(value) === String(v) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
  const paragraph = text => `<p class="low sm d123line">${text}</p>`;
  const num = n => Number(n).toLocaleString(S.lang);
  const sample = (...extra) => select("sample", L("模拟", "Sample", "サンプル"), state().sample, [
    ["ok", L("正常", "Ready", "通常")], ["loading", L("加载中", "Loading", "読込中")],
    ["error", L("读取失败", "Read error", "読込失敗")], ["denied", L("无权限", "No access", "権限なし")], ...extra
  ]);
  const issue = subject => {
    const s = state().sample;
    if (s === "loading") return `<p role="status" aria-busy="true">${L(`正在读取${subject}…`, `Loading ${subject}…`, `${subject}を読み込んでいます…`)}</p>${button("ready", L("模拟读完", "Finish loading", "読込を完了"))}`;
    if (s === "denied") return `<p role="status">${L(`没有查看「${subject}」的权限。请联系项目负责人。`, `Ask the project owner for access to ${subject}.`, `「${subject}」の閲覧権限をプロジェクト管理者に依頼してください。`)}</p>`;
    if (s === "error") return `<p role="alert">${L(`暂时读不到「${subject}」。`, `Could not load ${subject}.`, `「${subject}」を読み込めませんでした。`)}</p>${button("ready", L("重新读取", "Retry loading", "再読み込み"))}`;
    return "";
  };
  // Keep the whole-product controls and tokens. Only the data table owns horizontal scrolling.
  const css = document.createElement("style");
  css.textContent = `
    .d123{overflow-wrap:anywhere;letter-spacing:normal}
    .d123 :is(.pg,h1,h2){letter-spacing:normal}
    .d123 .pg{margin:8px 0 22px}
    .d123 .h2{margin-top:22px}
    .d123 .bt{height:auto;min-height:32px;max-width:100%;white-space:normal;line-height:1.4;text-align:center;padding-block:5px}
    .d123 .seg{max-width:100%;flex-wrap:wrap}
    .d123 .seg button{padding-inline:9px}
    .d123pick{display:inline-flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:13px;color:var(--low);max-width:100%}
    .d123 :is(select,input,textarea){font:inherit;color:var(--ink);background:var(--paper);border:1px solid var(--edge);border-radius:8px;padding:5px 8px;min-height:32px;max-width:100%;min-width:0}
    .d123 textarea{resize:vertical;width:100%;display:block;margin:10px 0}
    .d123line{margin:10px 0;line-height:1.65}
    .d123foot{margin:24px 0 10px;display:flex;align-items:center;flex-wrap:wrap;gap:9px;color:var(--low)}
    .d123foot .d123pick{font-size:12px}
    .d123foot .d123pick select{color:var(--low)}
    .d123rail{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-block:16px}
    .d123 .tw{margin:14px 0;max-height:clamp(185px,44vh,520px);scroll-padding-block:48px}
    .d123 .tb{border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}
    .d123 .tb :is(th,td){padding:7px 9px;vertical-align:middle}
    .d123 .tb :is(th,td):first-child{padding-left:4px}
    .d123 .tb th,.d123 .tb tfoot td{position:sticky;background:var(--paper);z-index:1}
    .d123 .tb th{top:0}
    .d123 .tb tfoot td{bottom:0;border-top:1px solid var(--edge)}
    .d123 .tb input{font-variant-numeric:tabular-nums;text-align:inherit;border-color:transparent;width:5.2em;padding-inline:4px}
    .d123 .tb input:is(:focus,:hover){border-color:var(--edge)}
    .d123 .tb input[type=text]{width:100%;min-width:140px;text-overflow:ellipsis}
    .d123 .tb input[type=text]:focus{text-overflow:clip}
    .d123 .tb input[type=date]{width:10.5em}
    .d123 .tb :is(tr:focus-within,tr:hover) td{background:var(--mist)}
    .d123 .tb .d123name{min-width:150px;width:45%}
    .d123 .tb input:invalid{border-color:var(--bad)}
    .d123 .tb .d123new{color:var(--accent)}
    .d123vis{width:100%;min-height:245px;aspect-ratio:16/10;padding:6%;border-radius:14px;background:var(--mist);display:flex;flex-direction:column}
    .d123vis:has(.cover){min-height:345px}
    .d123vis h2{font-size:clamp(17px,3.5cqw,24px);line-height:1.4}
    .d123vis .bars{gap:6%;padding-top:10px;min-height:136px}
    .d123vis .bars i{background:var(--low)}
    .d123vis .bars .m i{background:var(--accent)}
    .d123vis .cover{height:76px;min-height:76px;margin:0 0 10px}
    .d123vis .cover>div{display:none}
    .d123 .d123edit{white-space:pre-wrap;min-height:1.6em}
    .d123edit:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
    .d123mark{padding-left:12px;border-left:2px solid var(--edge)}
    .d123mark [data-v^=source]{margin-left:-9px;color:var(--accent);font-size:12px}
    .d123mark:not(.d123ai){border-color:transparent}
    .d123mark:not(.d123ai) [data-v^=source]{display:none}
    .ct>.d123bar{min-height:48px;height:auto;display:flex;align-items:center;gap:4px;padding:6px 12px;flex-wrap:wrap;position:relative;z-index:4}
    .d123bar .d123tools{display:flex;gap:3px;margin-left:auto;align-items:center;flex-wrap:wrap}
    .d123bar .ib{width:32px;height:32px}
    .d123bar .d123status{display:flex;align-items:center;min-width:0;gap:7px;flex:1 1 0}
    .d123bar .d123status [role=status]{flex:none}
    .d123 .d123status>span:last-child{flex:none}
    .d123 .d123status:has(.d123dup){overflow:hidden}
    .d123bar .d123menu{position:absolute;right:8px;top:100%;background:var(--float);box-shadow:var(--pop);border-radius:12px;padding:8px 16px;width:min(260px,95%);max-height:40vh;overflow:auto}
    @container (max-width:820px){.d123bar .d123save,.d123bar .d123dup{display:none}}
    @container (max-width:535px){.d123bar .d123status{order:1;flex-basis:100%;flex-wrap:wrap}}
    .scrim:has(.d123){grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
    .dlg:has(.d123){width:min(580px,100%);max-height:100%;padding:22px clamp(16px,3vw,28px);overscroll-behavior:contain;animation:none}
    .d123diff{margin-top:14px;padding-top:12px;border-top:1px solid var(--rule)}
    .d123diff :is(del,ins){display:block;white-space:pre-wrap}
    .d123 .d123block{border-top:1px solid var(--rule);padding:18px 0;line-height:1.75}
    .d123 .d123block>h2{font-size:16px;font-weight:600;margin:0 0 8px}
    .d123 :is(.d123alert,[role=alert]){color:var(--bad)}
    :is(.phone .d123,.phone [data-id^=d123]) :is(.bt,.ib,input,select,.seg button,.rw,summary){min-width:44px;min-height:44px}
    .phone .d123 .ib,.phone [data-id^=d123] .ib{width:44px;height:44px}
    .d123 .sw::before{content:"";position:absolute;inset:-12px -4px}
    @media (pointer:coarse){.d123 :is(.bt,.ib,input,select,.seg button,.rw,summary){min-width:44px;min-height:44px}.d123 .ib{width:44px;height:44px}}
    @media (prefers-reduced-motion:reduce){.d123 *{transition:none!important}}
  `;
  document.head.append(css);

  const records = () => {
    const names = [L("青禾社区放映志愿者小组", "Greenfield community film volunteers", "青葉地区上映ボランティアチーム"), "周宁", "林夏", "陈默", "高远", "田心", "佐藤", "Mira", "Bo", "Jin", "陆雨", "叶帆"];
    return [6, 2, 4, 8, 3, 1, 0, "", 14, 12, 16, 9, 11, 18, 20, 22, 24, 36].map((n, i) => ({
      id: i, name: i < names.length ? names[i] : L(`放映小组 ${i - 11}`, `Film club ${i - 11}`, `上映会グループ ${i - 11}`),
      date: "2026-12-" + (18 - Math.floor(i / 4)), qty: String(n), group: [2, 1, 0, 0, 1, 2, 0, 0, 0, 1, 0, 1, 2, 2, 1, 1, 2, 2][i]
    }));
  };
  const perPage = 8;
  const sum = (rows, fn) => rows.reduce((a, r) => a + Number(fn(r) || 0), 0);
  const groups = () => state().capacity.map((cap, i) => {
    const rows = state().rows.filter(r => r.group === i), count = sum(rows, r => r.qty);
    return { i, count, cap, rows: rows.length, free: cap - count, time: ["14:00", "17:00", "19:00", "21:00"][i] };
  });
  const snapshot = () => groups().map(({ i, count }) => ({ i, count }));
  const totals = () => {
    const s = state(), list = groups();
    return s.details ? `<td>${L("合计", "Total", "合計")} · ${num(s.rows.length)}</td><td></td><td class="ra">${num(sum(list, g => g.count))}</td><td></td>` :
      `<td>${L("合计", "Total", "合計")}</td><td class="ra">${num(s.rows.length)}</td>${["count", "cap", "free"].map(k => `<td class="ra">${num(sum(list, g => g[k]))}</td>`).join("")}`;
  };
  const input = (field, value, label, type = "number") => `<input type="${type}" data-cell="${field}" aria-label="${esc(label)}" value="${esc(value)}" ${type === "number" ? 'min="0" step="1" placeholder="—"' : ""} ${field.startsWith("cap") ? "required" : ""}>`;
  function tableBody() {
    const s = state(), start = s.page * perPage, cols = s.details ?
      [L("报名人或团体", "Name or group", "氏名・団体名"), L("报名日期", "Signup date", "申込日"), people(), show()] :
      [show(), L("记录数", "Rows", "件数"), people(), L("容量", "Seats", "定員"), left()];
    const body = s.details ? s.rows.slice(start, start + perPage).map((r, i) =>
      `<tr><td class="d123name">${input("name-" + r.id, r.name, cols[0] + " " + (i + start + 1), "text")}</td>
        <td>${input("date-" + r.id, r.date, cols[1] + " " + (i + start + 1), "date")}</td>
        <td class="ra">${input("qty-" + r.id, r.qty, people() + " " + (i + start + 1))}</td>
        <td class="nw">${shows()[r.group]}</td></tr>`).join("") :
      groups().map(g => `<tr><td><b>${shows()[g.i]}</b> <span class="low sm">${g.time}</span></td>
        <td class="ra">${g.rows}</td><td class="ra">${num(g.count)}</td>
        <td class="ra">${input("cap-" + g.i, g.cap, shows()[g.i] + " " + cols[3])}</td><td class="ra" data-free="${g.i}">${num(g.free)}</td></tr>`).join("");
    return `<div class="tw"><table class="tb" aria-label="${signup()}"><thead><tr>${cols.map((c, i) => `<th scope="col" class="${i && (!s.details || i === 2) ? "ra" : ""}">${c}</th>`).join("")}</tr></thead>
      <tbody>${body}</tbody><tfoot><tr data-d123-total>${totals()}</tr></tfoot></table></div>
      ${s.details ? `<div class="fx wrap sm low">${start + 1}–${Math.min(s.rows.length, start + perPage)} / ${s.rows.length}<span class="sp"></span>
        ${button("prev", L("上一页", "Previous", "前へ"), "s", s.page ? "" : "disabled")}
        ${button("next", L("下一页", "Next", "次へ"), "s", start + perPage < s.rows.length ? "" : "disabled")}</div>` : ""}`;
  }
  const saved = () => L("已保存", "Saved", "保存済み");
  const saving = () => L("保存中…", "Saving…", "保存中…");
  const saveStatus = () => {
    const s = state();
    if (s.write === "lost") return `${L("保存结果未返回，修改已保留。", "No reply. Your edit is still here.", "保存結果が届いていません。変更は残っています。")} ${button("check", L("核对保存结果", "Check save", "保存結果を確認"))}`;
    if (s.write === "error") return `${L("尚未保存，修改已保留。", "Changes kept but not saved.", "未保存です。変更は残っています。")} ${button("save", L("重新保存", "Retry save", "再保存"))}`;
    return s.write === "busy" ? saving() : saved();
  };
  function dataView() {
    const s = state();
    const content = issue(signup()) || (s.rows.length ? `<div class="fx wrap">${seg(s.details ? "detail" : "group", [["group", L("按场次", "By show", "上映回別")], ["detail", L("逐条", "Rows", "明細")]], "d123")}
      <span class="sp"></span>${button("add", I("plus") + L("追加一行", "Append row", "行を追加"))}</div>
      ${tableBody()}
      ${s.capacity.length === 3 ? `<div class="fx wrap">${paragraph(L("官网加映一场，已报 35 人。", "35 people signed up for a late show.", "追加上映に35名の申込みがあります。"))}<span class="sp"></span>${button("merge", L("并入加映", "Add late show", "追加上映を反映"))}</div>` : ""}` :
      `<p>${L("还没人报名。", "No signups yet.", "申込みはまだありません。")}</p>${button("add", L("添加第一条", "Add first row", "最初の行を追加"))}`);
    return `<header class="d123 d123bar"><span class="sp"></span><span class="low sm" role="status" data-d123-save>${saveStatus()}</span></header>
      <div class="sc d123"><h1 class="pg">${signup()}</h1>${content}
      <div class="d123foot">${sample(["empty", L("空表", "Empty", "空の表")])}
        ${link(forms, "rows", L("问卷结果", "Responses", "回答"))}
        ${kind() === "phone" || !showing(slides) ? link(slides, "slides", L("看图表", "Chart", "グラフ")) : ""}
        ${link("flow", "branch", L("查询", "Query", "検索"))}</div></div>`;
  }
  const newResponse = () => ({ id: "form19", name: "何川", date: "2026-12-18", qty: "2", group: 2 });
  const queued = () => state().incoming && !state().rows.some(r => r.id === "form19");
  function deliver() {
    const s = state();
    if (queued() && s.enabled) { s.rows.unshift(newResponse()); s.tested = false; }
    s.page = 0;
  }
  function formView() {
    const s = state(), auto = L("新答卷自动追加", "Append new replies automatically", "新しい回答を自動追加");
    return `<header class="d123 d123bar">${link(table, "table", signup())}</header><div class="sc d123"><h1 class="pg">${L("放映会报名问卷", "Screening signup form", "上映会の申込フォーム")}</h1>
      <div class="d123block"><h2>${L("最新答卷", "Latest response", "最新の回答")}</h2>
      <p>${s.incoming ? "何川 · " + shows()[2] + " · 2" : L("等待新答卷", "Waiting for a new response", "新しい回答を待っています")}</p>
      <div class="d123foot">${button("receive", s.incoming ? L("模拟重复投递", "Simulate redelivery", "再配信を試す") : L("模拟收到一份", "Simulate a reply", "回答を受け取る"))}</div></div>
      <div class="d123block"><h2>${L("存成数据表", "Save to a table", "表に保存")}</h2>
      ${select("target", L("存到", "Destination", "保存先"), s.target, [["existing", signup()], ["new", L("新建 · 本周答卷", "New · Weekly replies", "新規 · 今週の回答")]])}
      ${s.target === "new" ? `<div class="d123line">${!s.enabled ? button("enabled", L("目标已停用 · 模拟重新启用", "Destination disabled · Re-enable", "保存先は停止中・再開を試す")) : s.weekly ? paragraph(L(`本周答卷 · 已存 ${s.weekly.length} 条，原表未改。`, `Weekly replies · ${s.weekly.length} saved. Original unchanged.`, `今週の回答・${s.weekly.length}件を保存。元の表は変更されません。`)) : button("weekly", L("另存一张新表", "Save a new table", "別の表に保存"), "s p", s.enabled ? "" : "disabled")}</div>` : `<div class="fx wrap d123line">${sw(s.auto, "d123", "auto", auto)}${auto}</div>
      <p role="status">${!s.enabled ? L("目标已停用，问卷仍正常接收。", "The destination is disabled. Responses are still collected.", "保存先は停止中です。回答の収集は続きます。") :
        queued() ? L("有 1 份尚未进表。", "One response is missing from the table.", "未反映の回答が1件あります。") :
        s.incoming ? L("已进表，同一份答卷只算一次。", "Added once. Repeat deliveries are ignored.", "同じ回答は一度だけ反映されます。") :
        L("已收答卷都已进表。", "All responses are in the table.", "受け取った回答はすべて反映済みです。")}</p>
      <div class="d123foot">${button("enabled", s.enabled ? L("模拟停用", "Disable in sample", "停止を試す") : L("模拟重新启用", "Re-enable in sample", "再開を試す"))}
      ${s.enabled && queued() ? button("fill", L("只补缺少的 1 份", "Add missing response", "未反映の1件を追加"), "s p") : ""}</div>`}</div></div>`;
  }
  const stale = () => JSON.stringify(snapshot()) !== JSON.stringify(state().chart);
  const frozen = () => L("已定稿，图表已冻结", "Final · chart frozen", "確定済み・グラフを固定");
  const refresh = () => L("刷新最新数据", "Refresh latest data", "最新のデータに更新");
  const picture = () => COVER("", "", L("河岸月色插图", "Moonlit riverside", "月夜の川辺"));
  const chartTitle = () => L("周六各场报名人数", "Saturday signups by show", "土曜日の上映回別申込人数");
  function chart(rows, image, heading) {
    const high = Math.max(1, ...rows.map(g => g.count));
    return `<section class="d123vis">${image ? picture() : ""}<h2>${esc(heading)}</h2>
      <span class="low sm">${people()} · ${num(sum(rows, r => r.count))}</span>
      <div class="bars" role="list">${rows.map(g => `<div role="listitem" class="${g.count === high ? "m" : ""}"><b>${num(g.count)}</b>
        <i style="height:calc((100% - 56px) * ${g.count / high})"></i><span>${shows()[g.i]}</span></div>`).join("")}</div></section>`;
  }
  function marked(key, initial, tag = "p") {
    const s = state();
    return `<div class="d123mark ${key in s.edits ? "" : "d123ai"}">
      ${button("source-" + key, I("spark") + L("AI 起草 · 可编辑", "AI draft · editable", "AI 下書き・編集可"), "s q")}
      <${tag} class="d123edit" data-copy="${key}" role="textbox" aria-label="${L("编辑内容", "Edit text", "内容を編集")}" contenteditable="plaintext-only">${esc(s.edits[key] ?? initial)}</${tag}></div>`;
  }
  const speakerNote = () => L("把余座留给现场报名的观众。", "Keep remaining seats for walk-ins.", "空席は当日参加の方に残します。");
  const pptExport = () => L("导出 PPT", "Export PPT", "PPT を書き出す");
  function slideView() {
    const s = state(), unavailable = issue(signup()), old = stale();
    const notice = s.final ? frozen() : unavailable || (old ? L("报名表已更新，图表还保留原数据。", "Signups changed. The chart still shows the earlier figures.", "申込表が更新されました。グラフは更新前の値です。") :
      L("图表与报名表一致", "Chart up to date", "申込表と一致しています"));
    return `<header class="d123 d123bar">${link(table, "table", signup())}<span class="sp"></span>
      ${s.final ? button("duplicate", L("另存草稿", "New draft", "下書きに複製")) : button("final", L("定稿", "Finalize", "確定"), "s q")}
      ${button("ppt", pptExport())}</header>
      <div class="sc d123">${chart(s.chart, s.image, chartTitle())}
      <div class="fx wrap d123line"><div class="sm" role="status">${notice}</div><span class="sp"></span>
        ${!s.final && old && !unavailable ? button("refresh", refresh(), "s p") : ""}</div>
      ${!s.final ? `<div class="fx wrap">
        ${button("image", I("img") + (s.image ? L("移除图片", "Remove image", "画像を外す") : L("插入图片", "Insert image", "画像を挿入")))}
        ${button("chart", I("table") + L("选择图表数据", "Choose chart data", "グラフのデータを選ぶ"), "s", unavailable ? "disabled" : "")}</div>` : ""}
      <h2 class="h2">${L("讲者备注", "Speaker notes", "発表者ノート")}</h2>
      ${s.final ? `<p>${esc(s.edits.slide ?? speakerNote())}</p>` : marked("slide", speakerNote())}
      <div class="d123foot">${button("source-slide", sources(), "s q")}
      ${s.finalized && !s.final ? button("finalCopy", L("查看定稿", "View final copy", "確定版を見る")) : ""}
      ${s.exported ? button("preview", L("查看上次导出", "View last export", "前回の書き出しを見る")) : ""}
      ${s.final ? button("moreSignups", L("模拟报名增加", "Simulate more signups", "申込みの増加を試す")) : sample()}</div></div>`;
  }
  function slideDialog(k) {
    const s = state();
    if (k === "image") return `<h2>${L("选取文稿中的图片", "Choose a document image", "文書の画像を選ぶ")}</h2>
      ${paragraph(title() + " · " + version(3))}<div class="d123vis" style="min-height:0;aspect-ratio:auto">${picture()}</div>
      ${actions("insert", L("插入选中的图片", "Insert selected image", "選択した画像を挿入"))}`;
    if (k === "chart") return `<h2>${L("插入汇总图", "Insert summary chart", "集計グラフを挿入")}</h2>
      ${paragraph([signup(), show(), people()].join(" · "))}${chart(snapshot(), false, chartTitle())}
      ${actions("insert-chart", L("替换本页图表", "Replace this chart", "このグラフを置換"))}`;
    const file = k === "finalCopy" ? s.finalized : k === "preview" && s.exported, data = file || { chart: s.chart, image: s.image, note: s.edits.slide ?? speakerNote() };
    return `<h2>${k === "finalCopy" ? frozen() : file ? L("放映介绍.pptx · 模拟预览", "Screening.pptx · Sample preview", "上映案内.pptx・プレビュー例") : k === "final" ? L("定稿后保留这组数字", "Keep these numbers in the final copy", "この数値で確定") : pptExport()}</h2>
      ${paragraph(k === "finalCopy" ? chartTitle() : file ? L("导出时的独立快照", "Snapshot taken at export", "書き出し時のスナップショット") :
        L("按画面冻结，不自动刷新。原表变化后，这份快照不变。", "Freezes what you see. Later changes to the table leave this copy intact.", "表示中の内容で固定します。元の表を変更してもこの内容は変わりません。"))}
      ${chart(data.chart, data.image, chartTitle())}${paragraph(esc(data.note))}
      ${file ? "" : actions(k === "final" ? "freeze" : "export", k === "final" ? L("确认定稿", "Finalize", "確定する") : L("模拟导出快照", "Simulate export", "書き出しを試す"))}`;
  }

  // Immutable fixed versions, separately editable draft, separate personal template and project copy.
  const baseVersion = n => [
    n === 1 ? L("放映在河岸露台举行，请提前规划出行。", "Please plan your journey to the riverside terrace.", "川辺のテラスで上映します。時間に余裕を持ってお越しください。") :
      L("本周六在河岸露台放映。沿河步道临时封闭，请给路上多留十分钟。", "The screening is on the riverside terrace. The river path is closed, so allow ten extra minutes.", "土曜日は川辺のテラスで上映します。遊歩道が通行止めのため、10分早めにお越しください。"),
    n < 3 ? L("南门 19:00 开放。", "South gate opens at 19:00.", "南門は19時に開きます。") : L("东门 18:30 开放，放映仍在 19:00 开始。", "East gate opens at 18:30. The film still starts at 19:00.", "東門は18時30分に開きます。上映は19時からです。"),
    n < 3 ? L("请打印报名凭证。", "Print your ticket.", "申込票を印刷してください。") : null,
    n < 3 ? null : L("如遇下雨，改到东门旁的放映厅。", "If it rains, go to the hall by the east gate.", "雨天時は東門横のホールで上映します。")
  ];
  const fixed = n => state().versions[n] || baseVersion(n);
  const current = () => {
    const s = state();
    return baseVersion(3).map((p, i) => s.edits["doc" + i] ?? p);
  };
  const verChoices = () => Array.from({ length: state().count }, (_, i) => [i + 1, version(i + 1)]);
  const saveVersion = () => L("存为固定版本", "Save as fixed version", "固定版として保存");
  const personal = () => L("个人空间", "Personal space", "個人スペース");
  const templateTitle = () => state().templateTitle ?? L("放映会入场指引", "Screening guide", "上映会の入場案内");
  const saveTemplate = () => L("存为个人模板", "Save as personal template", "個人テンプレートに保存");
  const toolIcon = (name, path) => { P["d123" + name] = path; };
  toolIcon("star", "m12 3 2.8 5.9 6.2.8-4.5 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.7l6.2-.8z");
  toolIcon("more", "M5 12h.1M12 12h.1M19 12h.1M5 11a1 1 0 1 0 .01 0M12 11a1 1 0 1 0 .01 0M19 11a1 1 0 1 0 .01 0");
  toolIcon("diff", "M5 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 8v8q0 2 2 2h2m6-2V8q0-2-2-2h-2M9 16l2 2-2 2M15 4l-2 2 2 2");
  function pageView() {
    const s = state(), more = L("更多", "More", "その他");
    if (s.list) return `<div class="sc d123"><h1 class="pg">${L("文稿", "Documents", "文書")}</h1>
      ${button("templates", templates())}${row("read", "doc", title())}${s.copy ? row("openCopy", "doc", esc(s.copy.title)) : ""}${(s.copies || []).map((copy, i) => row("savedCopy-" + i, "doc", esc(copy.title) + " · " + version(copy.rev))).join("")}</div>`;
    return `<header class="d123 d123bar">
      ${icon("list", "back", L("返回文档列表", "Back to documents", "文書一覧に戻る"))}
      <div class="d123status sm low"><span class="el d123dup">${title()}</span><span role="status" data-d123-status>${s.saving ? saving() : saved()}</span><span>${project()}</span></div>
      <div class="d123tools">${button("fix", saveVersion(), "s q d123save")}
        ${icon("compare", "d123diff", compare())}${icon("notes", "chat", comments(), `aria-pressed="${isUp("d123notes")}"`)}
        ${icon("star", "d123star", s.star ? L("取消收藏", "Unstar", "お気に入りを解除") : L("收藏", "Star", "お気に入り"), `aria-pressed="${!!s.star}"`)}
        ${icon("more", "d123more", more, `aria-expanded="${!!s.more}"`)}</div>
      ${s.more ? `<nav class="d123menu" aria-label="${more}">${row("fix", "note", saveVersion())}${row("template", "doc", saveTemplate())}
        ${row("templates", "plus", templates())}${row("word", "share", word())}${row("source-doc0", "branch", sources())}</nav>` : ""}
      </header><div class="sc d123"><article class="doc"><h1>${title()}</h1>
        ${marked("doc0", baseVersion(3)[0])}
        <h2>${L("入场时间", "Doors open", "開場時間")}</h2>
        <p class="d123edit" data-copy="doc1" contenteditable="plaintext-only" role="textbox" aria-label="${L("入场时间", "Entry time", "開場時間")}">${esc(current()[1])}</p>
        <h2>${L("雨天安排", "If it rains", "雨天時")}</h2><p>${current()[3]}</p></article>
      <div class="d123foot">${button("source-doc0", I("branch") + sources(), "s q")}
        ${link(slides, "slides", L("演示稿", "Slides", "スライド"))}${link(todo, "todo", L("待办", "To-do", "タスク"))}</div></div>`;
  }
  const actions = (v, label, disabled = false) => `<div class="d123rail">${button("close", cancel(), "s q")}${button(v, label, "s p", disabled ? "disabled" : "")}</div>`;
  function compareDialog() {
    const s = state(), choices = verChoices(), a = fixed(s.before), b = fixed(s.after);
    const changed = a.flatMap((text, i) => text === b[i] ? [] : [`<div class="d123diff"><small class="low">${L(`第 ${i + 1} 段`, `Paragraph ${i + 1}`, `段落 ${i + 1}`)} · ${text === null ? L("新增", "Added", "追加") : b[i] === null ? L("删除", "Removed", "削除") : L("修改", "Changed", "変更")}</small>${text === null ? "" : `<del>${esc(text)}</del>`}${b[i] === null ? "" : `<ins>${esc(b[i])}</ins>`}</div>`]);
    const problem = issue(compare()) || (s.before === s.after ? L("请选择两个不同的固定版本。", "Choose two different fixed versions.", "異なる固定版を2つ選んでください。") : "");
    return `<h2>${compare()}</h2>${paragraph(title())}
      <div class="fx wrap">${select("before", L("对比前", "Before", "比較前"), s.before, choices)}
      ${select("after", L("对比后", "After", "比較後"), s.after, choices)}</div>
      ${problem || changed.join("") || paragraph(L("两版内容相同。", "The versions match.", "両方の内容は同じです。"))}
      <div class="d123foot">${sample()}<span class="sp"></span>${button("word", word(), "s p", problem ? "disabled" : "")}</div>`;
  }
  function wordDialog() {
    const s = state(), problem = issue(word());
    return `<h2>${s.done ? L("模拟预览", "Sample preview", "プレビュー例") : word()}</h2>
      ${paragraph(title() + " · " + version(s.output) + ".docx")}
      ${s.done ? "" : select("output", L("导出版本", "Version to export", "書き出す版"), s.output, verChoices())}
      ${problem || `<div class="d123diff">${fixed(s.output).filter(t => t !== null).map(p => `<p class="d123line">${esc(p)}</p>`).join("")}</div>`}
      ${s.done ? button("word", L("再选一版", "Choose another version", "別の版を選ぶ")) :
        `${paragraph(L("只含所选固定版正文，不含评论、备注和内部标记。", "Includes the selected version without comments, notes or internal marks.", "選んだ固定版の本文だけを書き出します。コメント、メモ、内部の印は含まれません。"))}
        ${sample()}${actions("docx", L("模拟导出", "Simulate export", "書き出しを試す"), !!problem)}`}`;
  }
  function templateDialog(k) {
    const s = state(), name = esc(templateTitle());
    if (k === "template") return `<h2>${saveTemplate()}</h2>${paragraph(title() + " → " + personal())}
      <label>${L("模板名称", "Template name", "テンプレート名")} <input data-template-name value="${esc(s.nameDraft ?? templateTitle())}"></label>
      ${paragraph(L("保存当前正文。发布前只有你能使用。", "Saves the current text for your use until published.", "今の本文を保存します。公開するまで自分だけが使えます。"))}
      ${actions("store", saveTemplate(), !(s.nameDraft ?? templateTitle()).trim())}`;
    if (k === "publish") return `<h2>${L("发布到项目", "Publish to project", "プロジェクトに公開")}</h2>
      ${paragraph(`${personal()} › ${name} · ${version(s.templateRev)} → ${project()}`)}
      ${paragraph(L("项目成员可用这一版新建文稿。之后修改个人模板，不会改变已发布的版本。", "Members can start a document from this copy. Later edits stay private.", "メンバーはこの版から文書を作れます。その後の編集は公開した版に反映されません。"))}
      ${actions("publishNow", L("发布这一版", "Publish this version", "この版を公開"))}`;
    if (k === "copy") return `<h2>${esc(s.copy.title)}</h2>${paragraph(project() + " · " + L("独立副本", "Independent copy", "別の文書"))}
        <label>${L("正文", "Body", "本文")}<textarea rows="7" data-copy-text>${esc(s.copy.text)}</textarea></label>
        ${button("templates", templates())}`;
    return `<h2>${templates()}</h2><div class="d123block"><h2>${personal()}</h2>
      ${s.template ? `<strong>${name}</strong> · ${version(s.templateRev)}${paragraph(esc(s.template[0]))}
        <div class="fx wrap">${sw(s.preferred, "d123", "default", L("设为默认", "Set as default", "既定にする"))}${L("设为默认", "Set as default", "既定にする")}
        ${s.published?.rev !== s.templateRev ? button("publish", L("发布到项目…", "Publish to project…", "プロジェクトに公開…")) : ""}</div>` :
        `${paragraph(L("还没有个人模板。", "No personal templates yet.", "個人テンプレートはまだありません。"))}${button("template", saveTemplate())}`}
      </div><div class="d123block"><h2>${project()}</h2>
      ${s.published ? `<strong>${esc(s.published.title)}</strong> · ${version(s.published.rev)}
        ${paragraph(L("引用只读。另存一份后就能改。", "Read-only reference. Save a copy to edit.", "参照は読み取り専用です。別の文書に保存すると編集できます。"))}
        <div class="fx wrap">${s.copy ? button("openCopy", L("继续编辑副本", "Continue editing", "編集を続ける")) : ""}
        ${!s.copy || s.copy.rev !== s.published.rev ? button("copy", L("另存为项目文稿", "Save a project copy", "プロジェクトに別名で保存"), "s p") : ""}</div>` :
        paragraph(L("还没有发布到这个项目的模板。", "Nothing has been published here yet.", "ここにはまだテンプレートが公開されていません。"))}</div>`;
  }
  function sourcesPanel(id) {
    const s = state(), key = s.ref, owner = key === "slide" ? chartTitle() : key === "todo" ? L("核对入场路线", "Check the route", "入場経路を確認") : title();
    const names = [L("场地通知", "Venue notice", "会場のお知らせ"), L("志愿者值班表", "Volunteer roster", "ボランティア当番表"), signup()];
    const quotes = [baseVersion(3)[1], L("志愿者 18:00 在东门集合。", "Volunteers meet at the east gate at 18:00.", "ボランティアは18時に東門に集合します。"), L("夜场 96 人报名。", "96 signed up for the night show.", "夜の回は96名が申し込みました。")];
    return `${hd(id)}<div class="sc d123"><strong>${owner}</strong>
      ${paragraph(key in s.edits ? L("你已编辑，原始出处保留。", "Edited by you. Original sources retained.", "編集済みです。元の出典は残っています。") : L("由编辑助理起草", "Drafted by the writing assistant", "編集アシスタントの下書き"))}
      ${key === "doc0" ? "" : link(guide, "doc", title())}
      ${names.map((name, i) => `<div class="d123diff"><b>${name}</b> · ${version([2, 1, 3][i])}
        ${i === 1 && s.missing ? paragraph(L("原件已删除，仅保留引用时的信息。", "Original deleted. Citation details retained.", "原本は削除されました。引用時の情報だけを表示します。")) :
          `<details><summary>${L("查看引用段落", "Read excerpt", "引用箇所を見る")}</summary>${paragraph(quotes[i])}</details>`}</div>`).join("")}
      <div class="d123foot">${button("missing", s.missing ? L("还原样例", "Restore sample", "例を戻す") : L("模拟原件删除", "Simulate deletion", "原本の削除を試す"))}</div></div>`;
  }
  const reply = () => L("回复评论", "Reply", "返信");
  function notesPanel(id) {
    const s = state();
    return `${hd(id)}<div class="sc d123"><strong>${title()}</strong><div class="d123line">
      ${seg(s.noteTab, [["comments", L("评论", "Comments", "コメント")], ["notesTab", L("块备注", "Block notes", "ブロックメモ")]], "d123")}</div>
      ${s.noteTab === "notesTab" ? `<p>${L("入场时间", "Doors open", "開場時間")}</p>${paragraph(L("留出半小时检票。", "Allow 30 minutes for checks.", "入場確認に30分を確保。"))}` :
        `<blockquote>${esc(current()[1])}</blockquote>${paragraph(L("制片 · 我会在入口放指示牌。", "Producer · I’ll put a sign at the gate.", "制作担当 · 入り口に案内板を置きます。"))}
          ${s.replies.map(r => `<p class="d123edit">${esc(r)}</p>`).join("")}
          ${s.readonly ? paragraph(L("评论权限已收回，草稿仍保留。", "Comment access removed. Your draft is kept.", "コメント権限が取り消されました。下書きは残っています。")) : `<textarea rows="2" aria-label="${reply()}" data-reply placeholder="${reply()}">${esc(s.reply)}</textarea>
          ${button("reply", L("发送", "Send", "送信"), "s p", s.reply.trim() ? "" : "disabled")}`}`}
      <div class="d123foot">${button("locate", L("定位到正文", "Show in document", "本文で表示"))}${s.noteTab === "comments" ? button("readOnly", s.readonly ? L("模拟恢复评论", "Restore access", "権限を戻す") : L("模拟收回评论权限", "Simulate access loss", "権限取消を試す"), "s q") : ""}</div></div>`;
  }
  function taskView() {
    return `<header class="d123 d123bar">${link(guide, "doc", title())}</header><div class="sc d123">
      <h1 class="pg">${L("核对入场路线", "Check the route", "入場経路を確認")}</h1>
      ${marked("todo", L("18:00 前在东门放好指示牌，提醒大家沿河步道封闭。", "Post a sign at the east gate before 18:00 about the river path closure.", "18時までに東門に遊歩道の通行止めを知らせる案内板を置く。"))}
      <div class="d123foot">${button("source-todo", sources())}${link(slides, "slides", L("演示稿", "Slides", "スライド"))}</div></div>`;
  }
  const run = () => L("试跑查询", "Test query", "検索を試す");
  const flowTitle = () => L("快满时写提醒", "Nearly full reminder", "残席が少ない回の通知");
  const flowFields = () => ({ name: show(), free: left(), time: L("开场", "Start", "開始") });
  function flowView() {
    const s = state(), fields = Object.entries(flowFields());
    if (s.sample === "setup") return `<div class="sc d123"><h1 class="pg">${flowTitle()}</h1>
      <section class="d123block"><h2>1　${L("报名表有变化时", "When signups change", "申込表が更新されたとき")}</h2></section>
      ${button("addQuery", I("plus") + L("添加查询步骤", "Add a query step", "検索ステップを追加"), "s p")}
      ${paragraph(L("从报名表选出符合条件的场次，再交给编辑起草。", "Find matching shows and pass them to the editor.", "該当する上映回を抽出して編集担当に引き渡します。"))}</div>`;
    const hit = groups().filter(g => g.free < s.limit && g.free >= 0);
    const problem = issue(signup()) || (s.sample === "column" ? L("余座列已移除。请重新选择可用列。", "Seats left was removed. Select an available column.", "残席の列が削除されました。別の列を選んでください。") : "");
    const preview = !problem && s.tested && hit.length && s.mapping.name && s.mapping.free;
    return `<header class="d123 d123bar">${link(table, "table", signup())}<span class="sp"></span>${button("try", I("play") + run(), "s p", problem ? "disabled" : "")}</header>
    <div class="sc d123"><h1 class="pg">${flowTitle()}</h1>
      <section class="d123block"><h2>1　${L("报名表有变化时", "When signups change", "申込表が更新されたとき")}</h2></section>
      <section class="d123block"><h2>2　${L("查询场次", "Find shows", "上映回を検索")}</h2>
        ${select("limit", L("余座少于", "Fewer seats left than", "残席が次の数未満"), s.limit, [10, 15, 20, 30].map(n => [n, n]))}
        <div class="d123line" role="status">${problem || (!s.tested ? L("条件已改，请重新试跑。", "Settings changed. Run the query again.", "条件を変更しました。もう一度試してください。") :
          hit.length ? hit.map(g => `<div class="fx wrap"><b>${shows()[g.i]}</b>${g.time}<span class="sp"></span>${left()} ${num(g.free)}</div>`).join("") :
            L("没有符合条件的场次，流程停在这里。", "No matching shows. This run stops here.", "該当する回がないため、ここで終了します。"))}</div>
        ${s.sample === "column" ? button("reconnect", L("改用「剩余座位」列", "Map to remaining seats", "「空席数」列に変更")) : ""}
        ${!problem ? `<div class="fx wrap">${fields.map(([key, t]) => button("map-" + key, (s.mapping[key] ? I("check") : "") + t, "s", `aria-pressed="${!!s.mapping[key]}"`)).join("")}</div>` : ""}
      </section>
      <section class="d123block"><h2>3　${L("交给编辑起草", "Hand off to the editor", "編集担当に下書きを依頼")}</h2>
        ${preview ? hit.map(g => {
          const label = shows()[g.i] + (s.mapping.time ? " " + g.time : "");
          return `<p>${L(`${label}还剩 ${num(g.free)} 个座位，想来的朋友请早点报名。`, `${label} has ${num(g.free)} seats left. Book soon.`, `${label}の残席は${num(g.free)}席です。お早めにお申し込みください。`)}</p>`;
        }).join("") : !s.mapping.name || !s.mapping.free ? L("提醒需要场次和余座两列。", "The draft needs the show and seats left.", "下書きには上映回と残席の両方が必要です。") :
          L("等待有效的查询结果。", "Waiting for query results.", "検索結果を待っています。")}
        ${paragraph(L("仅预览，未发送。", "Preview only. Nothing sent.", "プレビューです。送信していません。"))}
        ${preview ? select("station", L("交接方式", "Destination", "引き渡し先"), s.station, [["append", L("追加到提醒记录", "Append to reminder log", "通知記録に追加")], ["new", L("新建提醒记录表", "Create a reminder table", "通知記録の表を作成")]]) : ""}
        ${preview ? paragraph(s.station === "append" ? L(`拟追加 ${hit.length} 行。`, `Would append ${hit.length} row(s).`, `${hit.length}行を追加します。`) :
          L("拟新建一张表。", "Would create a new table.", "表を新規作成します。")) : ""}
      </section><div class="d123foot">${sample(["setup", L("尚无查询", "No query", "検索未設定")], ["column", L("字段失效", "Missing field", "列の削除")])}</div></div>`;
  }

  // The shared dialog renderer recreates its contents after every shell change. Keep focus in the active layer.
  const control = v => `[data-a="d123"][data-v="${v}"]`;
  const focus = selector => {
    const el = $$(selector).find(x => x.getClientRects().length);
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  function dialog(k, from, focusTarget) {
    const s = state();
    s.dialog = k;
    if (from) s.returnTo = from;
    s.more = false;
    S.pop = null;
    S.dlg = "d123";
    draw();
    focus(focusTarget || ".dlg .d123 :is(input,select,textarea,button:not([data-v=close]))");
  }
  function close() {
    const s = state();
    S.dlg = null;
    s.nameDraft = undefined;
    draw();
    focus(control(s.returnTo || "more"));
  }
  DLG.d123 = () => {
    const s = state(), k = s.dialog;
    const body = k === "compare" ? compareDialog() : k === "word" ? wordDialog() :
      ["ppt", "image", "chart", "final", "preview", "finalCopy"].includes(k) ? slideDialog(k) : templateDialog(k);
    return `<div class="d123"><div style="float:right">${icon("close", "x", L("关闭", "Close", "閉じる"))}</div>${body}</div>`;
  };
  function repaint(selector) {
    draw();
    if (selector) focus(selector);
  }
  function applyEdit(input) {
    const s = state(), [key, n] = input.dataset.cell.split("-");
    if (!input.validity.valid) { input.setAttribute("aria-invalid", "true"); input.reportValidity(); return; }
    input.removeAttribute("aria-invalid");
    if (key === "cap") {
      s.capacity[n] = Number(input.value);
      $(`[data-free="${n}"]`).textContent = num(groups()[n].free);
    } else s.rows.find(r => String(r.id) === n)[key] = input.value;
    $("[data-d123-total]").innerHTML = totals();
    s.tested = false;
    const save = $("[data-d123-save]");
    if (s.write !== "lost" && s.write !== "error") {
      s.write = "busy";
      clearTimeout(s.timer);
      s.timer = setTimeout(() => {
        if (!active() || state() !== s) return;
        s.write = "saved";
        const el = $("[data-d123-save]");
        if (el) el.textContent = saved();
      }, 350);
    }
    save.innerHTML = saveStatus();
    const sheet = $('[data-id="ppt:intro"] .ct');
    if (sheet && !s.final && key === "qty" && $(".d123vis", sheet)) {
      const scroll = $(".sc", sheet).scrollTop;
      sheet.innerHTML = slideView();
      $(".sc", sheet).scrollTop = scroll;
    }
  }
  function change(field, value) {
    const s = state();
    if (field === "sample") {
      if (s.sample === value) return;
      if (value === "empty") {
        s.kept = s.rows;
        s.rows = [];
        s.page = 0;
      } else if (s.sample === "empty" && s.kept) s.rows = s.kept;
      s.tested = value === "ok" && s.tested;
    }
    if (field === "limit") s.tested = false;
    s[field] = ["limit", "before", "after", "output"].includes(field) ? +value : value;
    repaint(`${S.dlg ? ".dlg" : ".foc"} [data-choice="${field}"]`);
  }
  document.addEventListener("change", e => {
    if (active() && e.target.dataset.choice && e.target.closest(".d123")) change(e.target.dataset.choice, e.target.value);
  });
  document.addEventListener("input", e => {
    const el = e.target;
    if (!active() || !el.closest(".d123")) return;
    const s = state();
    if (el.dataset.cell) applyEdit(el);
    if (el.dataset.copy) {
      s.edits[el.dataset.copy] = el.innerText;
      el.closest(".d123mark")?.classList.remove("d123ai");
      const status = $("[data-d123-status]");
      if (status && el.closest("article")) {
        status.textContent = saving();
        s.saving = true;
        clearTimeout(s.pageTimer);
        s.pageTimer = setTimeout(() => {
          if (!active() || state() !== s) return;
          s.saving = false;
          const updated = $("[data-d123-status]");
          if (updated) updated.textContent = saved();
        }, 350);
      }
      if (isUp("d123refs") && s.ref === el.dataset.copy) floats(true);
    }
    if (el.hasAttribute("data-template-name")) {
      s.nameDraft = el.value;
      $(control("store")).disabled = !el.value.trim();
    }
    if (el.hasAttribute("data-copy-text")) s.copy.text = el.value;
    if (el.hasAttribute("data-reply")) {
      s.reply = el.value;
      $(control("reply")).disabled = !el.value.trim();
    }
  });
  document.addEventListener("keydown", e => {
    if (!active() || e.isComposing || e.keyCode === 229) return;
    const s = state(), el = e.target;
    const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (S.dlg === "d123") {
      if (e.key === "Escape") { take(); close(); }
      if (e.key === "Tab") {
        const items = $$(".dlg .d123 :is(input,select,textarea,button):not(:disabled)");
        if (!items.includes(el) || el === (e.shiftKey ? items[0] : items.at(-1))) {
          take(); (e.shiftKey ? items.at(-1) : items[0]).focus();
        }
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { take(); $(".dlg .d123 .bt.p:not(:disabled)")?.click(); }
      return;
    }
    if (s.more && e.key === "Escape") { take(); s.more = false; return repaint(control("more")); }
    if (el.matches("[data-cell]") && el.closest(".d123") && e.key === "Enter") {
      take();
      if (!el.reportValidity()) return;
      const cells = $$(".d123 [data-cell]");
      const next = cells[cells.indexOf(el) + 1];
      if (next) next.focus(); else el.blur();
    }
    if (el.matches("[data-reply]") && el.closest(".d123") && e.key === "Enter" && !e.shiftKey) {
      take(); $(control("reply"))?.click();
    }
    if (e.key === "Escape" && ["d123refs", "d123notes"].includes(S.side) && !el.isContentEditable && !el.matches("input,textarea")) {
      take(); drop(S.side); repaint(control(s.backSide));
    }
  }, true);
  document.addEventListener("click", e => {
    if (!active()) return;
    const s = state();
    if (e.target.closest('[data-a=tour],[data-a=reset]')) { S.dlg = null; drop("d123refs"); drop("d123notes"); }
    if (S.dlg === "d123" && e.target.classList.contains("scrim")) {
      e.stopImmediatePropagation(); close(); return;
    }
    if (s.more && !e.target.closest(".d123menu") && !e.target.closest(control("more"))) {
      s.more = false;
      $(".d123menu")?.remove();
      $(control("more"))?.setAttribute("aria-expanded", "false");
    }
  }, true);
  A.d123 = (v, el) => {
    const s = state();
    if (!active() || !s) return;
    const invalid = $(".d123 input[data-cell]:invalid");
    if (invalid) { invalid.reportValidity(); return; }
    let target = control(v);
    if (v.startsWith("go-")) {
      const id = v.slice(3);
      if (id === table) s.details = true;
      open(id);
      return;
    }
    if (v.startsWith("savedCopy-")) {
      const index = Number(v.slice(10));
      [s.copy, s.copies[index]] = [s.copies[index], s.copy];
      return dialog("copy", "openCopy");
    }
    if (v.startsWith("source-")) {
      s.ref = v.slice(7); s.backSide = el.closest(".d123menu") ? "more" : v;
      s.more = false; S.side = "d123refs";
      return repaint('[data-id="d123refs"] .sc summary');
    }
    if (v.startsWith("map-")) {
      const key = v.slice(4);
      s.mapping[key] = !s.mapping[key];
      return repaint(target);
    }
    switch (v) {
      case "group": case "detail": s.details = v === "detail"; break;
      case "add": {
        const id = ++s.nextId;
        s.rows.unshift({ id, name: "", date: "2026-12-18", qty: "", group: 2 });
        s.details = true; s.page = 0; s.sample = "ok"; s.tested = false;
        target = `[data-cell="name-${id}"]`;
        break;
      }
      case "prev": case "next":
        s.page += v === "next" ? 1 : -1;
        target = ".d123 tbody input";
        break;
      case "merge":
        s.capacity.push(60);
        s.rows.unshift({ id: ++s.nextId, name: L("官网加映", "Late show", "追加上映"), qty: "35", date: "2026-12-18", group: 3 });
        s.page = 0; s.tested = false;
        target = control("detail");
        break;
      case "ready": s.sample = "ok"; target = S.dlg ? '.dlg [data-choice="sample"]' : '.foc [data-choice="sample"]'; break;
      case "save": case "check":
        s.write = "saved";
        target = ".d123 tbody input";
        toast(v === "check" ? L("已核对，先前已保存，无需再交。", "Already saved. No need to resubmit.", "保存済みです。再送は不要です。") : saved());
        break;
      case "enabled": s.enabled = !s.enabled; break;
      case "auto": s.auto = !s.auto; break;
      case "receive": s.incoming = true; if (s.auto && s.target === "existing") deliver(); break;
      case "fill": deliver(); target = control("go-" + table); break;
      case "weekly": s.weekly = [...(queued() ? [newResponse()] : []), ...s.rows.map(r => ({ ...r }))]; target = '[data-choice="target"]'; break;
      case "refresh": s.chart = snapshot(); target = control("final"); break;
      case "moreSignups":
        s.rows.push({ id: ++s.nextId, name: "李明", qty: "1", date: "2026-12-18", group: 1 });
        toast(L(`报名表已增至 ${sum(s.rows, r => r.qty)} 人。`, `Signups now total ${sum(s.rows, r => r.qty)}.`, `申込みは合計${sum(s.rows, r => r.qty)}人です。`));
        break;
      case "image": if (s.image) { s.image = false; break; } return dialog(v, v);
      case "finalCopy": case "final": case "chart": case "ppt": case "preview": case "compare": return dialog(v, v);
      case "insert": s.image = true; return close();
      case "insert-chart": s.chart = snapshot(); return close();
      case "freeze": s.final = true; s.returnTo = "duplicate"; return close();
      case "duplicate": s.finalized = { chart: s.chart, image: s.image, note: s.edits.slide ?? speakerNote() }; s.final = false; target = control("final"); break;
      case "export":
        s.exported = { chart: s.chart, image: s.image, note: s.edits.slide ?? speakerNote() };
        return dialog("preview");
      case "fix": s.versions[++s.count] = current(); s.before = s.count - 1; s.after = s.count;
        s.more = false; toast(version(s.count) + " · " + saved()); target = control("compare"); break;
      case "list": s.list = true; target = control("read"); break;
      case "read": s.list = false; target = control("list"); break;
      case "star": s.star = !s.star; break;
      case "more": s.more = !s.more; if (s.more) target = ".d123menu button"; break;
      case "notes":
        s.backSide = v;
        if (isUp("d123notes")) drop("d123notes"); else { S.side = "d123notes"; target = control("comments"); }
        break;
      case "comments": case "notesTab": s.noteTab = v; break;
      case "readOnly": s.readonly = !s.readonly; break;
      case "reply":
        if (s.readonly || !s.reply.trim()) return;
        s.replies.push(s.reply); s.reply = ""; target = "[data-reply]"; break;
      case "locate":
        s.list = false;
        if (kind() === "phone") drop("d123notes");
        open(guide); focus('[data-copy="doc1"]'); return;
      case "word":
        s.done = false; s.output = s.dialog === "compare" && S.dlg ? s.after : s.count;
        return dialog("word", S.dlg ? undefined : "more");
      case "docx": s.done = true; return dialog("word");
      case "template": case "templates":
        return dialog(v, S.dlg ? undefined : s.list ? "templates" : "more");
      case "store":
        s.template = current(); s.templateRev++; s.templateTitle = s.nameDraft ?? templateTitle();
        s.nameDraft = undefined; return dialog("templates");
      case "default": s.preferred = !s.preferred; return repaint(target);
      case "publish": return dialog("publish");
      case "publishNow": s.published = { title: templateTitle(), rev: s.templateRev, text: s.template.filter(p => p !== null).join("\n\n") };
        return dialog("templates", undefined, control("copy"));
      case "copy":
        s.copies ??= [];
        if (s.copy) s.copies.push(s.copy);
        s.copy = { ...s.published };
        return dialog("copy");
      case "openCopy": return dialog("copy", S.dlg ? undefined : "openCopy");
      case "missing": s.missing = !s.missing; break;
      case "addQuery": case "reconnect":
        s.sample = "ok"; s.tested = false; s.mapping.free = true; target = '[data-choice="limit"]'; break;
      case "try": s.tested = true; break;
      case "close": return close();
    }
    repaint(target);
  };

  // Keep the other batches' guide, decisions, charts and workflow independent of this specimen.
  const register = (id, iconName, name, render) => {
    const other = REG[id];
    REG[id] = {
      meta: v => {
        if (!other || active()) return { t: name(), i: iconName, list: other?.meta(v).list || "dir", wide: id === table ? 820 : 680 };
        return other.meta(v);
      },
      render: v => !other || active() ? render(v) : other.render(v)
    };
  };
  register(table, "table", signup, dataView);
  register(slides, "slides", () => L("放映介绍", "Screening intro", "上映案内"), slideView);
  register(guide, "doc", title, pageView);
  register(forms, "rows", () => L("报名问卷", "Signup form", "申込フォーム"), formView);
  register(todo, "todo", () => L("待办", "To-do", "タスク"), taskView);
  register("flow", "branch", flowTitle, flowView);
  REG.d123refs = { meta: () => ({ t: sources(), place: "side" }), render: sourcesPanel };
  REG.d123notes = { meta: () => ({ t: comments(), place: "side" }), render: notesPanel };
  const startAt = (id, patch = {}, opts = {}) => () => {
    const s = F().d123 = {
      batch: S.bat, sample: "ok", rows: records(), capacity: [60, 80, 120], page: 0, nextId: 20,
      target: "existing", enabled: true, auto: false, edits: {}, versions: {}, count: 3, before: 2, after: 3,
      ref: "doc0", noteTab: "comments", replies: [], reply: "", templateRev: 0,
      limit: 15, tested: true, mapping: { name: true, free: true, time: false }, station: "append", ...patch
    };
    s.chart = snapshot();
    if (opts.late) {
      s.capacity.push(60);
      s.rows.unshift({ id: ++s.nextId, name: L("官网加映", "Late show", "追加上映"), qty: "35", date: "2026-12-18", group: 3 });
    }
    if (opts.dialog) {
      s.dialog = opts.dialog; s.output = 3; s.returnTo = opts.dialog === "compare" ? "compare" : "more";
    }
    const layout = opts.split ? [[["home", id], id], [[opts.split], opts.split]] : [[["home", id], id]];
    at(layout, { side: opts.side, dlg: opts.dialog ? "d123" : null });
    if (opts.dialog) queueMicrotask(() => focus(".dlg .d123 :is(select,input,button:not([data-v=close]))"));
  };
  batch("123-1", () => ({ n: L("文稿与数据", "Documents and data", "文書とデータ"), s: [
    ["data", L("表格和演示", "Table and slides", "表とスライド"), L("并入加映，再刷新右侧图表", "Add a show, then refresh the chart", "追加上映を反映してからグラフを更新"), startAt(table, {}, { split: slides })],
    ["data-rows", L("逐条编辑", "Edit rows", "行を編集"), L("人数可留空，分页后再回来", "Edit counts and revisit the page", "人数を編集してページを切り替える"), startAt(table, { details: true })],
    ["data-save", L("核对保存", "Lost reply", "保存を確認"), L("先核对，避免再交一次", "Check before retrying", "再送前に保存を確認"), startAt(table, { details: true, write: "lost" })],
    ["data-retry", L("保存失败", "Retry save", "再保存"), L("修改没丢，只重试保存", "Retry with the edit intact", "変更を残して再保存"), startAt(table, { details: true, write: "error" })],
    ["data-form", L("问卷自动追加", "Append replies", "回答の自動追加"), L("目标停用也能收，重开只补缺少的", "Re-enable and add missing replies", "再開後に未反映分だけ追加"), startAt(forms, { enabled: false, incoming: true, auto: true })],
    ["chart-old", L("图表旧了", "Stale chart", "更新前の図"), L("刷新前保留原数据", "Keep the layout until refresh", "更新前の表示を維持"), startAt(slides, {}, { late: true })],
    ["chart-frozen", L("定稿冻结", "Frozen", "確定済み"), L("再增加报名，定稿不动", "Add signups after finalizing", "申込みを増やしても図は固定"), startAt(slides, { final: true })],
    ["template", L("个人模板", "Templates", "テンプレート"), L("个人保存，发布后引用，修改另存", "Save, publish and make a project copy", "公開版を参照し、別名で保存"), startAt(guide, {}, { dialog: "templates" })],
    ["versions", compare(), L("任选两个固定版本", "Choose two fixed versions", "固定版を2つ選ぶ"), startAt(guide, {}, { dialog: "compare" })],
    ["word", word(), L("按所选版预览，不读取当前稿", "Preview a fixed version", "固定版をプレビュー"), startAt(guide, {}, { dialog: "word" })],
    ["origin", L("出处", "Sources", "出典"), L("改写后标记退场，仍能查看出处", "Edit and revisit the source", "編集しても出典は残る"), startAt(guide, { backSide: "source-doc0" }, { side: "d123refs" })],
    ["doc-split", L("分屏评论", "Split comments", "分割とコメント"), L("切到表格，评论仍跟着原文", "Comments stay with the document", "表を開いてもコメントは元の文書のまま"), startAt(guide, { backSide: "notes" }, { split: table, side: "d123notes" })],
    ["flow", L("工作流查询", "Workflow query", "検索ステップ"), L("换条件，再选交给下一步的列", "Test a filter and map the result", "条件と引き渡す列を選ぶ"), startAt("flow")]
  ] }));
})();

REG.origin = { meta: () => ({ t: L("这段从哪来", "Where this came from"), place: "side" }), render: id => `${hd(id)}<div class="sc"><div class="kv"><span>${L("谁写的", "Written by")}</span><span class="fx">${who(1)}${L("编辑", "Editor")}</span></div><div class="kv"><span>${L("什么时候", "When")}</span><span>${L("12 月 11 日 14:20", "December 11, 14:20")}</span></div>${gh(L("照着写的", "Based on"))}${rw({ i: "mail", n: L("场地通知，第 2 版", "Venue notice, version 2"), v: "src:venue" })}${rw({ i: "note", n: L("记忆：用短句，不要套话", "Memory: short sentences"), a: "memo", v: "b" })}${rw({ i: "chat", n: L("你说的那句话", "What you asked"), v: "chat" })}<p class="low sm" style="margin-top:14px;line-height:1.7">${L("你改过这段，左边的细线就没了；来源在这里一直查得到。", "Once you edit the paragraph, the line beside it goes away. The source stays here.")}</p></div>` };

/* ---- 连接 ---- */
const svcs = () => [[L("云端资料", "Cloud files"), "1101", F().cloud], ["GitHub", "1111", 1], [L("邮箱", "Mail"), "1111", 1], [L("日历", "Calendar"), "1111", 1], [L("视频字幕", "Video captions"), "1001", 1], [L("网页搜索", "Web search"), "0100", 1], ...(F().mcp === "ok" ? [[L("场地系统", "Venue system"), "1100", 1]] : [])];
SET.links = () => `${F().cloud ? "" : `<div class="box fx wrap" style="margin-bottom:18px"><div style="flex:1;min-width:200px"><div class="b">${L("暂时读不到云端附件", "Cloud attachments can't be read")}</div><div class="low sm">${L("可以重新连接，或者先用昨天的本地副本。", "Reconnect, or use yesterday's local copy.")}</div></div>${bt(L("重新连接", "Reconnect"), "cloud", "", "p")}${bt(L("先用副本", "Use the copy"), "toast", L("在用昨天 17:42 的副本", "Using the copy from 17:42 yesterday"), "q")}</div>`}<div class="tw"><table class="tb"><thead><tr><th></th>${[L("看", "Read"), L("找", "Search"), L("写", "Write"), L("盯着", "Watch")].map(x => `<th class="ce">${x}</th>`).join("")}</tr></thead><tbody>${svcs().map(([n, c, ok]) => `<tr><td><button class="b" data-a="svc" data-v="${n}">${n}</button></td>${[...c].map(x => `<td class="ce">${x === "1" ? st(ok ? "ok" : "") : ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div><div class="nt" style="margin-top:8px"><div style="flex:1">${L("判断服务没连", "No judgment service")}<br><span class="low sm">${F().judge ? L("连上了，分拣和推荐用它", "Connected. Sorting and suggestions use it") : L("先用你的默认模型，功能都在", "Your default model covers it. Nothing is missing")}</span></div>${F().judge ? st("ok") : bt(L("连上", "Connect"), "set", "judge=1", "s")}</div><div style="margin-top:14px">${bt(I("plus") + L("连一个新的", "Connect another"), "open", "mcp")}</div>`;
A.svc = v => { F().svn = v; open("svc"); };
REG.svc = { meta: () => ({ t: F().svn || "GitHub", place: "side" }), render: id => { const x = F().svst || ""; return `${hd(id)}<div class="sc"><div class="rw" style="min-height:42px">${st(x ? "you" : "ok")}<span class="nm b">${{ "": L("连着", "Connected"), old: L("授权过期了", "Sign-in expired"), off: L("对方收回了授权", "Access was withdrawn") }[x]}</span>${x ? `<span class="r">${bt(L("重新连接", "Reconnect"), "set", "svst=", "s p")}</span>` : ""}</div>${x ? `<p class="low sm" style="margin:2px 0 8px">${x === "old" ? L("用到它的两处停在原地，连上就接着。", "Two places are paused and resume once connected.") : L("之前读到的还在，新的读不到了。", "What was already read is kept. Nothing new arrives.")}</p>` : ""}${gh(L("能碰到", "Can reach"))}<div class="rw">${I("branch")}<span class="nm el">riverside/web</span><span class="r">${L("读写", "read, write")}</span></div><div class="rw">${I("branch")}<span class="nm el">riverside/posters</span><span class="r">${L("只读", "read-only")}</span></div>${gh(L("谁在用", "Used by"))}${rw({ i: "code", n: L("报名页场次选择", "Session picker"), v: "code:signup" })}<div class="fx wrap" style="margin-top:20px">${bt(L("改范围", "Change scope"), "toast", none(), "s")}${bt(L("断开", "Disconnect"), "set", "svst=off", "s q")}</div></div>`; } };
REG.mcp = { meta: () => ({ t: L("连一个新的", "Connect another"), i: "plug", list: "sets", sub: "" }), render: id => `${hd(id)}<div class="sc"><h1 class="pg">${L("连一个新的", "Connect another")}</h1><p class="sub">${L("常用的直接登录。没有的，填一个 MCP 地址。", "Sign in to common ones, or enter an MCP address.")}</p><div class="fx wrap" style="margin-bottom:26px">${["Google Drive", "Notion", "Slack", "Linear"].map(x => bt(x, "toast", L("会打开它的登录页", "Opens its sign-in page"))).join("")}</div><div class="h2">MCP</div><div style="display:grid;gap:10px;max-width:520px"><input class="tx" aria-label="${L("名字", "Name")}" value="${L("场地系统", "Venue system")}"><input class="tx" aria-label="${L("地址", "Address")}" value="https://mcp.riverside.example"><div class="fx"><input class="tx" style="flex:1" aria-label="${L("登录头的名字", "Header name")}" value="X-Venue-Key"><input class="tx" style="flex:1.4" type="password" aria-label="${L("登录头的值", "Header value")}" placeholder="${L("只存在这台电脑", "Kept on this computer only")}"></div><div class="fx wrap sm">${L(`${tok("mt", ["10 秒", "30 秒"])}连不上就算失败，${tok("mi", ["1 分钟", "5 分钟"])}没动静就断开`, `Give up after ${tok("mt", ["10 seconds", "30 seconds"])}, hang up after ${tok("mi", ["1 minute", "5 minutes"])} idle`)}</div></div>${F().mcp === "ok" ? `<div class="box" style="margin-top:18px;max-width:520px"><div class="fx">${st("ok")}<span class="b">${L("连上了，能做 4 件事", "Connected, 4 actions")}</span></div><p class="low" style="margin-top:2px">${L("查空档、看设备、订场地、退订。订和退每次都会先问你。", "Check dates, list equipment, book, cancel. Booking and cancelling always ask first.")}</p></div>` : `<div style="margin-top:18px">${bt(L("连上试试", "Try it"), "set", "mcp=ok", "p")}</div>`}</div>` };
/* 来信附件、视频字幕：读了什么、没读什么，直接写 */
const art0 = ART, ARTS = () => [...art0(), ["art:5", L("布景清单，请查收", "Set list attached"), L("3 个附件", "3 files"), [L("附件里是布景、价格和搭建录像，麻烦周四前确认。", "Attached are the set list, prices and a build video. Please confirm by Thursday.")]], ["art:6", L("幕布怎么搭", "Putting up the screen"), L("没字幕", "no captions"), []]];
REG.art = {
  meta: id => ({ t: ARTS().find(a => a[0] === id)[1], i: "mail", list: "feed", sub: { "art:3": L("视频，18 分钟", "Video, 18 min"), "art:5": L("陈默 · 昨天", "Chen Mo · yesterday"), "art:6": L("视频，7 分钟", "Video, 7 min") }[id] || "" }),
  render(id) {
    const l = ARTS(), i = l.findIndex(a => a[0] === id), a = l[i], vid = id === "art:3" || id === "art:6";
    const extra = id === "art:5" ? `<div class="h2" style="margin-top:6px">${L("附件", "Attachments")}</div>${[["doc", L("布景清单.pdf", "set-list.pdf"), L("读完了", "read"), "ok"], ["table", L("报价.xls", "quote.xls"), L("老格式，文字和数字读出来了", "old format, text and numbers read"), "ok"], ["play", L("搭建录像.mov", "build.mov"), L("480 MB，太大，没读", "480 MB, too large, not read"), ""]].map(([ic, n, r, s]) => `<div class="nt">${I(ic)}<span class="el">${n}</span><span class="sp"></span><span class="low sm hidn">${r}</span>${s ? st("ok") : bt(L("只转文字", "Transcribe only"), "toast", L("在转了，原录像不下载", "Transcribing without downloading"), "s")}</div>`).join("")}`
      : id === "art:1" ? `<div><div class="h2" style="margin-top:26px">${L("照旧版写的，要重看", "Written from the old version")}</div>${[[L("周六入场指引，第二段", "Saturday entry guide, paragraph 2"), L("写的还是南门、19:00", "Still says south gate, 19:00")], [L("报名页，入场说明", "Signup page, entry note"), L("入口没改", "Gate not updated")], [L("结论：露台能坐 120 人", "Claim: the terrace seats 120"), L("新版写的是 100", "The new version says 100")]].map((x, j) => `<div class="nt"><div style="flex:1;min-width:0"><div class="el">${x[0]}</div><div class="low sm">${x[1]}</div></div>${F()["re" + j] ? st("ok") : `${bt(L("让助理改", "Have it fixed"), "set", `re${j}=!`, "s")}${bt(L("不受影响", "Unaffected"), "set", `re${j}=!`, "s q hidn")}`}</div>`).join("")}</div>` : "";
    return `${hd(id)}<div class="sc"><article class="doc"><h1>${a[1]}</h1>${vid ? `<div class="fx" style="aspect-ratio:16/6;border-radius:14px;background:var(--mist);justify-content:center;margin-bottom:14px;color:var(--low)">${I("play")}</div><p class="low" style="font-size:13.5px">${id === "art:3" ? L("下面是视频自带的字幕，点时间跳过去。", "Captions from the video itself. Tap a time to jump.") : L("这个视频没有字幕，只看得到标题和简介。", "No captions here, only the title and description.")}</p>` : ""}${id === "art:3" ? [["03:20", L("风大时把音箱往前挪，比调大音量管用。", "In wind, moving the speakers forward beats turning them up.")], ["07:45", L("低音会顺着水面传得很远，朝岸里摆。", "Low notes carry over water, so face them inland.")], ["12:10", L("开场前放一段人声，走到最后一排听一遍。", "Play a voice before opening and listen from the back row.")]].map(([t, x]) => `<p><button class="tok num" style="font-size:13px;margin-right:12px" data-a="toast" data-v="${none()}">${t}</button>${x}</p>`).join("") : id === "art:6" ? `<p>${L("简介：三个人二十分钟搭好六米幕布，地面要平。", "Description: three people, twenty minutes, a six-metre screen on level ground.")}</p>${bt(L("听声音转成文字", "Transcribe the audio"), "toast", L("在转了，大约 2 分钟", "Transcribing, about 2 minutes"))}` : a[3].map((p, j) => `<p>${i || j ? p : `<mark>${p}</mark>`}</p>`).join("")}</article>${extra}</div>`;
  }
};
batch("124-1", () => ({ n: L("资料与连接", "Sources and connections"), s: [
  ["links", L("能做什么", "What each can do"), L("断了就地连；点名字看细节", "Repair in place. Tap a name for detail"), () => { F().cloud = false; F().mcp = ""; one("set:links"); }],
  ["service-on", L("一个服务", "One service"), L("碰得到什么、谁在用", "What it can reach and who uses it"), () => { F().cloud = true; F().svst = ""; F().svn = "GitHub"; one("set:links", { side: "svc" }); }],
  ["service-off", L("过期或被收回", "Expired or withdrawn"), L("说清停在哪，连上就接着", "Says what paused, and resumes after"), () => { F().cloud = true; F().svst = "old"; F().svn = "GitHub"; one("set:links", { side: "svc" }); }],
  ["mcp", L("自己接一个", "Add your own"), L("地址、登录头、等多久；连上先试", "Address, header, timeouts, then a test"), () => { F().mcp = ""; one("mcp"); }],
  ["attach", L("来信附件", "Attachments"), L("读了哪几个、哪个没读，写在旁边", "Which were read and which were not"), () => one("art:5")],
  ["captions", L("有字幕", "With captions"), L("只用视频自带的，带时间", "The video's own, with times"), () => one("art:3")],
  ["no-captions", L("没字幕", "Without"), L("直说只有简介，要不要听声音转", "Says so, and offers to transcribe"), () => one("art:6")],
  ["recheck", L("资料变了", "Source changed"), L("列出照旧版写的地方，逐条定", "Lists what used the old version"), () => { [0, 1, 2].forEach(i => { F()["re" + i] = false; }); one("art:1"); }]
] }));
