import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageText } from "./fixtures/page-text.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { openFormStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import { pluginAskedLearners } from "../apps/local-host/dist/memory/plugin-asked.js";

// One Chrome for the file; each test still gets its own Home and browser context (#2459).
const chrome = sharedGoalChrome();

function fixedVersions(home: string, project: string, id: string) {
  const db = openPartitionLibraryDatabase(home, project, FORM_PLUGIN_ID);
  try {
    return db.prepare("SELECT ordinal, version_uuid FROM molis_fixed_versions WHERE object_kind = 'form' AND object_id = ? ORDER BY ordinal")
      .all(id) as { ordinal: number; version_uuid: string }[];
  } finally { db.close(); }
}

test("FSS-35 an open Form response and a question kept from elsewhere are shown again in the chosen language with the original answer", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!browser?.projectId) return;
  const project = browser.projectId, title = "原始问卷", question = "原始问题 <raw>", answer = "原始回答 <raw>\n\n保留  原本空格";
  const store = openFormStore(browser.homeDirectory, project);
  const { form, submission, kept } = (() => {
    try {
      const form = store.receive("form-response-language", title, [{ id: "original", title: question, type: "text" }]);
      // A question both writers changed at once: the other version stays beside the person's, marked as changed elsewhere.
      const kept = store.receive("form-copy-language", "两处都改过", [{ id: "mine", title: "本人改的题", type: "text" },
        { id: "theirs", title: "远端改的题", type: "text", copy_of: "mine" }]);
      return { form, submission: store.submit(form.id, { original: answer }), kept };
    } finally { store.close(); }
  })();
  const child = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const next = `/projects/${project}/?openPlugin=${FORM_PLUGIN_ID}`;
  const seconds = new Date(submission.submitted_at).getUTCSeconds().toString().padStart(2, "0");
  // An open form is its own page and the list sits behind it, so another form is reached through back (read once the reloaded
  // client is connected); a row's form is open once the editor stands and the row is marked, and only then do its tabs belong to it.
  const bench = "document.querySelector('[data-form=workbench]')";
  const opened = (id: string) => `${bench}.dataset.expanded === 'true'
      && document.querySelector(${JSON.stringify(`[data-form-id=${JSON.stringify(id)}]`)})?.getAttribute('aria-selected') === 'true'`;
  let reopens = "";
  const open = async (id: string) => {
    await child.clientReady();
    if (await child.evaluate<boolean>(`${bench}.dataset.expanded === 'true'`)) {
      await child.click("[data-form-back]");
      await child.waitFor(`${bench}.dataset.expanded === 'false'`);
    }
    await child.click(`[data-form-id=${JSON.stringify(id)}]`);
    await child.waitFor(opened(id));
    reopens = id;
  };
  // Opens the response and returns its heading and its question and answer as drawn.
  const response = async () => {
    await open(form.id);
    await child.click("[data-form-tab=results]");
    await child.click("[data-form-report=each]");
    await child.waitFor("document.querySelector('[data-form-result-list] .form-result')");
    return child.evaluate<[string, string[]]>(`(() => { const row = document.querySelector('[data-form-result-list] .form-result');
      return [document.querySelector('[data-form-position]').textContent + ' · ' + document.querySelector('[data-form-submitted]').textContent, Array.from(row.querySelectorAll('p span'), node => node.textContent)]; })()`);
  };
  // Opens the form with the kept copy and returns its mark as drawn; the mark is drawn when the question is, in the page's language.
  const copyMark = async () => {
    await open(kept.id);
    await child.click("[data-form-tab=editor]");
    await child.waitFor("document.querySelector('[data-form-question][data-copy-of=mine] [data-question-copy]')");
    return child.evaluate<string>("document.querySelector('[data-form-question][data-copy-of=mine] [data-question-copy]').textContent");
  };
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/locale?lang=en&next=" + encodeURIComponent(next) }, browser.sessionId));
  const [english, original] = await response();
  assert.match(english, new RegExp(`^Response 1 of 1 · Test response · .*:\\d\\d:${seconds}\\s(?:AM|PM)`, "u"));
  assert.deepEqual(original, [question, answer]);
  assert.equal(await child.evaluate("getComputedStyle(document.querySelector('.form-result p span:last-child')).whiteSpace"), "pre-wrap");
  // Choosing a language loads the workbench again in it; the response reads in that language and the answer stays as written.
  for (const [tag, locale] of [["zh", "zh-CN"], ["en", "en"]] as const) {
    await browser.navigate(() => browser.evaluate(`(() => { const link = document.createElement('a'); link.dataset.uiLanguage = '${tag}';
      link.href = '/locale?lang=${tag}'; document.body.append(link); link.click(); link.remove(); })()`));
    await child.waitFor(`document.documentElement.lang === '${locale}'`);
    // The reloaded workbench reopens the form that was open, quietly, by asking Form's frame for it once the page is ready (tab-workspace-plugins.ts
    // reopenRecord, `open-record`); a form chosen before that lands would be swapped for it, so the reopened form is awaited first.
    await child.waitFor(opened(reopens));
    const [heading, shown] = await response();
    if (tag === "en") assert.equal(heading, english);
    else assert.match(heading, new RegExp(`^第 1 / 1 份 · 试填 · .*:\\d\\d:${seconds}`, "u"));
    assert.deepEqual(shown, [question, answer]);
    assert.equal(await copyMark(), tag === "en" ? "Changed elsewhere" : "另一处的修改");
  }
});

