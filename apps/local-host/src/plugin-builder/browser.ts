import { contractTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { isLoopbackHttpUrl } from '@molis-ai/molis-work-contracts/platform/loopback';
import type { AgentBuild, BrowserAcceptance } from '@molis-ai/molis-work-plugin-studio';
import { locateBrowser } from '../browser/locate.js';
import { trackHostChildEndpoint } from '../host-endpoints.js';

/** Supplied only by the Host's current acceptance trial; never accepted from browser input. */
interface AcceptanceTrial {
  submitCalls(componentId: string): number;
  faultRead(componentId: string): () => void;
}

/** Host-owned G7 driver. Contract steps never supply JavaScript, selectors, URLs or browser launch arguments. */
/** Each case starts from empty data, as the designer is told: `reset` empties the preview and the page is reopened. */
export async function runBuilderBrowserAcceptance(build: AgentBuild, options: { url: string; signal: AbortSignal; executable?: string; locale?: string; reset?: () => Promise<void>; trial?: AcceptanceTrial; capture?: (browser: BuilderBrowser, pageId: string) => Promise<void> }): Promise<NonNullable<AgentBuild['browserResult']>> {
  if (!build.design) throw new Error('缺少界面验收合同');
  const browser = await BuilderBrowser.open(options.signal, options.executable);
  const cases: NonNullable<AgentBuild['browserResult']>['cases'] = [];
  const captured = new Set<string>();
  const detailsCaptured = new Set<string>();
  let blocked: string | undefined;
  try {
    if (options.locale) { await browser.command('Network.enable'); await browser.command('Network.setExtraHTTPHeaders', { headers: { 'Accept-Language': options.locale } }); }
    await browser.navigate(options.url);
    try { await browser.wait(`globalThis.__molisPluginReady===true`); }
    catch { throw new Error('试用页没有在 20 秒内打开完成：请确认功能都已接通后重新验收'); }
    for (const [index, test] of build.design.acceptance.entries()) {
      options.signal.throwIfAborted();
      if (index > 0) {
        try {
          if (!options.reset) throw new Error('缺少独立用例的隔离重置');
          await options.reset();
          // Clear the old page's flag first, so only the reopened page can satisfy the wait.
          await browser.evaluate('globalThis.__molisPluginReady=false'); await browser.navigate(options.url);
          await browser.wait(`globalThis.__molisPluginReady===true`);
        } catch (error) { options.signal.throwIfAborted(); blocked = '验收隔离或环境重置失败：' + (error instanceof Error ? error.message : String(error)); break; }
      }
      let position = 0;
      try { const selected = new Map<string, string>(); for (const step of test.steps) {
        await executeStep(browser, step, selected, build, options.trial); position++;
        if (options.capture && ['expect', 'select'].includes(step.action)) {
          const page = await browser.evaluate<string>('document.querySelector(".pc-page:not([hidden])")?.dataset.page??""');
          if (page && !captured.has(page) && await browser.evaluate<boolean>('!!document.querySelector(".pc-page:not([hidden]) [data-record-id]")')) { await options.capture(browser, page); captured.add(page); }
          const detailVisible = step.action === 'select' && build.design.presentation?.parts[step.componentId]?.detail
            || step.action === 'expect' && await browser.evaluate<boolean>(`!!(${component(step.componentId)})?.querySelector('.pc-single-record')`);
          if (page && detailVisible && !detailsCaptured.has(page)) { await options.capture(browser, page + ' · 详情'); detailsCaptured.add(page); }
        }
      } cases.push({ id: test.id, passed: true, detail: test.description }); }
      catch (error) {
        options.signal.throwIfAborted();
        cases.push({ id: test.id, passed: false, detail: await diagnose(browser, test.steps[position], position, error, build.nodes.some(node => node.id === (test.steps[position] as { componentId?: string } | undefined)?.componentId && !!node.read)) });
        if (browser.unavailable) { blocked = '验收浏览器连接不可用：' + browser.unavailable.message; break; }
      }
    }
    for (const test of build.design.acceptance) if (!cases.some(row => row.id === test.id)) cases.push({ id: test.id, passed: false, detail: '尚未执行：' + blocked });
    if (!blocked && options.capture) {
      try { for (const page of build.design.contract.pages) if (!captured.has(page.id)) { await executeStep(browser, { action: 'page', pageId: page.id }, new Map(), build); await options.capture(browser, page.id); } }
      catch (error) {
        options.signal.throwIfAborted();
        blocked = browser.unavailable ? '验收浏览器连接不可用：' + browser.unavailable.message : '验收截图未能完成：' + (error instanceof Error ? error.message : String(error));
      }
    }
    return { passed: !blocked && cases.length > 0 && cases.every(row => row.passed), cases, at: new Date().toISOString(), ...(blocked ? { blocked } : {}) };
  } finally { await browser.close(); }
}
/** Screenshots contain only the isolated plugin canvas, using the same authored acceptance data as G7. */
export async function inspectBuilderPresentation(build: AgentBuild, options: Parameters<typeof runBuilderBrowserAcceptance>[1]) {
  const images: Array<{ label: string; bytes: Uint8Array }> = [], issues: string[] = [];
  const result = await runBuilderBrowserAcceptance(build, { ...options, capture: async (browser, pageId) => {
    for (const [width, theme] of [[1280, 'light'], [1280, 'dark'], [390, 'light']] as const) {
      await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await browser.evaluate(`document.documentElement.dataset.resolvedTheme=${JSON.stringify(theme)};new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
      const faults = await browser.evaluate<string[]>(`(()=>{const root=document.querySelector('.pc-view'),issues=[];if(!root)return ['画布不存在'];if(document.documentElement.scrollWidth>innerWidth+1)issues.push('页面横向溢出');for(const el of root.querySelectorAll('button:not(:disabled)')){if(el.closest('[hidden],dialog:not([open])')||!el.getClientRects().length)continue;const r=el.getBoundingClientRect();if(r.width<1||r.height<1)continue;if(r.left<0||r.right>innerWidth+1)issues.push('操作超出视口：'+el.textContent.trim());if(r.top>=0&&r.bottom<innerHeight){const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);if(hit&&!el.contains(hit))issues.push('操作被遮挡：'+el.textContent.trim())}}return [...new Set(issues)]})()`);
      issues.push(...faults.map(fault => pageId + ' · ' + width + ' · ' + theme + '：' + fault));
      if (images.length < 9) {
        const clip = await browser.evaluate<{ x: number; y: number; width: number; height: number; scale: number }>('(()=>{const r=document.querySelector(".pc-view").getBoundingClientRect();return {x:Math.max(0,r.x+scrollX),y:Math.max(0,r.y+scrollY),width:Math.max(1,Math.min(r.width,innerWidth)),height:Math.max(1,Math.min(r.height,1200)),scale:1}})()');
        const shot = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
        images.push({ label: pageId + ' / ' + width + ' / ' + theme, bytes: Buffer.from(shot.data, 'base64') });
      }
    }
    await browser.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await browser.evaluate('document.documentElement.dataset.resolvedTheme="light"');
  } });
  if (!result.passed) issues.push(...result.cases.filter(test => !test.passed).map(test => test.detail));
  if (result.blocked) issues.push(result.blocked);
  return { structural: issues.length === 0, issues, images };
}
const literal = (value: unknown) => JSON.stringify(value);
/**
 * What a failed step saw: the step, the component's visible text and the data its query returned. The host uses it to
 * tell a display problem (the data has the text, the part does not show it) from a behavior problem.
 */
async function diagnose(browser: BuilderBrowser, step: BrowserAcceptance['steps'][number] | undefined, index: number, error: unknown, reads: boolean): Promise<string> {
  const reason = (error instanceof Error ? error.message.replace(/\n\s+at [\s\S]*$/, '') : String(error)).replace(/^(?:Uncaught\s+)?(?:Error:\s*)+/, '');
  if (!step || !('componentId' in step)) return JSON.stringify({ step: index + 1, reason });
  const root = component(step.componentId);
  const visible = await browser.evaluate<string>(`${flat(root)}.slice(0,600)`).catch(() => '');
  // A part that reads nothing has no data of its own; what it should show can only come through the design.
  const data = !reads ? '' : await browser.evaluate<string>(`globalThis.__molisPluginRead?globalThis.__molisPluginRead(${literal(step.componentId)}).then(v=>JSON.stringify(v).slice(0,1500),e=>'读取失败：'+e.message):''`).catch(() => '');
  return JSON.stringify({ step: index + 1, action: step.action, componentId: step.componentId, reason, visible, data });
}
const collapse = (value: string) => value.replace(/\s+/g, ' ').trim();
// What a part shows: its text and what is in its fields (a prefilled answer is shown even though it is not text).
const flat = (root: string) => `(((${root})?.innerText??'')+' '+[...(${root})?.querySelectorAll('[data-field]')??[]].map(el=>el.type==='checkbox'?'':el.value).join(' ')).replace(/\\s+/g,' ')`;
/** "编程珠玑 在读" on a list: one record shows every word, whether the list is a table, cards or lines. */
const oneRecord = (root: string, text: string) => {
  const words = collapse(text).split(' ').filter(Boolean);
  // A record in a calendar belongs to its day: "今天 1" is a record showing 1 under today's heading.
  return words.length < 2 ? 'false' : `[...(${root})?.querySelectorAll('[data-record-id]')??[]].some(r=>{const d=r.closest('.pc-agenda-day')?.querySelector('.pc-agenda-date')?.innerText??'';const t=(d+' '+r.innerText).replace(/\\s+/g,' ');return ${literal(words)}.every(w=>t.includes(w))})`;
};
const component = (id: string) => `[...document.querySelectorAll('[data-component-id]')].find(el=>el.dataset.componentId===${literal(id)})`;
/** The button that opens a part's sheet, dialog or confirmation; it may sit in the page header rather than the part. */
const opener = (id: string) => `[...document.querySelectorAll('[data-pc-open]')].find(el=>el.dataset.pcOpen===${literal(id)})`;
/** Open a part's closed sheet or dialog, as a person would, when what the step needs is inside it. */
async function reach(browser: BuilderBrowser, id: string, target: string) {
  if (await browser.evaluate<boolean>(`(()=>{const el=${target};return !!el&&!!el.closest('dialog:not([open])')})()`)) { await browser.click(opener(id)); await browser.wait(`!(${target})?.closest('dialog:not([open])')`); }
}
/** Folded records (the catalog's accordion) are opened before their text is read. */
const unfold = (root: string) => `(${root})?.querySelectorAll('details:not([open])').forEach(el=>{el.open=true})`;
/** `selected` remembers, per collection, the record a case chose, for actions that sit on that record. */
async function executeStep(browser: BuilderBrowser, step: BrowserAcceptance['steps'][number], selected: Map<string, string>, build: AgentBuild, trial?: AcceptanceTrial) {
  if (step.action === 'reload') { await browser.evaluate('globalThis.__molisPluginReady=false'); await browser.command('Page.reload'); await browser.wait('globalThis.__molisPluginReady===true'); return; }
  if (step.action === 'page') {
    // A one-page plugin shows no page switcher: asking for its only page is already done.
    const tab = `[...document.querySelectorAll('.pc-tabs button')].find(el=>el.dataset.page===${literal(step.pageId)})`;
    if (await browser.evaluate<boolean>(`(()=>{const tab=${tab};return !!tab&&(tab.getAttribute('aria-selected')==='true'||!!tab.closest('[hidden]'))})()`)) return;
    await browser.click(tab); return;
  }
  const root = component(step.componentId);
  if (step.action === 'expectWord') {
    const word = build.nodes.find(node => node.id === step.componentId)?.props[step.word];
    const ref = tryOwnedTextRef(typeof word === 'string' ? { literal: word } : word, contractTextOwner(build.design!.contract));
    if (!ref) throw new Error('验收的界面文字没有可用引用');
    const selectors = { title: '[data-pc-title]', description: '[data-pc-description]', submitLabel: '[type=submit]', emptyText: '[data-slot=empty] p', requiredText: '[data-pc-feedback]' };
    const label = `(${root})?.querySelector(${literal(selectors[step.word])})`;
    if (step.word === 'submitLabel') await reach(browser, step.componentId, label);
    await browser.wait(`(()=>{const label=${label};return !!label?.getClientRects().length&&label.textContent.trim()===globalThis.say.text(${literal(ref)}).trim()})()`);
  } else if (step.action === 'fill') {
    const field = `[...(${root})?.querySelectorAll('[data-field]')??[]].find(el=>el.name===${literal(step.field)})`;
    await reach(browser, step.componentId, field);
    // A short set of choices shows as chips: pick the chip, as a person would.
    // A case may name a choice by its value or by the words the chip shows.
    const chips = await browser.evaluate<Array<[string, string]> | null>(`(()=>{const el=${field};return el&&el.dataset.pcChoice!==undefined?[...el.parentElement.querySelectorAll('[data-pc-value]')].map(c=>[c.dataset.pcValue,c.textContent]):null})()`);
    if (chips) {
      const wanted = String(step.value), chip = chips.find(([value]) => value === wanted) ?? chips.find(([, words]) => words === wanted);
      if (!chip) throw new Error('「' + step.field + '」没有「' + wanted + '」这个选项（可选：' + chips.map(([, words]) => words).join('、') + '）');
      await browser.click(`[...(${field}).parentElement.querySelectorAll('[data-pc-value]')].find(el=>el.dataset.pcValue===${literal(chip[0])})`); return;
    }
    // Date and time pickers take their value directly; a moment is given to the minute, in this machine's time.
    if (typeof step.value === 'string' && await browser.evaluate<boolean>(`['date','datetime-local','time','month'].includes((${field})?.type)`)) {
      await browser.evaluate(`(()=>{const el=${field},v=${literal(step.value)};const d=new Date(v);el.value=el.type==='datetime-local'&&/[zZ]|[+-]\\d{2}:?\\d{2}$/.test(v)&&!isNaN(d)?new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16):el.type==='datetime-local'?v.slice(0,16):el.type==='date'?v.slice(0,10):v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));})()`); return;
    }
    if (typeof step.value === 'boolean') await browser.evaluate(`(()=>{const el=${field};if(!el)throw Error('验收字段不存在');if(el.type==='checkbox')el.checked=${step.value};else el.value=${literal(String(step.value))};el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    else await browser.fill(field, step.value);
  } else if (step.action === 'faultRead') {
    if (!trial) throw new Error('读取故障只允许当前隔离验收');
    await browser.wait('globalThis.__molisPluginPending===0&&!document.querySelector("[data-pc-pending]")');
    const verify = trial.faultRead(step.componentId);
    try { await browser.evaluate(`(()=>{if(typeof globalThis.__molisPluginRefresh!=='function')throw Error('缺少验收读取入口');return globalThis.__molisPluginRefresh(${literal(step.componentId)})})()`); }
    finally { verify(); }
  } else if (step.action === 'retry') {
    await browser.click(`(${root})?.querySelector('[data-pc-retry]')`);
    await browser.wait(`(()=>{const el=${root},error=el?.querySelector('[data-pc-feedback].pc-error');if(error?.textContent&&globalThis.__molisPluginPending===0)throw Error(error.textContent);return globalThis.__molisPluginPending===0&&!el?.querySelector('[data-pc-feedback][data-pc-read]')})()`);
  } else if (step.action === 'submitBlocked') {
    if (!trial) throw new Error('提交拒绝观察只允许当前隔离验收');
    const field = `[...(${root})?.querySelectorAll('form [data-field]')??[]].find(el=>el.name===${literal(step.field)})`, submit = `(${root})?.querySelector('[type=submit]')`;
    await reach(browser, step.componentId, submit);
    if (!await browser.evaluate<boolean>(`!!(${submit})&&!(${submit}).matches(':disabled')`)) throw new Error('提交拒绝需要可用的提交按钮');
    const before = trial.submitCalls(step.componentId);
    await browser.evaluate(`(()=>{const field=${field};if(!field||!field.willValidate)throw Error('缺少可校验的表单字段');const state={field,fired:false};state.listener=()=>{state.fired=true};field.addEventListener('invalid',state.listener);globalThis.__molisAcceptanceInvalid=state})()`);
    try {
      await browser.click(submit);
      await browser.wait(`(()=>{const state=globalThis.__molisAcceptanceInvalid,feedback=(${root})?.querySelector('[data-pc-feedback].pc-error');return state?.fired&&state.field.validity.valueMissing&&!!feedback?.textContent&&!!feedback.getClientRects().length})()`);
      if (trial.submitCalls(step.componentId) !== before) throw new Error('被拒绝的表单仍调用了提交操作');
      if (await browser.evaluate<boolean>(`!!(${root})?.querySelector('.pc-success')`)) throw new Error('被拒绝的表单仍显示成功反馈');
    } finally { await browser.evaluate(`(()=>{const state=globalThis.__molisAcceptanceInvalid;if(state)state.field.removeEventListener('invalid',state.listener);delete globalThis.__molisAcceptanceInvalid})()`); }
  } else if (step.action === 'submit') {
    // An action on one record is a button on the chosen record, not a block of its own.
    const host = await browser.evaluate<string | null>(`[...document.querySelectorAll('[data-pc-action]')].find(el=>el.dataset.pcAction===${literal(step.componentId)})?.closest('[data-component-id]')?.dataset.componentId??null`);
    if (host) {
      const record = selected.get(host); if (!record) throw new Error('要先选中「' + host + '」里的一条记录');
      const feedback = `[...document.querySelectorAll('[data-pc-feedback]')].find(el=>el.dataset.pcFeedback===${literal(step.componentId)})`;
      await browser.evaluate(`(()=>{const el=${feedback};if(el){el.className='';el.textContent='';}})()`);
      // A folded record (the catalog's accordion) is opened to reach the buttons inside it.
      await browser.evaluate(`(()=>{const r=${record};if(r instanceof HTMLDetailsElement)r.open=true})()`);
      await browser.click(`[...(${record})?.querySelectorAll('[data-pc-action]')??[]].find(el=>el.dataset.pcAction===${literal(step.componentId)})`);
      // An action that cannot be undone asks first; the case confirms it.
      const confirm = `[...document.querySelectorAll('dialog[open][data-pc-confirm]')].find(el=>el.dataset.pcConfirm===${literal(step.componentId)})?.querySelector('[data-pc-confirm-yes]')`;
      await browser.wait(`!!(${confirm})||(()=>{const el=${feedback};return !!el&&(el.classList.contains('pc-success')||el.classList.contains('pc-error'))})()`);
      if (await browser.evaluate<boolean>(`!!(${confirm})`)) await browser.click(confirm);
      await browser.wait(`(()=>{const el=${feedback};if(el?.classList.contains('pc-error'))throw Error(el.textContent);return !!el?.classList.contains('pc-success')})()`);
      return;
    }
    // The browser silently refuses a form with an empty required field; name the field instead of timing out.
    const empty = await browser.evaluate<string>(`[...(${root})?.querySelectorAll('form [data-field]')??[]].filter(el=>!el.checkValidity()).map(el=>el.name).join('、')`);
    if (empty) throw new Error('表单还有必填字段是空的：' + empty);
    const submit = `(${root})?.querySelector('[type=submit]')`;
    // A standing action that cannot be undone opens its confirmation first.
    const confirm = `[...document.querySelectorAll('dialog[data-pc-confirm]')].find(el=>el.dataset.pcConfirm===${literal(step.componentId)})`;
    if (await browser.evaluate<boolean>(`!!(${confirm})&&!(${confirm}).closest('[hidden]')&&(${submit})?.hidden`)) {
      await browser.click(opener(step.componentId)); await browser.click(`(${confirm})?.querySelector('[data-pc-confirm-yes]')`);
    } else { await reach(browser, step.componentId, submit); await browser.click(submit); }
    await browser.wait(`(()=>{const el=${root},error=el?.querySelector('[data-pc-feedback].pc-error');if(error?.textContent)throw Error(error.textContent);return !!el?.querySelector('.pc-success')&& !el.querySelector('[type=submit]')?.disabled})()`);
  } else if (step.action === 'select') {
    // Ids are made at run time, so a case may name the record by the text it shows.
    const record = step.recordId !== undefined
      ? `[...(${root})?.querySelectorAll('[data-record-id]')??[]].find(el=>el.dataset.recordId===${literal(step.recordId)})`
      : `[...(${root})?.querySelectorAll('[data-record-id]')??[]].find(el=>el.innerText.includes(${literal(step.text ?? '')}))`;
    await browser.wait(`!!(${record})`);
    selected.set(step.componentId, record);
    await browser.evaluate(`(()=>{const r=${record};if(r instanceof HTMLDetailsElement)r.open=true})()`);
    const choose = `(${record})?.querySelector('[data-pc-select]')`;
    if (await browser.evaluate<boolean>(`!!${choose}`)) {
      await browser.click(choose);
      await browser.wait('globalThis.__molisPluginPending===0&&!document.querySelector("[data-pc-pending]")');
    }
  }
  // Visible text is compared with whitespace collapsed: line breaks between a record's parts are layout, not content.
  if (['expect', 'expectOrder', 'expectAbsent'].includes(step.action)) await browser.evaluate(unfold(root));
  if (step.action === 'expect') await browser.wait(`${flat(root)}.includes(${literal(collapse(step.text))})||${oneRecord(root, step.text)}`);
  else if (step.action === 'expectOrder') await browser.wait(`(()=>{const t=${flat(root)};let at=-1;for(const part of ${literal(step.texts.map(collapse))}){const next=t.indexOf(part,at+1);if(next<0)return false;at=next;}return true;})()`);
  else if (step.action === 'expectAbsent') { await browser.wait('globalThis.__molisPluginPending===0&&!document.querySelector("[data-pc-pending]")'); const present = await browser.evaluate<boolean>(`${flat(root)}.includes(${literal(collapse(step.text))})||${oneRecord(root, step.text)}`); if (present) throw new Error('验收不应显示：' + step.text); }
  else if (step.action === 'expectValue') {
    const value = await browser.evaluate(`(()=>{const el=[...(${root})?.querySelectorAll('[data-field]')??[]].find(el=>el.name===${literal(step.field)});return el?.type==='checkbox'?el.checked:el?.value})()`);
    if (value !== step.value) throw new Error('字段值不符合预期：' + step.field);
  }
}

class BuilderBrowser {
  private sequence = 0;
  private session = '';
  private closed = false;
  private transportFailure?: Error;
  get unavailable() {
    return this.transportFailure
      ?? (this.socket.readyState !== WebSocket.OPEN ? new Error('验收浏览器连接已关闭')
        : this.child.exitCode !== null || this.child.signalCode !== null ? new Error('验收浏览器进程已退出') : undefined);
  }
  private readonly contexts = new Map<string, { id: number; session: string }>();
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  private constructor(private readonly child: ChildProcess, private readonly socket: WebSocket, private readonly directory: string, private readonly signal: AbortSignal) {
    socket.on('message', raw => {
      const result = JSON.parse(String(raw));
      if (result.method === 'Runtime.executionContextCreated' && result.params.context.auxData?.isDefault) {
        this.contexts.set(result.params.context.auxData.frameId, { id: result.params.context.id, session: result.sessionId });
      }
      if (result.method === 'Runtime.executionContextsCleared') for (const [frame, context] of this.contexts) if (context.session === result.sessionId) this.contexts.delete(frame);
      if (result.method === 'Target.attachedToTarget' && result.params.targetInfo.type === 'iframe') void this.command('Runtime.enable', {}, result.params.sessionId).catch(() => { /* Navigation may replace a frame before attachment. */ });
      if (!result.id) return;
      const pending = this.pending.get(result.id); if (!pending) return;
      this.pending.delete(result.id); clearTimeout(pending.timer);
      if (result.error) pending.reject(new Error(result.error.message || '浏览器命令失败')); else pending.resolve(result.result);
    });
    const unavailable = (error: Error) => { this.transportFailure ??= error; this.rejectPending(error); };
    socket.on('close', () => unavailable(new Error('验收浏览器连接已关闭')));
    socket.on('error', unavailable);
    child.once('exit', () => unavailable(new Error('验收浏览器进程已退出')));
    signal.addEventListener('abort', this.abort, { once: true });
  }
  private abort = () => { void this.close(); };
  private rejectPending(error: Error) { for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); } this.pending.clear(); }
  static async open(signal: AbortSignal, executable?: string) {
    signal.throwIfAborted();
    const chrome = [executable, process.env.MOLIS_WORK_BUILDER_BROWSER].find((path): path is string => Boolean(path && existsSync(path))) ?? locateBrowser()?.path;
    if (!chrome) throw new Error('G7 需要本机 Chrome/Chromium，请安装后重试；尚未通过的界面不能发布');
    const directory = await mkdtemp(join(tmpdir(), 'molis-builder-browser-'));
    const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + directory, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let socket: WebSocket | undefined;
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let stderr = '';
        const cancel = () => { cleanup(); reject(new Error('界面验收已取消')); };
        const timer = setTimeout(() => { cleanup(); reject(new Error('验收浏览器启动超时')); }, 20_000);
        const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
        signal.addEventListener('abort', cancel, { once: true });
        child.once('error', error => { cleanup(); reject(error); }); child.once('exit', () => { cleanup(); reject(new Error('验收浏览器未能启动')); });
        child.stderr!.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-16_384); const found = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/.exec(stderr)?.[1]; if (found) { cleanup(); resolve(found); } });
      });
      trackHostChildEndpoint(url, child); signal.throwIfAborted(); socket = new WebSocket(url); await once(socket, 'open');
      const browser = new BuilderBrowser(child, socket, directory, signal);
      const target = await browser.command<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await browser.command<{ sessionId: string }>('Target.attachToTarget', { targetId: target.targetId, flatten: true }); browser.session = sessionId;
      await browser.command('Page.enable'); await browser.command('Runtime.enable');
      await browser.command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); return browser;
    } catch (error) { socket?.close(); child.kill('SIGKILL'); await rm(directory, { recursive: true, force: true }); throw error; }
  }
  command<T = unknown>(method: string, params: Record<string, unknown> = {}, session = this.session): Promise<T> {
    this.signal.throwIfAborted(); if (this.closed) throw new Error('浏览器已关闭');
    const unavailable = this.unavailable; if (unavailable) throw unavailable;
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('浏览器步骤超时：' + method)); }, 30_000);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer }); this.socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
  }
  private async pageContext() {
    const object = await this.command<{ result: { objectId?: string } }>('Runtime.evaluate', { expression: 'document.querySelector("iframe[data-plugin-frame]")' });
    if (!object.result.objectId) return undefined;
    try {
      const { node } = await this.command<{ node: { frameId?: string } }>('DOM.describeNode', { objectId: object.result.objectId });
      const context = node.frameId && this.contexts.get(node.frameId);
      if (!context) throw new Error('插件页面尚未打开');
      return context;
    } finally { await this.command('Runtime.releaseObject', { objectId: object.result.objectId }); }
  }
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const context = await this.pageContext();
    const result = await this.command<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description: string } } }>('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, ...(context ? { contextId: context.id } : {}),
    }, context?.session);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value;
  }
  async navigate(url: string) { const parsed = new URL(url); if (!isLoopbackHttpUrl(parsed)) throw new Error('界面验收只能打开宿主本机预览'); await this.command('Page.navigate', { url }); }
  async wait(expression: string) {
    const deadline = Date.now() + 20_000; let failure: unknown;
    while (Date.now() < deadline) {
      try { if (await this.evaluate(expression)) return; } catch (error) { const unavailable = this.unavailable; if (unavailable) throw unavailable; failure = error; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('验收等待超时', { cause: failure });
  }
  async click(expression: string) {
    await this.wait(`!!(${expression})`);
    const point = await this.evaluate<{ x: number; y: number }>(`(async()=>{(${expression}).scrollIntoView({block:'center',behavior:'instant'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const el=${expression};if(!el)throw Error('验收目标已变化');if(el.disabled)throw Error('验收操作不可用');const b=el.getBoundingClientRect();if(!b.width||!b.height)throw Error('验收目标不可见');if(!el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))throw Error('验收操作被遮挡');return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
    await this.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }); await this.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  }
  async fill(expression: string, value: string) {
    // The catalog's select hides the native element behind its own menu; its value is set directly.
    const select = await this.evaluate<boolean>(`(${expression})?.tagName==='SELECT'`);
    if (!select) await this.click(expression);
    if (select) { await this.evaluate(`(()=>{const el=${expression};const v=${literal(value)};el.value=[...el.options].some(o=>o.value===v)?v:[...el.options].find(o=>o.textContent===v)?.value??v;el.dispatchEvent(new Event('change',{bubbles:true}));})()`); return; }
    await this.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 4, commands: ['selectAll'] });
    await this.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 0 }); await this.command('Input.insertText', { text: value });
  }
  async close() {
    if (this.closed) return; this.closed = true; this.signal.removeEventListener('abort', this.abort); this.rejectPending(new Error('界面验收已结束')); this.socket.close();
    if (this.child.exitCode === null && this.child.signalCode === null) { const closed = once(this.child, 'close'); this.child.kill('SIGTERM'); const timer = setTimeout(() => this.child.kill('SIGKILL'), 2000); await closed; clearTimeout(timer); }
    await rm(this.directory, { recursive: true, force: true });
  }
}
