import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { INPUT_RECEIPTS_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODING_PLAN_PROGRESS_CLIENT_FACTORY_SCRIPT, CODING_STYLES, CODING_TASKBOARD_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-coding";
import { openStudioChrome } from "./fixtures/plugin-builder-browser.js";
import { pageTextScript } from "./fixtures/page-text.js";

// specs/ai-input-receipts §4.5, D2, stage 3d-3: the step added for a supplement, on the plan card and on the TaskBoard, links
// back to its receipt.
test("RCPT-353 the step added for a supplement links back to it on both boards", { timeout: 30000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "coding-board-origins-"));
  const browser = await openStudioChrome(directory);
  if (!browser) { rmSync(directory, { recursive: true, force: true }); t.skip("没有可用的 Chrome"); return; }
  try {
    const page = await browser.page();
    await page.evaluate(`(()=>{${pageTextScript("zh", "coding")}})()`); // the scripts read the page's SDK text context
    const result = await page.evaluate<{ steps: string[][]; badges: string[][]; opened: string[] }>(`(async()=>{
      document.body.innerHTML='<section data-coding-board><h2 data-coding-board-title></h2><p data-coding-board-meta></p><div data-coding-board-list></div><p data-coding-board-status></p></section>';
      ${STATE_RING_CLIENT_SCRIPT}
      const sheet=document.createElement('style');sheet.textContent=${JSON.stringify(CODING_STYLES)};document.head.append(sheet);document.documentElement.style.setProperty('--line','#ccc');
      const board=document.querySelector('[data-coding-board]'),lifetime=(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})()(document.body),opened=[];
      // The shared receipt's link as Coding hands it on: a button only for a step pointing at a supplement.
      const from=(node,first)=>{const one=node?.origins?.[0];if(!one)return null;const button=document.createElement('button');button.className='mw-btn--link';button.textContent='来自补充「'+one.input_id+'」';button.onclick=()=>{first?.();opened.push(one.input_id);};return button;};
      const taskboard=(${CODING_TASKBOARD_CLIENT_FACTORY_SCRIPT})({lifetime,translate:t.text,board,current:()=>'s',status:()=>{},ownTask:text=>text,roleName:id=>id,navigate:async()=>{},amend:async()=>{},
        from:node=>from(node,()=>opened.push('board closed'))});
      const card=(${CODING_PLAN_PROGRESS_CLIENT_FACTORY_SCRIPT})({lifetime,translate:t.text,roleLabel:()=>undefined,api:async()=>({board:{terminal:false},steered:true}),current:()=>'s',status:()=>{},refresh:async()=>{},openStep:()=>{},
        from:node=>from(node),stepOf:taskboard.stepOf,skipped:taskboard.skipped,settled:taskboard.settled,word:(${INPUT_RECEIPTS_CLIENT_SCRIPT})(t.text).step});
      const read=(id,text)=>({turn_id:id,kind:'user',text,steer:{id,state:'read'}});
      const turns=[read('in-1','顺便把注册接口也覆盖一下'),read('in-3','再加一个导出')];
      const plan={revision:2,content:{title:'改登录',steps:[{title:'改登录接口',acceptance:'测试通过'}]}};
      const nodes=[{id:'step-1',state:'running',reports:[{note:'开始',at_ms:1}]},{id:'user-1',state:'not-started',inserted:true,title:'导出',depends_on:['step-1'],origins:[{session_id:'s',input_id:'in-3'}],reports:[{note:'用户插入：导出；完成条件：能导出',at_ms:2}]}];
      const run={ref:{run_id:'r1'},phase:'running',started_at:new Date(0).toISOString(),frozen:{role_id:'builder'},turns};
      const entry={run_id:'r1',revision:2,plan,board:{taskboard_id:'b',plan:1,version:3,terminal:false,nodes},verdicts:{}};
      const shown=card.render(run,entry,true,true);document.body.append(shown);
      const steps=[...shown.querySelectorAll('.coding-plan-step')].map(row=>[row.dataset.step,row.querySelector('.mw-btn--link')?.textContent||'']);
      taskboard.update('s',{session:{title:'会话'},plan:{...plan,confirmed:{artifact_id:'x',version:1}},runs:[run],taskboard_plans:[entry]});board.hidden=false;taskboard.show();await Promise.resolve();
      const badges=[...board.querySelectorAll('.coding-board-entry')].flatMap(row=>{const link=row.querySelector('.mw-btn--link');return link?[[row.querySelector('.coding-board-node strong').textContent,link.textContent]]:[];});
      board.querySelector('.coding-board-entry .mw-btn--link').click();
      return {steps,badges,opened};
    })()`);
    assert.deepEqual(result.steps, [["step-1", ""], ["user-1", "来自补充「in-3」"]], "RCPT-353 the step added for a supplement links back to it; a supplement no step points at adds none");
    assert.deepEqual(result.badges, [["导出", "来自补充「in-3」"]], "RCPT-353 the TaskBoard shows the same link on the same step");
    assert.deepEqual(result.opened, ["board closed", "in-3"], "RCPT-353 from the TaskBoard, the board closes before the receipt opens");
  } finally { await browser.close(); rmSync(directory, { recursive: true, force: true }); }
});