// A long journey in one test: on an overloaded runner the whole file ran 40–60% slower and both widths passed 100 seconds.
for (const width of [1440,390]) test(`Form ${width}px: author, preview, historical answers, conflicts and retrying a fixed Artifact`, {timeout:200_000}, async t => {
  let modelCalls=0;
  // specs/ai-interaction-experience AC-26: 「AI 生成题目」 asks first in the shared question card, then drafts with the answer.
  const browser=await openGoalBrowser(t,true,undefined,async prompt=>{modelCalls++;assert.match(prompt,/常用工具/);return JSON.stringify(/内部同事/.test(prompt)
    ?{status:"done",questions:[{title:"你最常用的工具是什么？",type:"text"}]}
    :{status:"needs_input",why:"先确认问卷给谁填",questions:[{id:"audience",prompt:"给谁填？",options:[{label:"内部同事",recommended:true},{label:"外部客户"}]}]});}, undefined, undefined, { chrome });if(!browser)return;
  const {evaluate,waitFor,click}=await pluginFrameBrowser(t,browser,FORM_PLUGIN_ID);
  const {command,sessionId,navigate,reloadPage,origin,projectId,homeDirectory}=browser;
  const read=()=>{const store=openFormStore(homeDirectory,projectId!);try{const forms=store.list();return {forms,submissions:forms[0]?store.listSubmissions(forms[0].id):[]};}finally{store.close();}};
  const idle=()=>waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  // At rest the save line is empty; 「已保存」 stands for a moment after a save.
  const saved=()=>waitFor("['saved',undefined].includes(document.querySelector('[data-form-editor-status]').dataset.mwState)");
  const moreClick=async(selector:string)=>{
    if(!await evaluate("document.querySelector('[data-form-stage-workspace] .plugin-stage-more').open"))await click('[data-form-stage-workspace] .plugin-stage-more > summary');
    await click(selector);
  };
  const input=async(selector:string,value:string)=>evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const open=async()=>{
    await browser.waitFor(`document.querySelector('[data-work-surface-open="${FORM_PLUGIN_ID}"]')`);
    if(await browser.evaluate('document.body.dataset.desktopSurface')!==FORM_PLUGIN_ID){
      await browser.click(`[data-plugin-strip] [data-work-surface-open="${FORM_PLUGIN_ID}"]`);
    }
    await browser.waitFor(`document.body.dataset.desktopSurface === '${FORM_PLUGIN_ID}'`);
  };
  const output=reviewEvidenceUrl("action-service/");await mkdir(output,{recursive:true});
  const screenshot=async(name:string)=>{
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await writeFile(new URL(`form-${name}-${width}.png`,output),Buffer.from((await command<{data:string}>('Page.captureScreenshot',{format:'png'},sessionId)).data,'base64'));
  };
  await command('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:950,deviceScaleFactor:1,mobile:width===390},sessionId);
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]},sessionId);
  await navigate(()=>command('Page.navigate',{url:`${origin}/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}`},sessionId));await open();
  await click('[data-form-new]');await idle();const id=read().forms[0]!.id;
  assert.equal(await evaluate("document.querySelector('[data-form-publish]').checkVisibility()"),false);
  await input('[data-form-title]','实际问卷');await saved();
  await click('[data-form-add-row] summary');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-form-add-question]'), el =>
    matchMedia('(pointer: coarse)').matches ? el.clientHeight : el.offsetHeight)`), Array(6).fill(28));
  // Each question is created by the real editor, including stable option IDs.
  for(const type of ['text','singleChoice','multiChoice','dropdown','rating','date']){
    await click(`[data-form-add-question="${type}"]`);await idle();
    assert.equal(await evaluate("document.querySelector('[data-form-publish]').checkVisibility()"),true);
    await input('[data-form-question]:last-child [data-question-title]',type==='text'?'原始问题':type);
    if(type==='text')await click('[data-form-question]:last-child [data-question-required]');
    if(['singleChoice','multiChoice','dropdown'].includes(type)){
      await input('[data-form-question]:last-child [data-option-label]','是');
      await input('[data-form-question]:last-child .form-option-row:nth-child(2) [data-option-label]','否');
    }
    await saved();
  }
  assert.equal(read().forms[0]!.questions.length,6);
  await click('[data-form-question]:first-child [data-question-edit]');
  await evaluate("document.querySelector('[data-form-pane=editor]').scrollTop=0");
  assert.ok(await evaluate("document.querySelector('[data-question-title]').getBoundingClientRect().width >= 180"));
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
  await screenshot('editor');
  // P1-07 (#2830): a one-option choice draft saves as it is (only publishing asks for two), and adding an option back saves again.
  const choice='[data-form-question]:nth-child(2)';
  await click(choice+' [data-question-edit]');
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-question-title]'), field => field.checkVisibility())"), [false,true,false,false,false,false]);
  await click(choice+' [data-option-remove]');await idle();await saved();
  assert.equal(read().forms[0]!.questions[1]!.options!.length,1);
  await click(choice+' [data-option-add]');await idle();
  await input(choice+' .form-option-row:last-child [data-option-label]','是');await saved();
  assert.equal(await evaluate("document.querySelector('[data-form-note]').hidden"),true);
  const originalQuestions=read().forms[0]!.questions;
  // Real save responses are delayed; subsequent typing must survive and be committed after the first acknowledgement.
  await evaluate(`(()=>{const original=window.molisWorkRequest;window.formSaveRequests=0;window.molisWorkRequest=Object.assign(async(url,init)=>{
    const response=await original(url,init);
    if(init?.method==='POST' && new URL(url,'http://plugin.invalid').pathname==='/projects/${projectId}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms/${id}'){
      window.formSaveRequests++;if(window.formSaveRequests===1)await new Promise(resolve=>window.releaseFormSave=resolve);
    }return response;
  },original);window.restoreFormFetch=()=>window.molisWorkRequest=original;})()`);
  await input('[data-form-title]','第一笔');await waitFor("typeof window.releaseFormSave === 'function'");
  await input('[data-form-title]','第二笔');assert.equal(read().forms[0]!.title,'第一笔');
  await evaluate('window.releaseFormSave()');await saved();assert.equal(read().forms[0]!.title,'第二笔');assert.equal(await evaluate('window.formSaveRequests'),2);
  await evaluate('window.restoreFormFetch()');
  await click('[data-form-tab=preview]');await idle();
  await click('[data-form-submit]');await idle();assert.equal(read().submissions.length,0);
  const answer=(type:string)=>`[data-answer-id="${originalQuestions.find(q=>q.type===type)!.id}"]`;
  await input(answer('text'),'这份答案需要保留');
  await click(answer('singleChoice')+' input[value="是"]');
  await click(answer('multiChoice')+' input[value="是"]');await click(answer('multiChoice')+' input[value="否"]');
  await input(answer('dropdown'),'否');await click(answer('rating')+' input[value="5"]');await input(answer('date'),'2026-09-25');
  assert.equal(await evaluate("document.querySelector('[data-form-note]').hidden"),true);
  await screenshot('preview');
  // Discard the response after the server really saved it. Retrying must reuse one submission.
  await evaluate(`(()=>{const original=window.molisWorkRequest;let first=true;window.molisWorkRequest=Object.assign(async(url,init)=>{const response=await original(url,init);
    if(first && new URL(url,'http://plugin.invalid').pathname.endsWith('/submit')){first=false;throw new Error('fixture response lost');}return response;},original);window.restoreFormFetch=()=>window.molisWorkRequest=original;})()`);
  await click('[data-form-submit]');await idle();assert.equal(read().submissions.length,1);
  await click('[data-form-submit]');await idle();assert.equal(read().submissions.length,1);
  await evaluate('window.restoreFormFetch()');
  assert.equal(read().submissions[0]!.questions![0]!.title,'原始问题');
  await screenshot('results');
  // Editing or removing a question cannot relabel or hide its earlier answer.
  await click('[data-form-tab=editor]');await idle();
  await input('[data-form-question] [data-question-title]','后来改题');await saved();
  await click('[data-form-tab=results]');await idle();
  await click('[data-form-report=each]');
  const resultText=await evaluate<string>("document.querySelector('[data-form-result-list]').textContent");
  assert.match(resultText,/原始问题/);assert.doesNotMatch(resultText,/后来改题/);assert.match(resultText,/这份答案需要保留/);
  await click('[data-form-tab=editor]');await idle();
  await input('[data-form-ai-prompt]','本地问题');await click('[data-form-generate]');await idle();assert.equal(modelCalls,0);
  // What the person typed and pressed for reaches the Host as their words; picking an option says nothing in words of their own (decision 164).
  const theirs: string[][] = [];
  t.after(pluginAskedLearners.bind(homeDirectory, ({ words, origin }) => { theirs.push(words.filter(text => origin.sent_by_page?.(text))); }));
  await input('[data-form-ai-prompt]','常用工具');await click('[data-form-generate-ai]');await idle();assert.equal(modelCalls,1);
  assert.deepEqual(theirs, [['常用工具']]);
  await waitFor("document.querySelector('[data-form-draft-ask] [data-ix-question]') && !document.querySelector('[data-form-draft-ask]').hidden");
  assert.match(await evaluate<string>("document.querySelector('[data-form-draft-ask]').textContent"),/给谁填？[\s\S]*提交回答后将继续生成题目/);
  await waitFor("document.activeElement?.closest('[data-form-draft-ask]')");
  await screenshot('draft-ask');
  await click('[data-form-draft-ask] [data-ix-action=answer]');
  await waitFor("/请回答此题/.test(document.querySelector('[data-form-draft-ask]').textContent)");assert.equal(modelCalls,1,'an unanswered card does not reach the model');
  await click('[data-form-draft-ask] [data-ix-option="0"]');await click('[data-form-draft-ask] [data-ix-action=answer]');
  await waitFor("document.querySelector('[data-form-draft-ask]').hidden");await idle();assert.equal(modelCalls,2);
  assert.deepEqual(theirs.flat(), ['常用工具']);
  assert.equal(read().forms[0]!.questions.at(-1)!.title,'你最常用的工具是什么？');
  await click('[data-form-publish]');await idle();const share=read().forms[0]!.share_id;assert.ok(share);
  // A stale editor's save lands on the latest form (decision 70): another writer's title and added question stay, the
  // person's description stays, and a question both changed is kept twice, the other writer's marked as changed elsewhere.
  const before=read().forms[0]!;const [first,...rest]=before.questions;
  const editorOther=openFormStore(homeDirectory,projectId!);
  try{editorOther.update(id,{title:'编辑冲突远端版本',read_version:before.version,edited:[first!.id,'remote-added'],
    questions:[{...first!,title:'远端改的题'},...rest,{id:'remote-added',type:'text',title:'远端加的题',required:false}]});}finally{editorOther.close();}
  // Both edits before the first save goes out, so the save carries both against the version the page read.
  await evaluate(`(()=>{for(const [selector,value] of [['[data-form-description]','必须保留的本地编辑'],['[data-form-question] [data-question-title]','本人改的题']]){
    const node=document.querySelector(selector);node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
  await saved();
  const merged=read().forms[0]!;
  assert.equal(merged.title,'编辑冲突远端版本');assert.equal(merged.description,'必须保留的本地编辑');
  assert.deepEqual(merged.questions.map(q=>[q.title,q.copy_of??null]),[['本人改的题',null],['远端改的题',first!.id],...rest.map(q=>[q.title,null]),['远端加的题',null]]);
  // Already collecting: there is no second “开始收集” to press.
  assert.equal(await evaluate("document.querySelector('[data-form-publish]').hidden"),true);
  await waitFor("document.querySelector('[data-form-title]').value === '编辑冲突远端版本'");
  assert.equal(await evaluate("document.querySelector('[data-form-description]').value"),'必须保留的本地编辑');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-form-question] [data-question-title]')].map(n=>n.value)"),merged.questions.map(q=>q.title));
  assert.equal(await evaluate("document.querySelector('[data-form-question][data-copy-of] [data-question-copy]').textContent"),'另一处的修改');
  // Nothing failed: no error note (the 「已开始收集」 note from starting collection stays).
  assert.equal(await evaluate("document.querySelector('[data-form-note].is-error:not([hidden])')"),null);
  await screenshot('editor-conflict');
  // Editing the copy makes it the person's own question: the mark goes, on the page and in the store.
  await input('[data-form-question][data-copy-of] [data-question-title]','两处合在一起');await saved();
  assert.equal(await evaluate("document.querySelector('[data-question-copy]')"),null);
  assert.deepEqual(read().forms[0]!.questions.filter(q=>q.copy_of).length,0);
  assert.equal(read().forms[0]!.questions[1]!.title,'两处合在一起');
  // Only the title changed elsewhere: the answers still fit the questions, so the submission lands on the form as it is now and records
  // those questions (decision 70: no single-machine version check, specs/slimming-and-unified-permissions §5.9 item 52).
  // The merged question the person retitled above is a second required text question: it is answered too.
  const both=`[data-answer-id="${read().forms[0]!.questions[1]!.id}"]`;
  await click('[data-form-tab=preview]');await idle();await input(answer('text'),'标题改过照常提交');await input(both,'两处合在一起的回答');
  const other=openFormStore(homeDirectory,projectId!);try{other.update(id,{title:'其他客户端修改'});}finally{other.close();}
  await click('[data-form-submit]');await idle();assert.equal(read().submissions.length,2);
  const textId=originalQuestions.find(q=>q.type==='text')!.id;
  const asked=(questions:readonly {id:string;type:string;title:string;required:boolean}[])=>questions.map(q=>[q.id,q.type,q.title,q.required]);
  assert.deepEqual(asked(read().submissions.find(s=>s.answers[textId]==='标题改过照常提交')!.questions),asked(read().forms[0]!.questions));
  // An answer is never recorded under different questions: once a question it answers is gone, the answers are checked against the
  // questions as they are now (not a version), the submit is refused in plain words and what was filled in stays on the page.
  await click('[data-form-tab=preview]');await idle();await input(answer('text'),'尚未提交的答案');await input(both,'两处合在一起的回答');
  const kept=read().forms[0]!.questions.filter(q=>q.type!=='rating');
  const removing=openFormStore(homeDirectory,projectId!);try{removing.update(id,{questions:kept});}finally{removing.close();}
  await click('[data-form-submit]');await idle();assert.equal(read().submissions.length,2);
  assert.match(await evaluate<string>("document.querySelector('[data-form-note]').textContent"),/题目已在别处修改，本次答卷未提交/);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(answer('text'))}).value`),'尚未提交的答案');
  await screenshot('conflict');
  // Reloading with unsent answers asks first: cancelling keeps them, confirming shows the other client's form.
  await moreClick('[data-form-reload]');await waitFor("document.querySelector('[data-form-confirm]').open");
  await evaluate("document.querySelector('[data-form-confirm]').close('cancel')");await idle();
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(answer('text'))}).value`),'尚未提交的答案');
  await moreClick('[data-form-reload]');await waitFor("document.querySelector('[data-form-confirm]').open");await click('[data-form-confirm] [data-confirm-ok]');await idle();
  await click('[data-form-tab=editor]');await idle();
  assert.equal(await evaluate("document.querySelector('[data-form-title]').value"),'其他客户端修改');
  // Refuse the fixed-version write once, then edit and retry through the real button.
  const db=openPartitionLibraryDatabase(homeDirectory,projectId!, FORM_PLUGIN_ID);
  try{
    db.exec("CREATE TRIGGER fail_form_ui BEFORE INSERT ON molis_fixed_versions BEGIN SELECT RAISE(ABORT, 'fixture association failed'); END");
    await moreClick('[data-form-artifact-bar]');await idle();assert.deepEqual(fixedVersions(homeDirectory, projectId!, id), []);
    db.exec('DROP TRIGGER fail_form_ui');
    // An answer keeps the questions as they were: one removed from the form since still shows under its own title.
    db.prepare('INSERT INTO submissions (id,form_id,answers_json,submitted_at,form_version,questions_json,source) VALUES (?,?,?,?,?,?,?)').run('old-answer',id,
      JSON.stringify({'removed-question':'历史回答'}),'2025-01-01T00:00:00Z',1,JSON.stringify([{id:'removed-question',type:'text',title:'已删掉的题',required:false,order:0}]),'preview');
  }finally{db.close();}
  assert.equal(await evaluate("document.querySelector('[data-form-artifact-bar]').textContent"),'保存为固定版本');
  const failedPinNote = "document.querySelector('[data-form-note].is-error:not([hidden])')?.textContent";
  const error = await evaluate<string>(failedPinNote);
  assert.ok(error, 'the editor shows the fixed-version failure');
  await input('[data-form-description]','发布后继续编辑');await saved();await screenshot('recovery');
  assert.equal(await evaluate(failedPinNote),error);
  await moreClick('[data-form-artifact-bar]');await idle();
  assert.deepEqual(fixedVersions(homeDirectory, projectId!, id).map(row => row.ordinal), [1]);
  assert.equal(await evaluate("document.querySelector('[data-form-note]').hidden"),true, 'a successful fixed version clears its own failure');
  assert.equal(read().forms[0]!.description,'发布后继续编辑');assert.equal(read().forms[0]!.share_id,share);
  const denied=await evaluate<number>(`fetch('/projects/${projectId}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms?project_id=${projectId}',{method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({project_id:'wrong',title:'denied'})}).then(r=>r.status)`);
  assert.equal(denied,403);assert.equal(read().forms.length,1);
  // The form being edited comes back by itself (specs/archive/page-interaction-flow: a plugin's page reopens the record that was open in it after a reload).
  await reloadPage();await open();await waitFor("document.querySelector('[data-form-title]')?.getClientRects().length > 0");await idle();
  await click('[data-form-tab=results]');await idle();
  // Assert the restored result set before inspecting its historical answer; capture the page if it never appears.
  try { await waitFor("document.querySelector('[data-form-result-summary]').textContent === '3 份答卷'"); }
  catch(error) {
    t.diagnostic(JSON.stringify(await evaluate(`({summary:document.querySelector('[data-form-result-summary]').textContent,result:document.querySelector('[data-form-result-list]').textContent,
      tabs:[...document.querySelectorAll('[data-form-tab]')].map(n=>n.outerHTML),panes:[...document.querySelectorAll('[data-form-pane]')].map(n=>n.outerHTML.slice(0,200)),
      note:document.querySelector('[data-form-note]').outerHTML,confirm:document.querySelector('[data-form-confirm]').outerHTML,body:document.body.innerText.slice(-3500)})`)));
    throw error;
  }
  await click('[data-form-report=each]');
  await click('[data-form-next]');await idle();
  await click('[data-form-next]');await idle();
  assert.match(await evaluate<string>("document.querySelector('[data-form-result-list]').textContent"),/已删掉的题.*历史回答/);
  await click('[data-form-previous]');await idle();
  assert.doesNotMatch(await evaluate<string>("document.querySelector('[data-form-result-list]').textContent"),/历史回答/);
  assert.equal(await evaluate("document.querySelector('[data-form-stage-workspace]').scrollLeft"),0);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
  await screenshot('history');
});

