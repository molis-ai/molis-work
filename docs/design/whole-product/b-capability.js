/* 62-1A 能力与交接。沿用河岸放映会。目录、回执和授权只在当前样稿里演示。 */
(() => {
  const assistant = (t, sub) => ({ t, sub, self: 1, i: "chat" });
  const simulated = () => L("河岸放映会 · 模拟对话", "Riverside screening · Sample chat");
  const me = t => `<div class="me">${esc(t)}</div>`;
  const hint = t => `<p class="low sm" style="margin-top:6px">${t}</p>`;
  const actions = t => `<div class="fx wrap" style="margin-top:14px">${t}</div>`;
  const redraw = selector => {
    draw();
    const el = $(selector);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };
  const end = () => {
    const sc = $(".foc .ct .sc");
    sc.scrollTop = sc.scrollHeight;
  };

  // A、C 把目录带到草稿，B 在问题下直接回答。权限来自项目，不能在这里调高。
  const folder = () => F().capFolder;
  const folders = () => ({
    venue: { n: L("场地资料", "Venue"), r: L("只读", "Read only"), file: L("座位图.pdf", "seating.pdf") },
    prep: { n: L("筹备文稿", "Drafts"), r: L("可读写", "Read & write"), file: L("座位安排.md", "seats.md") },
    past: { n: L("往届归档", "Archive"), r: L("未授权", "No access") }
  });
  const label = key => {
    const f = folders()[key];
    return [f.n, f.r, L("仅本轮", "This turn only")].join(" · ");
  };
  const question = () => L("按座位图算，夜场还剩几个座位？", "How many seats are left on the evening seating plan?");
  const followUp = () => L("黄昏场报了几个人？", "How many signed up for the dusk show?");
  const blocked = () => `<p class="sm" role="alert" style="color:var(--bad);margin-top:8px">${L("「往届归档」没给这个项目授权。请换一个，或先在项目设置里添加它。", "This project has no access to Archive. Pick another folder or add it in project settings first.")}</p>`;
  const scopeNote = () => L("权限按项目设置。下轮不带，就只查业务数据。", "Project permissions apply. The next turn uses only business data unless you add a folder.");
  const folderList = () => Object.entries(folders()).map(([v, f]) => rw({
    ...f, i: "folder", a: "capChoose", v, cur: v === folder().key, x: `aria-pressed="${v === folder().key}"`
  })).join("") + (folder().denied ? blocked() : "");
  const askCard = () => {
    const key = folder().key;
    return `<div class="card">
      <div class="fx">${st("you")}<span class="b">${L("这一轮，能给我座位图所在的文件夹吗？", "Can I use the folder with the seating plan for this turn?")}</span></div>
      ${hint(scopeNote())}<div style="margin-top:10px">${folderList()}</div>
      ${actions(bt(L("先不给", "Skip"), "capSkip", "", "q")
        + bt(L("给这一轮，核对座位", "Check seats this turn"), "capAnswer", "", "p", key ? "" : "disabled"))}
    </div>`;
  };
  const things = REG.things.render;
  REG.things.render = id => {
    if (cur() !== "capFolder" || folder().option !== "c") return things(id);
    return `${hd(id)}<div class="sc">
      ${gh(L("带给助理 · 仅本轮", "For the Assistant · This turn only"))}
      ${folderList()}${hint(scopeNote())}
      ${wide() ? gh(L("这个项目的", "In this project")) + THINGS().slice(0, 3).map(rw).join("") : ""}
    </div>`;
  };

  function turnView({ text, key, next }) {
    const f = folders()[key];
    const fact = f
      ? L(`《${f.file}》标了 100 个座位。对照报名表的 96 人，夜场还剩 4 个座位。`,
          `${f.file} shows 100 seats. With 96 signups, there are 4 seats left for the evening show.`)
      : next ? L("黄昏场有 68 人报名。这一轮只查了报名表，没读本地文件。", "68 people signed up for the dusk show. I used only Signups this turn, with no local files.")
        : L("只查了报名表。夜场有 96 人报名，没有座位图，还不能确认余座。", "Signups shows 96 people for the evening show. I still need the seating plan to check availability.");
    return `${me(text ?? (next ? followUp() : question()))}<div class="rc">${f ? I("folder") + label(key) : L("仅业务数据", "Business data only")}</div>
      ${says(0, fact, f ? `<div class="bd low sm">${key === "venue"
        ? L("这个文件夹只读，不能改文件。", "This folder is read only. Files can’t be edited.")
        : L("这个文件夹可读写，这次只读了文件。", "This folder allows edits. I only read the file.")}</div>` : "")}`;
  }

  REG.capFolder = {
    meta: () => assistant(L("助理 · 夜场座位", "Assistant · Seats"), simulated()),
    render(id) {
      const { option, turns, asking, denied, skipped } = folder();
      const choose = option === "b" && !asking ? bt(I("folder") + L("给一个文件夹", "Give a folder"), "capAsk", "", "s") : "";
      return `${hd(id, choose)}<div class="sc"><div class="th" style="gap:${wide() ? 16 : 12}px">
        ${wide() ? `<h1 class="pg">${L("周六夜场的座位", "Saturday evening seats")}</h1>` : ""}
        ${me(L("夜场有多少人报名？够坐吗？", "How many signed up for the evening show? Will everyone fit?"))}
        <div class="rc">${L("仅业务数据", "Business data only")}</div>
        ${says(0, L("报名表里有 96 人。实际能坐多少，还得看场地的座位图。", "There are 96 signups. I need the seating plan to check how many people will fit."))}
        ${skipped ? `<div class="low sm">${L("没给文件夹，先按报名表看。", "No folder shared. Using Signups for now.")}</div>` : ""}
        ${turns.map(turnView).join("")}${msgs(id)}
        ${asking ? askCard() : ""}
        ${option === "a" && denied ? blocked() : ""}
        ${turns.at(-1)?.key && !asking && !folder().key ? `<div class="low sm" role="status">${L("本轮已结束。下一轮只用业务数据，要再读文件请重新选。", "This turn has ended. The next uses only business data unless you add a folder again.")}</div>` : ""}
      </div></div>`;
    }
  };

  function startFolder(option) {
    F().capFolder = { option, turns: [], asking: option === "b" };
    S.msgs.capFolder = [];
    at([[["home", "data:signup", "capFolder"], "capFolder"]], { side: option === "c" ? "things" : null });
    if (option === "a") A.capMention();
    if (option === "c" && !wide()) end();
  }
  const closeMention = () => {
    $("#mn")?.remove();
    S.mn = null;
    $("#say").removeAttribute("aria-activedescendant");
  };
  A.capMention = () => {
    const ta = $("#say");
    ta.focus();
    if (S.mn) return closeMention();
    const at = ta.selectionStart, active = token();
    mention({ k: "@", q: "", s: active?.k === "@" ? active.s : at, e: at, foldersOnly: true });
    hl(S.mn.o.findIndex(x => x.folder));
    // 空间不够时先露出「带上」组，角色仍在上面，键盘也能选。
    const menu = $("#mn"), answer = $(".foc .ct .ans");
    if (menu.getBoundingClientRect().top < answer.getBoundingClientRect().bottom + 12) {
      menu.style.maxHeight = (menu.scrollHeight - $$(".gh", menu).at(-1).offsetTop + 10) + "px";
      menu.scrollTop = menu.scrollHeight;
    }
  };
  // 用原来的 @ 表、筛选和上下键。只在 A 屏展示这组项目文件夹。
  const otherOptions = options, otherPick = pick;
  options = t => {
    const list = otherOptions(t);
    if (cur() !== "capFolder" || folder().option !== "a" || t.k !== "@" || t.all || S.tag !== null || S.att.length) return list;
    const rows = Object.entries(folders()).filter(([, f]) => f.n.toLowerCase().includes(t.q))
      .map(([folder, f]) => ({ ...f, folder, i: "folder", g: 2 }));
    return [...list.filter(x => x.g === 1), ...rows, ...(t.foldersOnly ? [] : list.filter(x => x.g !== 1))];
  };
  pick = i => {
    const x = S.mn.o[i];
    if (!x.folder) return otherPick(i);
    const { s, e } = S.mn.t, ta = $("#say"), from = $("#mn" + i).getBoundingClientRect();
    closeMention();
    if (folders()[x.folder].file) ta.setRangeText("", s, e, "end");
    A.capChoose(x.folder, from);
  };
  A.capChoose = (key, origin) => {
    const f = folder(), choice = folders()[key];
    f.denied = !choice.file;
    f.key = f.denied ? null : key;
    if (f.option === "b" || (f.option === "c" && f.denied)) {
      redraw(`[data-a=capChoose][data-v="${key}"]`);
      $(f.denied ? "[role=alert]" : "[data-a=capAnswer]")?.scrollIntoView({ block: "nearest" });
      return;
    }
    const from = f.option === "c" ? origin.getBoundingClientRect() : origin;
    if (f.option === "c") drop("things");
    redraw("#say");
    if (f.denied) end();
    else transfer(from, "cap", { i: "folder", n: choice.n });
  };
  A.capClear = () => { folder().key = null; redraw("#say"); };
  A.capSkip = () => {
    Object.assign(folder(), { key: null, denied: false, asking: false, skipped: true });
    redraw("[data-a=capAsk]");
  };
  A.capAsk = () => {
    Object.assign(folder(), { asking: true, skipped: false });
    redraw("[data-a=capChoose]");
    end();
  };
  function finishTurn(turn) {
    const f = folder();
    f.turns.push(turn);
    Object.assign(f, { key: null, denied: false, asking: false, skipped: false });
    if (turn.text) $("#say").value = "";
    closeMention();
    if (isUp("things")) drop("things");
    redraw("#say");
    end();
  }
  A.capAnswer = () => finishTurn({ key: folder().key });
  A.capNext = () => finishTurn({ next: true });

  // 复用底栏发送、退格和推荐句。目录只属于这段助理对话，不混进跨页的普通附件。
  const originalFoot = foot, originalSend = send;
  const suggestion = (a, t) => `<button class="pl" data-a="${a}">${t}</button>`;
  function folderHeader() {
    const f = folder(), ta = $("#say");
    const bring = f.option === "a" ? suggestion("capMention", L("@ 文件夹", "@ Folder"))
      : f.option === "c" && !isUp("things") ? suggestion("capMaterials", I("folder") + L("资料", "Materials")) : "";
    if (f.asking) return "";
    if (f.key) return `<div style="min-width:0">
      <div class="fx wrap">
        <span class="chip" style="max-width:100%">${I("folder")}${label(f.key)}
          <button data-a="capClear" aria-label="${L("拿掉文件夹", "Remove folder")}">${I("x")}</button>
        </span>
        ${ta.value ? "" : suggestion("capAnswer", L("核对座位图", "Check the plan"))}
      </div>
      <div class="low xs" style="margin:4px 1px 0">${L("组件板新增 · 普通附件没写项目权限和使用期限。", "New in catalog · File chips lack project permissions and duration.")}</div>
    </div>`;
    const next = f.turns.at(-1)?.key && !ta.value ? suggestion("capNext", followUp()) : "";
    const scope = f.option === "a" && !next && !ta.value
      ? `<span class="low xs">${L("仅本轮，权限按项目设置", "This turn only, with project permissions")}</span>` : "";
    return (bring || next) ? `<div class="fx wrap">${bring}${scope}${next}</div>` : "";
  }
  A.capMaterials = () => A.rail("things");
  // 原型的通用状态圆会列出其他场景的审批。本组助理只定位到眼前对话的待办。
  A.capStatus = () => {
    const waiting = cur() === "capFolder" ? $(".ct [data-a=capChoose]") : $("[data-pending-approval]");
    if (waiting) {
      waiting.focus({ preventScroll: true });
      waiting.scrollIntoView({ block: "center" });
    } else toast($("#stt").dataset.cap);
  };
  foot = function () {
    originalFoot();
    const status = $("#stt");
    if (status.dataset.a === "capStatus") status.dataset.a = "card";
    if (["capFolder", "capHand", "capFresh"].includes(cur())) {
      const question = cur() === "capFolder" && folder().asking;
      const pending = $("[data-pending-approval]");
      const name = question ? L("等你选文件夹", "Choose a folder") : pending ? L("志愿者提醒等你批准", "Volunteer reminder pending approval") : L("没有在办的", "Nothing running");
      Object.assign(status.dataset, { a: "capStatus", cap: name, s: question || pending ? "wait" : "" });
      status.setAttribute("aria-label", name);
      status.innerHTML = I(question || pending ? "clip" : "clock");
    }
    if (cur() !== "capFolder" || voiceBusy() || S.tag !== null || S.att.length) return;
    const head = $("#ch");
    head.innerHTML = folderHeader();
    head.hidden = !head.innerHTML;
    grow();
  };
  send = function (text) {
    if (voiceBusy()) return;
    if (cur() !== "capFolder") return originalSend(text);
    const value = (text ?? $("#say").value).trim();
    if (!value) return;
    if (S.tag !== null || S.att.length) {
      folder().key = null;
      return originalSend(text);
    }
    finishTurn({ text: value, key: folder().asking ? null : folder().key, next: !!folder().turns.at(-1)?.key });
  };
  $("#say").addEventListener("keydown", e => {
    if (cur() === "capFolder" && e.key === "Backspace" && !e.isComposing && !e.target.value &&
        !S.mn && !S.att.length && folder().key && !folder().asking) {
      e.preventDefault();
      A.capClear();
    }
  });
  $("#say").addEventListener("input", e => {
    if (cur() === "capFolder" && !e.isComposing && !e.target.value) foot();
  });

  // 外部连接。每个连接的只读信任和单工具许可各记各的，不触发真实调用。
  const mcp = () => F().capMcp;
  const servers = () => [
    {
      name: L("场地系统", "Venue system"), address: "mcp.riverside.example",
      reads: [L("查空档", "Check availability"), L("看座位图", "View seating plans")],
      saved: [L("更新布场草稿", "Edit layout drafts"), L("添加筹备笔记", "Add planning notes")],
      always: [L("删除预订", "Delete bookings"), L("发送场地通知", "Send venue notices")]
    },
    {
      name: L("器材库", "Equipment"), address: "kit.riverside.example",
      reads: [L("看库存", "View stock"), L("查借用记录", "Find loan records")],
      saved: [L("更新器材清单草稿", "Edit equipment drafts")],
      always: [L("删除清单", "Delete lists"), L("外发借用单", "Send loan forms")]
    }
  ];
  const trustName = () => L("信任它标的只读工具", "Trust its read-only labels");
  const rights = () => L("Coding 的只读角色和助理的只读轮次都能直接用，不再弹审批卡。", "The Coding reader and read-only Assistant turns can use these tools without approval.");
  const identity = () => L("只有你能授权。只对这台服务器生效，重新登录仍保留。", "Only you can grant trust for this server. Signing in again keeps it.");
  const join = list => list.join(L("、", ", "));
  const external = () => L("外部连接", "External connections");
  LIST.capSettings = () => {
    const list = LIST.sets();
    for (const [, rows] of list.g) {
      const connection = rows.find(x => x.v === "set:links");
      if (connection) Object.assign(connection, { n: external(), v: "capMcp", r: "" });
    }
    return list;
  };

  function trustSwitch(i) {
    const server = servers()[i];
    return sw(mcp().on[i], "capTrust", String(i), server.name + " · " + trustName());
  }
  function confirmTrust(i) {
    const server = servers()[i];
    return `<div class="card new" role="group" aria-labelledby="trust-title" style="margin:14px 0">
      <div class="q" id="trust-title">${L(`信任「${server.name}」自己标的只读工具？`, `Trust ${server.name}’s own read-only labels?`)}</div>
      <p class="low sm" style="overflow-wrap:anywhere">${server.address}</p>
      <p style="margin-top:10px">${L("现在包括", "Currently includes ")}${join(server.reads)}${L("。", ". ")}${rights()}</p>
      ${hint(identity() + L("删除和外发仍会每次先问。", " Deletions and outbound sends still ask every time."))}
      ${actions(bt(L("取消", "Cancel"), "capTrustChoice", "cancel") + bt(L("信任并开启", "Trust and enable"), "capTrustChoice", "allow", "p"))}
    </div>`;
  }
  function coverage(i) {
    const s = servers()[i], { on, saved } = mcp();
    const state = on[i] ? rights() + L("关闭后从下次调用起生效。", " Turning it off takes effect on the next call.")
      : L("未开启，只读角色不能使用这些工具。", "Off. Read-only roles cannot use these tools.");
    return `<h2 class="h2" style="margin-top:${mcp().option === "a" ? 20 : 4}px">${L("它标为只读的工具", "Marked read only")}</h2>
      <div class="fx">${I("search")}${join(s.reads)}</div>
      ${hint(state)}
      <h2 class="h2" style="margin-top:20px">${L("以后都允许", "Always allow")}</h2>
      ${saved[i].length ? `<div class="set">${saved[i].map(k => line(s.saved[k], bt(L("撤回", "Revoke"), "capRevoke", k, "s q", `aria-label="${L("撤回", "Revoke ")}${s.saved[k]}"`))).join("")}</div>`
        : hint(L("没有记住的工具。下次使用会再问。", "No remembered tools. You’ll be asked next time."))}
      ${hint(L("单独允许的工具不受开关影响。换参数值仍有效。换连接、地址、来源或必填参数结构，会再问你。", "Independent of trust. Different input values are covered. A new connection, address, source or required input structure prompts again."))}
      <div class="fx wrap" style="margin-top:20px"><h2 class="h2" style="margin:0">${L("每次都问", "Always ask")}</h2>
        <span>${join(s.always)}</span></div>`;
  }
  const serverHeading = i => `<div class="fx" style="margin:14px 0">${I("plug")}<span class="low sm" style="overflow-wrap:anywhere">MCP · ${servers()[i].address}</span></div>`;
  function details(i) {
    const { pending, changed, on } = mcp();
    return `${serverHeading(i)}
      <div class="set">${line(`<span class="b">${trustName()}</span>`, trustSwitch(i))}</div>
      ${pending === i ? confirmTrust(i) : changed === i && !on[i] ? notice(i) : hint(identity())}
      ${coverage(i)}`;
  }
  const notice = i => `<p class="sm" role="status" style="margin-top:10px">${servers()[i].name} · ${L("已关闭，从下次调用起生效。单个工具的许可没变。", "Off from the next call. Individual permissions are unchanged.")}</p>`;
  function connections() {
    const { index, pending, changed, on } = mcp();
    const rows = servers().map((s, i) => `<div>
      <button data-a="capTools" data-v="${i}" aria-expanded="${index === i && isUp("capTools")}" style="flex:1;min-width:0">
        <span class="fx b">${s.name}${I("chev")}</span>
        <span class="low sm" style="overflow-wrap:anywhere">${s.address}</span>
      </button>
      <span class="fx sm">${wide() ? trustName() : ""}${trustSwitch(i)}</span>
    </div>`).join("");
    return `<h2 class="h2" style="margin-top:16px">${wide() ? "MCP" : "MCP · " + trustName()}</h2><div class="set">${rows}</div>
      ${pending != null ? confirmTrust(pending) : hint(L("点服务器看工具和单独记住的许可。重新登录保留信任。", "Select a server to inspect tools and permissions. Signing in again keeps trust."))}
      ${changed != null && !on[changed] ? notice(changed) : ""}`;
  }
  REG.capMcp = {
    meta: () => ({ t: external(), i: "gear", list: "capSettings", sub: L("设置 · 模拟连接", "Settings · Sample connections") }),
    render(id) {
      const { index, option } = mcp();
      return `${hd(id)}<div class="sc"><h1 class="pg" style="margin-bottom:20px">${external()}</h1>
        ${option === "a" ? seg(String(index), servers().map((s, i) => [String(i), s.name]), "capServer") + details(index) : connections()}
      </div>`;
    }
  };
  REG.capTools = {
    meta: () => ({ t: servers()[mcp().index].name, place: "side" }),
    render: id => `${hd(id)}<div class="sc">${coverage(mcp().index)}</div>`
  };
  function startMcp(option) {
    F().capMcp = { index: 0, option, on: [false, false], saved: servers().map(s => s.saved.map((_, k) => k)) };
    at([[["home", "capMcp"], "capMcp"]], { side: option === "b" && wide() ? "capTools" : null });
  }
  const atSwitch = i => `[data-a=capTrust][data-v="${i}"]`;
  A.capServer = v => {
    Object.assign(mcp(), { index: +v, pending: null, changed: null });
    redraw(`[data-a=capServer][data-v="${v}"]`);
  };
  A.capTools = v => {
    Object.assign(mcp(), { index: +v, pending: null, changed: null });
    lift("capTools");
    redraw(`[data-a=capTools][data-v="${v}"]`);
    $(".fc[data-id=capTools] .sc").scrollTop = 0;
  };
  A.capTrust = v => {
    const state = mcp(), i = +v;
    if (state.option === "b") {
      if (state.index !== i || !wide()) drop("capTools");
      if (wide()) lift("capTools");
    }
    state.index = i;
    if (state.on[i]) {
      state.on[i] = false;
      state.changed = i;
      state.pending = null;
      redraw(atSwitch(i));
    } else {
      state.changed = null;
      state.pending = state.pending === i ? null : i;
      redraw(state.pending === i ? "[data-a=capTrustChoice]" : atSwitch(i));
      $("#trust-title")?.parentElement.scrollIntoView({ block: "nearest" });
    }
  };
  A.capTrustChoice = v => {
    const state = mcp(), i = state.pending;
    state.pending = null;
    if (v === "allow") state.on[i] = true;
    redraw(atSwitch(i));
  };
  A.capRevoke = v => {
    const { saved, index } = mcp(), list = saved[index];
    list.splice(list.indexOf(+v), 1);
    redraw(list.length ? "[data-a=capRevoke]" : atSwitch(index));
    toast(L(`已撤回「${servers()[index].saved[v]}」，下次会再问`, `${servers()[index].saved[v]} revoked. You’ll be asked next time.`));
  };

  // 沿用 115-1「带过去」。只在点下交接时确定新对话的内容，旧对话留在原处。
  const hand = () => F().capHand;
  const original = () => L("核对周六的入场指引和志愿者提醒。", "Cross-check Saturday’s entry guide and volunteer reminder.");
  const correction = () => L("先只查，别改", "Just check for now, don’t edit");
  const openLabel = () => L("在新对话继续", "Continue in a new chat");
  const facts = () => [
    ["request", L("你的原话", "Your words"), original()],
    ["goal", L("目标与限制", "Goal and limits"), L("核对入口和开门时间，放映时间不变。", "Verify the gate and door time. Keep the show time.")],
    ["decision", L("已定", "Decided"), L("18:30 开东门", "East gate opens at 18:30")],
    ["file", L("已改文件", "Changed file"), L("入场指引.md（纠正前）", "entry.md (before correction)")],
    ["todo", L("还没做", "Unfinished"), L("核对英文版的入场时间", "Check the English entry time")]
  ];
  const factLine = (name, text, attrs = "") => `<div ${attrs} style="padding:4px 0;overflow-wrap:anywhere">
    <span class="low sm" style="margin-right:10px">${name}</span>${text}
  </div>`;
  const fixed = () => [
    factLine(L("你最后说", "Last correction"), `<span class="b">${correction()}</span>`),
    factLine(L("等你批准", "Approval pending"), L("给志愿者发提醒，尚未发送", "Volunteer reminder not sent"), 'tabindex="-1" data-pending-approval'),
    factLine(L("结果不明", "Unknown outcome"), L("场地邮件没回执，先查发件箱，别重发", "No receipt for the venue email. Check Sent before any retry."))
  ].join("");
  const handActions = () => bt(L("留在这里", "Stay here"), "capStay", "", "q") + bt(L("开始新对话", "Start new chat"), "capGo", "", "p");
  function handover() {
    const { omitted, option } = hand();
    const items = facts().map(([key, name, text]) => {
      const off = omitted.includes(key);
      return `<button class="rw" data-a="capInclude" data-v="${key}" role="checkbox" aria-checked="${!off}" style="min-height:${wide() ? 36 : 44}px">
        <span class="ck ${off ? "" : "on"}" style="display:grid;flex:none">${I("check")}</span>
        <span class="nm ${off ? "low" : ""}"><span class="sm low" style="margin-right:10px">${name}</span>${text}</span>
      </button>`;
    }).join("");
    return `${option === "b" ? `<div class="q">${L("带哪些内容去新对话？", "What should carry over?")}</div>` : ""}
      <div class="gh" style="margin-top:${option === "a" ? 0 : 10}px">${L("始终保留 · 不会批准或重试", "Always kept · No approvals or retries")}</div>
      ${fixed()}
      ${gh(L("带过去 · 点一条拿掉，再点恢复", "Carry over · Tap to remove or restore"))}
      ${items}
      ${option === "b" ? actions(handActions()) : ""}`;
  }
  REG.capBrief = {
    meta: () => ({ t: L("交接给新对话", "Hand over to a new chat"), place: "side" }),
    render: id => `${hd(id)}<div class="sc">${handover()}</div>
      <div class="fx wrap" style="padding:4px 18px 16px;justify-content:flex-end">${handActions()}</div>`
  };
  function oldConversation() {
    return `${me(original())}
      ${says(0, L("已把入场指引改为 18:30 开东门。下一步准备改志愿者提醒。", "I updated the entry guide to show the east gate opening at 18:30. I planned to edit the volunteer reminder next."))}
      ${me(correction())}
      ${says(0, L("好，改提醒的计划已取消。接下来只核对，不改文件，也不发消息。", "I’ve dropped the plan to edit the reminder. I’ll only check, without editing files or sending messages."))}`;
  }
  function offer() {
    const side = hand().option === "a";
    const preview = side ? isUp("capBrief") && !S.fo.capBrief : hand().preview;
    const reason = side ? L("这段对话快满了，进度已自动保存。", "This chat is nearly full. Progress was saved automatically.")
      : L("进度已自动保存。", "Progress was saved automatically.");
    const button = preview ? "" : bt(I("send") + openLabel(), "capReview", "", "s");
    return `<div class="fx wrap" style="margin-top:4px"><span class="low sm">${reason}</span>${button}</div>`;
  }
  REG.capHand = {
    meta: () => assistant(L("助理 · 周六入场", "Assistant · Entry"), simulated()),
    render(id) {
      const h = hand();
      const title = `<h1 class="pg">${L("周六入场安排", "Saturday entry")}</h1>`;
      const request = `<div class="me" data-handoff-request style="margin-top:14px">${L("换个新对话继续，把进度带过去。", "Let’s take our progress into a fresh chat.")}</div>`;
      const resume = bt(L("回到新对话", "Back to new chat"), "open", "capFresh", "s");
      const inline = h.option === "b" && h.preview && !h.sent;
      const status = h.sent ? hint(L("已交接，原对话留在这里。", "Handed over. This conversation stays here.")) : offer();
      const above = !wide() && h.option === "a";
      return `${hd(id, h.sent ? resume : "")}<div class="sc"><div class="th" style="gap:${inline ? 10 : 16}px">
        ${above ? status : title}${oldConversation()}${h.option === "b" ? request : ""}
        ${above ? "" : status}
        ${inline ? `<div class="card">${handover()}</div>` : ""}
        ${msgs(id)}
      </div></div>`;
    }
  };
  REG.capFresh = {
    meta: () => assistant(L("助理 · 新对话", "Assistant · New chat"), simulated()),
    render(id) {
      const kept = facts().filter(([key]) => hand().sent.includes(key));
      return `${hd(id, bt(L("看原对话", "Original chat"), "open", "capHand", "s q"))}
        <div class="sc"><div class="th">
          <h1 class="pg">${L("新对话", "New chat")}</h1>
          ${says(0, L("从「周六入场安排」接过来了。我会按你最后说的，只查不改。", "I picked up Saturday entry. As you last asked, I’ll check without editing."))}
          <div>${fixed()}</div>
          ${kept.length ? `<section><h2 class="h2" style="margin-top:6px">${L("从原对话带来的", "Carried over")}</h2>
            ${kept.map(([, name, text]) => factLine(name, text)).join("")}</section>` : ""}
          ${msgs(id)}
        </div></div>`;
    }
  };
  function startHandoff(option) {
    F().capHand = { option, omitted: [], preview: option === "b" };
    S.msgs.capHand = [];
    S.msgs.capFresh = [];
    at([[["home", "capHand"], "capHand"]], { side: option === "a" ? "capBrief" : null });
    if (option === "b") showRequest();
  }
  function showRequest() {
    const sc = $(".foc .ct .sc");
    const request = $("[data-handoff-request]", sc);
    sc.scrollTop += request.getBoundingClientRect().top - sc.getBoundingClientRect().top - 18;
  }
  A.capReview = () => {
    if (hand().option === "a") lift("capBrief");
    else hand().preview = true;
    redraw("[data-a=capInclude]");
    if (hand().option === "b") showRequest();
    else $(".fc[data-id=capBrief] .sc").scrollTop = 0;
  };
  A.capInclude = key => {
    const { omitted } = hand();
    hand().omitted = omitted.includes(key) ? omitted.filter(x => x !== key) : [...omitted, key];
    redraw(`[data-a=capInclude][data-v="${key}"]`);
  };
  A.capStay = () => {
    hand().preview = false;
    drop("capBrief");
    redraw("[data-a=capReview]");
  };
  A.capGo = () => {
    const h = hand();
    h.sent = facts().map(([key]) => key).filter(key => !h.omitted.includes(key));
    drop("capBrief");
    open("capFresh");
    $("#say").focus({ preventScroll: true });
  };
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || e.isComposing || S.pop || S.mn || S.dlg || S.topics) return;
    if (cur() === "capMcp" && mcp().pending != null) A.capTrustChoice("cancel");
    else if (cur() === "capHand" && !hand().sent && (hand().preview || isUp("capBrief"))) A.capStay();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  batch("62-1A", () => ({ n: L("能力与交接", "Capabilities and handoff"), s: [
    ["cap-folder-a", L("文件夹 A · @", "Folder A · @"), L("在「带上」里选，发送前能拿掉", "Choose under Bring along. Remove before sending."), () => startFolder("a")],
    ["cap-folder-b", L("B · 助理问", "B · Request"), L("就在问题下给一轮，或跳过", "Share for one turn or skip the request."), () => startFolder("b")],
    ["cap-folder-c", L("C · 资料", "C · Materials"), L("从资料里把文件夹带回输入框", "Bring a folder from Materials to the composer."), () => startFolder("c")],
    ["cap-mcp-a", L("MCP A · 详情", "MCP A · Detail"), L("一台一台看，信任和单个许可分开", "Review trust and individual grants for one server."), () => startMcp("a")],
    ["cap-mcp-b", L("B · 连接", "B · Servers"), L("并排核对服务器和工具", "Compare connections with the selected server’s tools."), () => startMcp("b")],
    ["cap-handoff-a", L("交接 A · 侧栏", "Handoff A · Side"), L("对话快满了，边看原话边挑", "Compare with the nearly full chat."), () => startHandoff("a")],
    ["cap-handoff-b", L("B · 原处", "B · Inline"), L("你提出换对话，在原处挑", "Ask to switch, then choose in place."), () => startHandoff("b")]
  ] }));
})();