// VUX-40: through the English translator the plan card and the TaskBoard draw no Chinese of their own: states, holders,
// prerequisites, controls, and the "added by you" badge that the stylesheet draws.
test("VUX-40: the plan card and the TaskBoard speak English in English", { timeout: 30000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "coding-board-english-"));
  const browser = await openStudioChrome(directory);
  if (!browser) { rmSync(directory, { recursive: true, force: true }); t.skip("没有可用的 Chrome"); return; }
  try {
    const page = await browser.page();
    await page.evaluate(`(()=>{${pageTextScript("en", "coding")}})()`);
    const result = await page.evaluate<{ han: string[]; badge: string; count: string; board: string; titles: string; outline: string }>(`(async()=>{
      document.body.innerHTML='<section data-coding-board><h2 data-coding-board-title></h2><p data-coding-board-meta></p><div data-coding-board-list></div><p data-coding-board-status></p></section><section data-coding-board-outline><p data-coding-outline-meta hidden></p><div data-coding-outline-list></div><p data-coding-outline-status></p></section>';
      ${STATE_RING_CLIENT_SCRIPT}
      const sheet=document.createElement('style');sheet.textContent=${JSON.stringify(CODING_STYLES)};document.head.append(sheet);
      const board=document.querySelector('[data-coding-board]'),outline=document.querySelector('[data-coding-board-outline]'),lifetime=(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})()(document.body);
      const taskboard=(${CODING_TASKBOARD_CLIENT_FACTORY_SCRIPT})({lifetime,translate:t.text,board,outline,onShow:()=>true,current:()=>'s',status:()=>{},ownTask:text=>text,roleName:id=>id==='coding-builder'?'Builder':id,navigate:async()=>{},amend:async()=>{},from:()=>null});
      const card=(${CODING_PLAN_PROGRESS_CLIENT_FACTORY_SCRIPT})({lifetime,translate:t.text,roleLabel:()=>undefined,api:async()=>({board:{terminal:false},steered:true}),current:()=>'s',status:()=>{},refresh:async()=>{},openStep:()=>{},
        from:()=>null,stepOf:taskboard.stepOf,skipped:taskboard.skipped,settled:taskboard.settled,word:(${INPUT_RECEIPTS_CLIENT_SCRIPT})(globalThis.t.text).step});
      const turns=[{turn_id:'u',kind:'user',text:'Fix login'},{turn_id:'in-1',kind:'user',text:'Also cover sign-up',steer:{id:'in-1',state:'read'}}];
      const plan={revision:2,confirmed:{artifact_id:'x',version:1},content:{title:'Fix login',steps:[{title:'Change the login route',acceptance:'Tests pass'},{title:'Update docs',acceptance:'Docs read well'},
        {title:'Cover sign-up',acceptance:'Sign-up works'},{title:'Triage the failures',acceptance:'Failures known'},{title:'Hand over the rollout',acceptance:'Rollout owned'},{title:'Watch the logs',acceptance:'Logs clean'}]}};
      // Every owner kind the Host draws with a word of its own, spelled the way the Host spells it (Chinese), plus both
      // words a report's author can be, and one expired claim: none of it may reach the English page.
      const now=Date.now();
      const nodes=[{id:'step-1',state:'running',owner:{kind:'session'},reports:[{note:'started',at_ms:now,by:{kind:'session',label:'本会话'}}]},
        {id:'step-2',state:'blocked',depends_on:['step-1'],owner:{kind:'none'},reports:[]},
        {id:'step-3',state:'running',owner:{kind:'subtask',label:'子任务「two」',title:'two',subagent_id:'c1'},reports:[{note:'working',at_ms:now,by:{kind:'subtask',label:'子任务「two」',title:'two'}}]},
        {id:'step-4',state:'running',owner:{kind:'person'},reports:[{note:'your call',at_ms:now,by:{kind:'person',label:'用户'}}]},
        {id:'step-5',state:'running',owner:{kind:'other',label:'会话「A」'},reports:[{note:'handed over',at_ms:now,by:{kind:'handover',label:'改派'}}]},
        {id:'step-6',state:'running',owner:{kind:'session',label:'本会话（认领已过期，3 小时没有动静）',expired:true},reports:[{note:'quiet',at_ms:now,by:{kind:'session',label:'本会话'}}]},
        {id:'user-1',state:'not-started',inserted:true,title:'Export',depends_on:['step-2'],reports:[]}];
      const run={ref:{run_id:'r1'},phase:'running',started_at:new Date().toISOString(),frozen:{role_id:'builder',model_id:'m'},turns,activity:[]};
      const entry={run_id:'r1',revision:2,plan,board:{taskboard_id:'b',plan:1,version:3,terminal:false,nodes},verdicts:{}};
      const subagents=[{run_id:'r1',children:[{subagent_id:'c1',role_id:'coding-builder',role_name:'构建者',task:'Work on two',state:'running',activity:[{at:new Date(now).toISOString()}]}]}];
      const shown=card.render(run,entry,true,true);document.body.append(shown);
      taskboard.update('s',{session:{title:'Session'},plan,runs:[run],taskboard_plans:[entry],subagents});board.hidden=false;taskboard.show();await Promise.resolve();
      board.querySelectorAll('details').forEach(node=>{node.open=true;});
      const han=[document.body,...document.body.querySelectorAll('*')].flatMap(node=>[...node.childNodes].filter(child=>child.nodeType===3).map(child=>child.textContent)
        .concat([...node.attributes].map(attr=>attr.value))).filter(value=>/[\\u3400-\\u9fff]/.test(value));
      const strong=shown.querySelector('.coding-plan-step[data-inserted=true] .coding-board-node strong');
      return {han,badge:strong?getComputedStyle(strong,'::after').content:'',count:shown.querySelector('.coding-plan-count').textContent,
        board:board.textContent.replace(/\\s+/g,' '),titles:[...document.querySelectorAll('[title]')].map(node=>node.title).join(' | '),outline:outline.textContent.replace(/\\s+/g,' ')};
    })()`);
    assert.deepEqual(result.han, [], "no Chinese in the plan card's or the TaskBoard's text and attributes");
    assert.equal(result.badge, '"Added by you"', "the stylesheet's badge reads the translated label");
    assert.equal(result.count, "0/7 steps done");
    assert.match(result.board, /Plan revision 2 · Confirmed · 0\/7 steps done · 1 with sub-tasks · 1 held by you · 1 unclaimed/);
    assert.match(result.board, /Turns: 1/);
    assert.match(result.board, /Blocked, waiting for your decision/);
    assert.match(result.titles, /Held by: this session/, "an owner of kind session reads as this session");
    assert.match(result.board, /Sub-task “two”/, "a sub-task's title — the person's own words — is kept");
    assert.match(result.titles, /Held by: Sub-task “two” · Role Builder/, "a sub-task's kind and role are page words");
    assert.match(result.titles, /Held by: Other holder/, "an owner of kind other does not show the Host's label for another session");
    assert.match(result.titles, /Held by: you \(you handle this step\)/, "an owner of kind person");
    assert.match(result.titles, /No one holds this step/, "an owner of kind none");
    assert.match(result.board, /Claim expired/, "an expired claim is a page word, not the Host's sentence about how long it has been quiet");
    assert.match(result.titles, /Reassigned/, "a report authored by 改派 is translated like the rest");
    assert.match(result.outline, /Fix login/, "the directory outline is drawn too");
  } finally { await browser.close(); rmSync(directory, { recursive: true, force: true }); }
});