test('Form unavailable model keeps local question creation usable',{timeout:45_000},async t=>{
  const browser=await openGoalBrowser(t,true,undefined,null, undefined, undefined, { chrome });if(!browser)return;
  const {evaluate,waitFor,click}=await pluginFrameBrowser(t,browser,FORM_PLUGIN_ID);
  const {command,sessionId,navigate,origin,projectId}=browser;
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:950,deviceScaleFactor:1,mobile:false},sessionId);
  await navigate(()=>command('Page.navigate',{url:`${origin}/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}`},sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${FORM_PLUGIN_ID}"]')`);
  if(await browser.evaluate('document.body.dataset.desktopSurface')!==FORM_PLUGIN_ID)await browser.click(`[data-plugin-strip] [data-work-surface-open="${FORM_PLUGIN_ID}"]`);
  await click('[data-form-new]');await waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  assert.equal(await evaluate("document.querySelector('[data-form-generate-ai]').disabled"),true);
  assert.match(await evaluate<string>("document.querySelector('[data-form-ai-reason]').textContent"),/模型/);
  await evaluate("document.querySelector('[data-form-ai-prompt]').value='手工问题'");await click('[data-form-generate]');
  await waitFor("document.querySelector('[data-question-title]')?.value === '手工问题'");
  assert.equal(await evaluate("document.querySelector('[data-stage-discard-new]').checkVisibility()"), false);
  assert.equal(await evaluate("document.querySelector('[data-form-publish]').checkVisibility()"), true);
});

test("Form keeps generated questions when a discard confirmation is still open and resets collection on switching forms", { timeout: 120_000 }, async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const browser = await openGoalBrowser(t, "user", undefined, async () => {
    await held;
    return JSON.stringify({ status: "done", questions: [{ title: "Which tools do you use?", type: "text" }] });
  }, undefined, undefined, { chrome, projectPlugins: ["form"] });
  if (!browser?.projectId) return;
  t.after(() => release());
  const { origin, projectId, sessionId, command, navigate } = browser;
  const { waitFor, click, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const discard = "[data-stage-discard-new]";
  const publish = "document.querySelector('[data-form-publish]').checkVisibility()";
  const idle = "document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'";
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}` }, sessionId));
  await click("[data-form-new]");
  await waitFor(`document.querySelector('${discard}')?.checkVisibility() && !document.querySelector('[data-form-generate-ai]').disabled`);
  await click("[data-form-ai-prompt]");
  await frameCommand("Input.insertText", { text: "A short survey about tools" });
  await click("[data-form-generate-ai]");
  await waitFor("document.querySelector('[data-form-generate-ai]').disabled");
  await click(discard);
  await waitFor("document.querySelector('[data-form-confirm]').open");
  release();
  await waitFor("document.querySelector('[data-question-title]')?.value === 'Which tools do you use?'");
  assert.equal(await evaluate(`document.querySelector('${discard}').checkVisibility()`), false);
  await click("[data-form-confirm] [data-confirm-ok]");
  await waitFor("document.querySelector('[data-form-confirm] [role=alert]')?.checkVisibility()");
  await click("[data-form-confirm] [value=cancel]");
  await waitFor(idle);
  assert.equal(await evaluate(publish), true);
  await click("[data-form-back]");
  await waitFor(`${idle} && document.querySelector('[data-form-id]')?.checkVisibility()`);
  const first = await evaluate<string>("document.querySelector('[data-form-id]').dataset.formId");
  await click("[data-form-new]");
  await waitFor(`${idle} && document.querySelector('${discard}').checkVisibility()`);
  assert.equal(await evaluate(publish), false, "a new form does not inherit the last one's collection button");
  await click(discard);
  await click("[data-form-confirm] [data-confirm-ok]");
  await waitFor(`${idle} && document.querySelectorAll('[data-form-id]').length === 1`);
  await click(`[data-form-id="${first}"]`);
  await waitFor("document.querySelector('[data-question-title]')?.value === 'Which tools do you use?'");
  assert.equal(await evaluate(publish), true, "the persisted question is ready to collect after reopening");
});

test("BSH-01 Form reads its only fixed version after losing the committed HTTP response", { timeout: 45_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  assert.ok(projectId);
  await browser.setViewport(1440, 950);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${FORM_PLUGIN_ID}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== FORM_PLUGIN_ID) await browser.click(`[data-plugin-strip] [data-work-surface-open="${FORM_PLUGIN_ID}"]`);
  const idle = () => waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  await click('[data-form-new]');
  await idle();
  const read = () => {
    const library = openFormStore(homeDirectory,projectId!);
    try { return library.list()[0]!; }
    finally { library.close(); }
  };
  const form = read();
  const versions = () => fixedVersions(homeDirectory, projectId, form.id);
  const pin = async () => { await click('[data-form-stage-workspace] .plugin-stage-more > summary'); await click('[data-form-artifact-bar]'); };
  assert.deepEqual(versions(), []);

  // Let the real HTTP request finish and discard its successful response before Form consumes it.
  await evaluate(`(() => {
    const original = window.molisWorkRequest, formPath = "/forms/" + ${JSON.stringify(encodeURIComponent(form.id))};
    const observed = window.observedPin = { posts: 0, committed: null, reread: null };
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const path = new URL(url, 'http://plugin.invalid').pathname;
      const pin = init?.method === "POST" && path.endsWith(formPath + "/pin");
      if (pin) observed.posts++;
      const response = await original(url, init);
      if (pin && observed.posts === 1 && response.ordinal === 1) {
        observed.committed = response.artifact;
        throw new Error("fixture fixed-version response lost");
      }
      if (observed.committed !== null && path.endsWith("/forms") && (init?.method ?? "GET") === "GET") {
        observed.reread = response.items.find(item => formPath === "/forms/" + encodeURIComponent(item.id))?.fixed_ordinal;
      }
      return response;
    }, original);
  })()`);

  await pin();
  await idle();
  assert.match(await evaluate<string>("document.querySelector('[data-form-note].is-error:not([hidden])')?.textContent"), /fixed-version response lost/u);
  const stored = versions();
  assert.deepEqual(stored.map(row => row.ordinal), [1]);
  const version_uuid = stored[0]!.version_uuid;
  assert.ok(isUuid(version_uuid));
  assert.deepEqual(await evaluate("window.observedPin"), { posts: 1, committed: { version_uuid }, reread: 1 });
  assert.deepEqual(read(), form);
  await pin();
  await idle();
  assert.equal(await evaluate("document.querySelector('[data-form-note]').hidden"), true);
  assert.deepEqual(versions(), stored);
  assert.deepEqual(read(), form);
});

test("Form keeps the answer on a refused card in the current language until the person explicitly starts again", { timeout: 100_000 }, async t => {
  let generation = 0;
  const browser = await openGoalBrowser(t, "user", undefined, async (_prompt, options) => {
    assert.equal(options?.structured?.name, "form_draft");
    if (++generation === 1) return JSON.stringify({ status: "needs_input",
      questions: [{ prompt: "Who will answer?", options: [{ label: "Visitors" }, { label: "Members" }] }] });
    if (generation === 2) throw new ActionError("actions.configuration_changed", "fixture binding changed", { text_key: "" });
    return JSON.stringify({ status: "done", questions: [{ type: "text", title: "New connection" }] });
  }, undefined, undefined, { chrome, projectPlugins: ["form"] });
  if (!browser?.projectId) return;
  const { origin, sessionId, command, navigate } = browser;
  const { waitFor, click, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const page = encodeURIComponent(`/projects/${browser.projectId}/?openPlugin=${FORM_PLUGIN_ID}`);
  const idle = () => waitFor("document.querySelector('[data-form=workbench]')?.getAttribute('aria-busy') === 'false'");
  const card = "[data-form-draft-ask]", submit = card + " [data-ix-action=answer]";
  const note = "document.querySelector('[data-form-note]')";
  const request = "Survey  回答者  ご意見";
  for (const [locale, width] of [["zh", 1440], ["en", 390], ["ja", 1024]] as const) {
    generation = 0;
    await browser.setViewport(width, 920);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${page}` }, sessionId));
    await browser.surfaceReady(FORM_PLUGIN_ID);
    const create = '[data-form="directory"] .mw-page-head [data-form-new]';
    assert.equal(await evaluate('document.querySelector(' + JSON.stringify(create) + ').textContent.trim()'), pageText(locale, "form")("form.action.new"));
    await click(create);
    await idle();
    assert.ok(await evaluate("document.querySelector('.form-identity [data-form-title]').checkVisibility()"));
    assert.ok(await evaluate("document.querySelector('.form-prompt label [data-form-ai-prompt]').checkVisibility()"));
    assert.equal(await evaluate("document.querySelector('[data-form-generate]').closest('label')"), null);
    await click("[data-form-ai-prompt]");
    await frameCommand("Input.insertText", { text: request });
    await click("[data-form-generate-ai]");
    await waitFor("document.querySelector('[data-form-draft-ask] [data-ix-question]')");
    await click(card + " [data-ix-option='1']");
    await click(submit);
    const reason = pageText(locale, "form")("form.ai.binding-changed");
    await waitFor(note + "?.checkVisibility() && " + note + ".textContent === " + JSON.stringify(reason));
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
      await waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      const words = pageText(locale, "form");
      const prompt = await evaluate<string>("document.querySelector('[data-form-draft-ask]').innerText");
      assert.ok(prompt.includes(words("form.ai.ask-title")), prompt);
      assert.ok(prompt.includes(words("form.ai.answer-note")), prompt);
      assert.ok(prompt.includes("Who will answer?"), "the model's question remains in its own words");
      assert.equal(await evaluate("document.querySelector('[data-form-ai-prompt]').value"), request);
      const colors = await evaluate<string[]>(`Array.from(document.querySelectorAll("[data-form-draft-ask] [role=radio]"),
        option => getComputedStyle(option).backgroundColor)`);
      assert.equal(colors.length, 2);
      assert.notEqual(colors[0], colors[1], "the card distinguishes the selected option even without focus");
      assert.equal(await evaluate("document.querySelector('[data-form-draft-ask] [aria-checked=true]')?.textContent.trim()"), "Members");
      assert.ok(await evaluate(note + ".scrollWidth <= " + note + ".clientWidth"));
      assert.equal(await evaluate("document.querySelectorAll('[data-form-question]').length"), 0);
      if (process.env.BL_SCREENSHOT_DIR) {
        await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
        await writeFile(`${process.env.BL_SCREENSHOT_DIR}/form-${locale}-${theme}.png`, Buffer.from(shot.data, "base64"));
      }
    }
    await click(submit);
    await idle();
    assert.equal(generation, 2);
    assert.equal(await evaluate(note + ".textContent"), reason);
    await click("[data-form-generate-ai]");
    await waitFor("document.querySelector('[data-question-title]')?.value === 'New connection'");
    assert.equal(generation, 3);
  }
});

test("91B-3 Form: the results keep the editor's column, the page stays open to typing, a failed save is retried in place and unsent answers are asked about", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["form"] });
  if (!browser?.projectId) return;
  const { origin, projectId, sessionId, command, navigate, web } = browser;
  const forms = `/projects/${projectId}/api/plugins/${FORM_PLUGIN_ID}/forms`;
  const { form } = await web.post<{ form: { id: string } }>(forms, { title: "Shop" });
  const options = (...labels: string[]) => labels.map(label => ({ label }));
  await web.post(`${forms}/${form.id}`, { questions: [
    { id: "when", type: "singleChoice", title: "When?", options: options("Morning", "Evening") },
    { id: "what", type: "multiChoice", title: "What?", options: options("Window", "Seats") }] });
  await web.post(`${forms}/${form.id}/publish`, {});
  for (let i = 0; i < 5; i++) await web.post(`${forms}/${form.id}/submit`, { answers: { when: i < 3 ? "Morning" : "Evening", what: i < 3 ? "Window\nSeats" : "Seats" }, request_id: crypto.randomUUID() });
  const { waitFor, click, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const status = "document.querySelector('[data-form-editor-status]')";
  const left = "Math.round(document.querySelector('.form-workspace:not([hidden]) > *').getBoundingClientRect().left)";
  const escape = async () => { for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId); };
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}`)}` }, sessionId));
  await click(`[data-form-id="${form.id}"]`);
  await waitFor("document.querySelector('[data-form-title]').checkVisibility()");
  assert.equal(await evaluate(status + ".textContent"), "", "a form at rest says nothing about saving");
  const editorLeft = await evaluate<number>(left);

  // UXP-24: shares of everyone who answered, in the one column the editor uses.
  await click("[data-form-tab=results]");
  await waitFor("document.querySelectorAll('.form-stat').length === 2");
  assert.equal(await evaluate(left), editorLeft);
  assert.ok(await evaluate<number>("document.querySelector('.mw-share__bar').getBoundingClientRect().width") > 600);
  const rows = (selector: string) => evaluate<string[]>(`[...document.querySelectorAll('${selector}')].map(row => row.innerText.replace(/\\s+/g, ' ').trim())`);
  const words = pageText("en", "form");
  const tally = (name: string, count: number, percent: number) => `${name} ${words("form.result.people", { count })} ${percent}%`;
  assert.deepEqual(await rows(".mw-share__rows li"), [tally("Morning", 3, 60), tally("Evening", 2, 40)]);
  assert.deepEqual(await rows(".form-bars__rows li"), [tally("Window", 3, 60), tally("Seats", 5, 100)], "each option uses all five submissions as its denominator, even when a response selects both");

  // A request that is still out holds nothing else up: what is typed meanwhile is stored.
  await click("[data-form-tab=editor]");
  await evaluate(`(() => { const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const path = new URL(url, 'http://plugin.invalid').pathname;
      if (window.failSaves && init?.method === 'POST' && path.endsWith('/forms/${form.id}')) throw Object.assign(new Error('fixture save failed'), { code: 'fixture.failed' });
      const answer = await original(url, init);
      if (path.endsWith('/close')) await new Promise(resolve => { window.releaseClose = resolve; });
      return answer;
    }, original); })()`);
  await click("[data-form-stage-workspace] .plugin-stage-more > summary");
  await click("[data-form-close]");
  await waitFor("typeof window.releaseClose === 'function'");
  assert.equal(await evaluate("document.querySelector('[data-form-stage-workspace]').inert"), false);
  await click("[data-form-description]");
  await frameCommand("Input.insertText", { text: "Two minutes" });
  await waitFor(status + ".dataset.mwState === 'saved'");
  await evaluate("window.releaseClose()");
  await waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  assert.equal(await evaluate("document.querySelector('[data-form-description]').value"), "Two minutes");
  const stored = () => web.get<{ form: { description: string; status: string } }>(`${forms}/${form.id}`).then(answer => [answer.form.description, answer.form.status]);
  assert.deepEqual(await stored(), ["Two minutes", "closed"]);

  // New, pressed as a form was still opening: what is typed in that form while the new one is made is stored before it gives way.
  await evaluate(`(() => { const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const answer = await original(url, init);
      if (init?.method === 'POST' && new URL(url, 'http://plugin.invalid').pathname.endsWith('/forms')) await new Promise(resolve => { window.releaseNew = resolve; });
      return answer;
    }, original); document.querySelector('[data-form-new]').click(); })()`);
  await waitFor("typeof window.releaseNew === 'function'");
  await evaluate("(box => { box.focus(); box.setSelectionRange(box.value.length, box.value.length); })(document.querySelector('[data-form-description]'))", undefined, "person");
  await frameCommand("Input.insertText", { text: " or so" });
  await evaluate("window.releaseNew()");
  await waitFor("document.querySelector('[data-form-description]').value === ''");
  assert.deepEqual(await stored(), ["Two minutes or so", "closed"]);
  await click("[data-form-back]");
  await click(`[data-form-id="${form.id}"]`);
  await waitFor("document.querySelector('[data-form-description]').value === 'Two minutes or so'");

  // A save that failed says so beside the title and goes again from there; the words stay in the field.
  await evaluate("window.failSaves = true");
  await click("[data-form-description]");
  await frameCommand("Input.insertText", { text: " at most" });
  await waitFor(status + ".dataset.mwState === 'failed'");
  const typed = await evaluate<string>("document.querySelector('[data-form-description]').value");
  await evaluate("window.failSaves = false");
  await click("[data-save-retry]");
  await waitFor(status + ".dataset.mwState === 'saved'");
  assert.equal(await evaluate("document.querySelector('[data-form-note]').hidden"), true);
  assert.deepEqual(await stored(), [typed, "closed"]);

  // The fill page is left at once while it is empty, and asks while it holds answers nobody sent.
  await click("[data-form-publish]");
  await waitFor("document.querySelector('[data-form-fill]').checkVisibility()");
  const fill = "document.querySelector('.form-fill-page')";
  await click("[data-form-fill]");
  await waitFor(fill + "?.open");
  await escape();
  await waitFor("!" + fill);
  await click("[data-form-fill]");
  await waitFor(fill + "?.open");
  await click(".form-fill-page input[type=radio]");
  await escape();
  const asking = "[...document.querySelectorAll('dialog[open]:not(.form-fill-page)')].some(box => box.innerText.includes('submitted'))";
  await waitFor(asking);
  await escape();
  await waitFor("!" + asking);
  assert.equal(await evaluate(fill + ".querySelector('input:checked')?.value"), "Morning", "staying keeps the answer");

  // Beside another page the bar is two lines and nothing runs out of it.
  await evaluate(fill + ".querySelector('input:checked').checked = false");
  await escape();
  await waitFor("!" + fill);
  await browser.setViewport(600, 860);
  const bar = await evaluate<{ rows: number; over: number }>(`(() => { const bar = document.querySelector('[data-form-stage-workspace] > .plugin-stage-detail-bar');
    return { rows: new Set([...bar.children].filter(node => node.offsetWidth).map(node => Math.round((node.offsetTop + node.offsetHeight / 2) / 20))).size, over: bar.scrollWidth - bar.clientWidth }; })()`);
  assert.ok(bar.rows <= 2 && bar.over <= 0, JSON.stringify(bar));
});

test("91B-3 Form: the form can be left while the model writes; its questions wait there and nothing lands on another form", { timeout: 90_000 }, async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const browser = await openGoalBrowser(t, "user", undefined, async () => {
    await held;
    return JSON.stringify({ status: "needs_input", questions: [{ prompt: "Who will answer?", options: [{ label: "Visitors" }, { label: "Members" }] }] });
  }, undefined, undefined, { chrome, projectPlugins: ["form"] });
  if (!browser?.projectId) return;
  const { origin, projectId, sessionId, command, navigate, web } = browser;
  const create = (title: string) => web.post<{ form: { id: string } }>(`/projects/${projectId}/api/plugins/${FORM_PLUGIN_ID}/forms`, { title }).then(answer => answer.form.id);
  const asked = await create("Asked"), other = await create("Other");
  const { waitFor, click, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const open = async (id: string, title: string) => { await click(`[data-form-id="${id}"]`); await waitFor(`document.querySelector('[data-form-title]').checkVisibility() && document.querySelector('[data-form-title]').value === '${title}'`); };
  const card = "document.querySelector('[data-form-draft-ask]:not([hidden]) [data-ix-question]')";
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}`)}` }, sessionId));
  await open(asked, "Asked");
  await waitFor("!document.querySelector('[data-form-generate-ai]').disabled");
  await click("[data-form-ai-prompt]");
  await frameCommand("Input.insertText", { text: "A short survey" });
  await click("[data-form-generate-ai]");
  await waitFor("document.querySelector('[data-form-generate-ai]').disabled");
  await click("[data-form-back]");
  await open(other, "Other");
  release();
  const prompt = "document.querySelector('[data-form-ai-prompt]').value";
  const context = "JSON.parse(document.querySelector('[data-form=workbench]').dataset.assistantContext)";
  assert.equal(await evaluate(prompt), "", "requests stay with the form they were written for");
  assert.equal(await evaluate(context + ".object.title"), "Other");
  await click("[data-form-ai-prompt]");
  await frameCommand("Input.insertText", { text: "For another audience" });
  await browser.waitFor("[...document.querySelectorAll('.mw-toast, [data-toast]')].some(toast => toast.textContent.includes('Asked'))");
  assert.equal(await evaluate(card), null, "the questions are not shown on the form now open");
  await click("[data-form-back]");
  await open(asked, "Asked");
  await waitFor(card);
  assert.equal(await evaluate(prompt), "A short survey");
  await click("[data-form-draft-ask] [data-ix-option='1']");
  await click("[data-form-back]");
  await open(other, "Other");
  assert.equal(await evaluate(prompt), "For another audience");
  assert.equal(await evaluate(card), null);
  await click("[data-form-back]");
  await open(asked, "Asked");
  assert.equal(await evaluate("document.querySelector('[data-form-draft-ask] [aria-checked=true]')?.textContent.trim()"), "Members");
});

test("P0-33 (Dec 91): real browser preserves multiline description and multiline text answer through DOM edit and submit", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!browser?.projectId) return;
  const project = browser.projectId;
  const originalDescription = "第一行说明\r\n第二行说明\r\n第三行保留";
  const normalizedDescription = originalDescription.replace(/\r\n?/gu, "\n");
  const store = openFormStore(browser.homeDirectory, project);
  const form = (() => {
    try {
      const created = store.receive("form-multiline-e2e", "多行\r\n问卷", [
        { id: "notes", title: "详情", type: "text", required: false },
        { id: "raw", title: "第一行\r\n  第二行", type: "singleChoice", required: false, options: [{ label: "A\r\n  B" }, { label: "C" }] },
      ]);
      return store.update(created.id, { description: originalDescription });
    } finally { store.close(); }
  })();
  const child = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  const read = () => {
    const db = openFormStore(browser.homeDirectory, project);
    try { return { form: db.get(form.id), submissions: db.listSubmissions(form.id) }; }
    finally { db.close(); }
  };
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${project}/?openPlugin=${FORM_PLUGIN_ID}` }, browser.sessionId));
  await child.clientReady();
  await child.click(`[data-form-id=${JSON.stringify(form.id)}]`);
  await child.waitFor("document.querySelector('[data-form=workbench]').dataset.expanded === 'true'");
  assert.equal(await child.evaluate<string>("document.querySelector('[data-form-description]').tagName"), "TEXTAREA");
  assert.equal(await child.evaluate<string>("document.querySelector('[data-form-ai-prompt]').tagName"), "TEXTAREA");
  assert.equal(await child.evaluate<string>("document.querySelector('[data-form-description]').value"), normalizedDescription);
  assert.equal(await child.evaluate("document.querySelector('[data-form-title]').value"), "多行\n问卷");
  assert.equal(await child.evaluate("document.querySelector('[data-question-id=raw] [data-question-title]').value"), "第一行\n  第二行");
  await child.evaluate("(() => { const n = document.querySelector('[data-form-question] [data-question-title]'); n.value = '改后的题目'; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await child.waitFor("['已保存','已发布'].includes(document.querySelector('[data-form-editor-status]').textContent)");
  assert.equal(read().form.description, originalDescription, "editing another field must not strip description newlines");
  assert.equal(read().form.title, form.title);
  assert.deepEqual(read().form.questions[1], form.questions[1]);
  assert.equal(read().form.questions[0]!.title, "改后的题目");

  await child.click("[data-form-tab=preview]");
  await child.waitFor("document.querySelector('[data-answer-id=\"notes\"]')?.tagName === 'TEXTAREA'");
  const multilineAnswer = "回答第一行\n回答第二行\n  保留缩进";
  await child.evaluate(`(() => {
    const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (new URL(url, 'http://plugin.invalid').pathname.endsWith('/results')) throw new Error('fixture results unavailable');
      return original(url, init);
    }, original);
    window.restoreResults = () => window.molisWorkRequest = original;
  })()`);
  await child.evaluate(`(() => { const n = document.querySelector('[data-answer-id="notes"]'); n.value = ${JSON.stringify(multilineAnswer)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await child.click("[data-form-submit]");
  await child.waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  assert.equal(read().submissions.length, 1);
  assert.equal(read().submissions[0]!.answers.notes, multilineAnswer, "submitted text answer preserves newlines");
  assert.equal(await child.evaluate("document.querySelector('[data-form-note]').textContent"), pageText("zh", "form")("form.result.submitted"));
  assert.equal(await child.evaluate("document.querySelector('[data-form-results-error] [data-molis-failure-step=retry]')?.checkVisibility()"), true);
  await child.evaluate("window.restoreResults()");
  await child.click("[data-form-results-error] [data-molis-failure-step=retry]");
  await child.click("[data-form-report=each]");
  await child.waitFor("document.querySelector('[data-form-result-list] .form-result')");
  assert.equal(read().submissions.length, 1, "refresh repeats only the read");
});

test("Form reads past the first page one response at a time without skipping or repeating answers", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["form"] });
  if (!browser?.projectId) return;
  const store = openFormStore(browser.homeDirectory, browser.projectId);
  const answers = Array.from({ length: 51 }, (_, index) => `Note ${index}`);
  const id = (() => {
    try {
      const form = store.receive("form-paging", "Workshop", [{ id: "note", title: "Request", type: "text" }]);
      for (const note of answers) store.submit(form.id, { note });
      return form.id;
    } finally { store.close(); }
  })();
  const child = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${FORM_PLUGIN_ID}` }, browser.sessionId));
  await child.clientReady();
  await child.click(`[data-form-id="${id}"]`);
  await child.click("[data-form-tab=results]");
  await child.waitFor("document.querySelector('[data-form-results-more]').checkVisibility()");
  await child.click("[data-form-report=each]");
  const current = "document.querySelector('[data-form-result-list] p span:last-child').textContent";
  assert.equal(await child.evaluate("document.querySelector('[data-form-previous]').disabled"), true);
  const read = [await child.evaluate<string>(current)];
  while (read.length < answers.length) {
    await child.click("[data-form-next]");
    await child.waitFor(`${current} !== ${JSON.stringify(read.at(-1))}`);
    read.push(await child.evaluate<string>(current));
  }
  assert.deepEqual(new Set(read), new Set(answers));
  assert.equal(await child.evaluate("document.querySelector('[data-form-next]').disabled"), true);
  await child.click("[data-form-previous]");
  await child.waitFor(`${current} === ${JSON.stringify(read.at(-2))}`);
  await child.click("[data-form-report=stats]");
  await child.click("[data-form-report=each]");
  assert.equal(await child.evaluate(current), read.at(-2));
});

test("123-2 Form: answers go into a table that is there or a new one, by themselves only once turned on", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["form", "dataset"], requireChrome: true });
  assert.ok(browser);
  const { origin, projectId, web, command, sessionId, navigate } = browser;
  const plugins = `/projects/${projectId}/api/plugins/`, forms = `${plugins}${FORM_PLUGIN_ID}/forms`, tables = `${plugins}${DATASET_PLUGIN_ID}/datasets`;
  const { form } = await web.post<{ form: { id: string } }>(forms, { title: "放映会报名问卷" });
  await web.post(`${forms}/${form.id}`, { questions: [{ id: "name", type: "text", title: "姓名" }, { id: "people", type: "text", title: "人数" }] });
  await web.post(`${forms}/${form.id}/publish`, {});
  const answer = (name: string) => web.post(`${forms}/${form.id}/submit`, { answers: { name, people: "2" }, request_id: name, source: "fill" });
  const { dataset } = await web.post<{ dataset: { id: string } }>(tables, { title: "报名表" });
  await web.post(`${tables}/${dataset.id}/import-csv`, { csv: "姓名,人数\n青禾小组,6" });
  const rows = async () => (await web.get<{ dataset: { rows: { cells: Record<string, string> }[] } }>(`${tables}/${dataset.id}`)).dataset.rows.map(row => Object.values(row.cells)[0]);
  await answer("周宁");
  const { click, waitFor, evaluate } = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  await browser.setViewport(1280, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${FORM_PLUGIN_ID}`)}` }, sessionId));
  const open = async () => {
    await click(`[data-form-id="${form.id}"]`);
    await click("[data-form-tab=results]");
    await waitFor("document.querySelector('[data-form-table-toggle]')?.checkVisibility()");
    if (!await evaluate("document.querySelector('[data-form-table]').checkVisibility()")) await click("[data-form-table-toggle]");
    await waitFor("document.querySelector('[data-form-table]')?.checkVisibility()");
  };
  await open();
  const words = pageText("zh", "form");
  const line = "document.querySelector('[data-form-table-state]').textContent", choice = "document.querySelector('[data-form-table-target]')";
  const pick = (label: string) => evaluate(`(() => { const list = ${choice}; list.value = [...list.options].find(option => option.textContent === ${JSON.stringify(label)}).value; list.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  assert.deepEqual(await evaluate(`[...${choice}.options].map(option => option.textContent)`), ["报名表", words("form.table.new", { plugin: "数据表" })]);
  assert.equal(await evaluate("document.querySelector('[data-form-table-new]').checkVisibility()"), true);

  // The table that is there: one answer is missing from it, and goes in when asked.
  await pick("报名表");
  await waitFor(`${line} === ${JSON.stringify(words("form.table.waiting", { count: 1 }))}`);
  assert.deepEqual([await rows(), await evaluate("document.querySelector('[data-form-table-automatic]').checked")], [["青禾小组"], false]);
  await click("[data-form-table-fill]");
  await waitFor(`${line} === ${JSON.stringify(words("form.table.complete"))}`);
  assert.deepEqual(await rows(), ["青禾小组", "周宁"]);
  await click(".form-table-automatic");
  await waitFor("document.querySelector('[data-form-table-automatic]').checked");
  await waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') !== 'true'");
  assert.equal((await web.get<{ link: { automatic: boolean } }>(`${forms}/${form.id}/table`)).link.automatic, true);
  await answer("何川");
  assert.deepEqual(await rows(), ["青禾小组", "周宁", "何川"]);

  // A new table takes every answer so far and leaves the other one alone.
  await pick(words("form.table.new", { plugin: "数据表" }));
  await click("[data-form-table-new]");
  await waitFor(`${choice}.selectedOptions[0]?.textContent === "报名表" && ${choice}.options.length === 4 && !document.querySelector('[data-form=workbench][aria-busy=true]')`, 20_000);
  const { items } = await web.get<{ items: { id: string; title: string; row_count: number }[] }>(tables);
  assert.deepEqual([items.length, items.find(item => item.id !== dataset.id)?.row_count, (await rows()).length], [2, 2, 3]);
  assert.equal((await web.get<{ link: { item_id: string } }>(`${forms}/${form.id}/table`)).link.item_id, dataset.id);
  assert.deepEqual(items.map(item => item.title).sort(), ["报名表", "放映会报名问卷 · " + words("form.result.response-word")].sort());
  assert.deepEqual(await evaluate(`[...${choice}.options].map(option => option.textContent).sort()`),
    [...items.map(item => item.title), words("form.table.none"), words("form.table.new", { plugin: "数据表" })].sort());
  assert.equal(await evaluate("document.querySelector('[data-form-table-automatic]').checked"), true, "the chosen table still takes new answers");
  await click("[data-form-table-toggle]");
  await waitFor("document.querySelector('[data-form-appending]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-form-linked-table]').textContent"), "报名表");
  const copy = items.find(item => item.id !== dataset.id)!;
  await answer("林楠");
  assert.deepEqual(await rows(), ["青禾小组", "周宁", "何川", "林楠"]);
  assert.equal((await web.get<{ dataset: { rows: unknown[] } }>(`${tables}/${copy.id}`)).dataset.rows.length, 2, "the new table is a snapshot");
});

test("a form pressed in the list while the list is read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!browser?.projectId) return;
  const add = (key: string, title: string) => {
    const store = openFormStore(browser.homeDirectory, browser.projectId!);
    try { return store.receive(key, title, [{ id: "one", title: "哪天方便", type: "text" }]); } finally { store.close(); }
  };
  const first = add("form-first", "活动报名"), row = `[data-form-id=${JSON.stringify(first.id)}]`, shown = "document.querySelector('[data-form-rows]').textContent.includes('会后反馈')";
  const child = await pluginFrameBrowser(t, browser, FORM_PLUGIN_ID);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${FORM_PLUGIN_ID}` }, browser.sessionId));
  await child.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  const at = { ...await child.point(row), button: "left", clickCount: 1 };
  await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, browser.sessionId);
  const read = Promise.withResolvers<void>();
  browser.server.on("request", (request, response) => { if (request.method === "GET" && request.url?.includes(`/api/plugins/${FORM_PLUGIN_ID}`)) response.on("finish", () => read.resolve()); });
  add("form-second", "会后反馈");
  notifyPluginPage(browser, FORM_PLUGIN_ID);
  await read.promise;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await child.evaluate(shown), false, "nothing is drawn again under the press");
  await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, browser.sessionId);
  await child.waitFor("document.querySelector('[data-form=workbench]').dataset.expanded === 'true'");
  await child.waitFor(shown);
});
