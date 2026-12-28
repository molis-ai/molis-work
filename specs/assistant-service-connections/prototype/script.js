const byId = id => document.getElementById(id);
let state;
let disabledFrom;
let taskStopped;
let completed;
let resultSaved;
let notice;

const descriptions = {
  waiting: '请用 Alpha 团队的工作账号登录，允许读取项目资料。',
  ready: '团队知识库已连接，可以读取 Alpha 项目资料。',
  permission: 'Coding 已连接团队知识库。要让助理读取 Alpha 项目资料，还需要你的许可。',
  failed: '知识库暂时无法连接。账号授权仍然有效，本次没有读取或保存资料。',
  cancelled: '本次接入已取消。即使稍后收到授权结果，也不会建立连接。',
  disabled: '连接已停用。重新启用前，所有使用此连接的任务都无法读取资料。',
  removed: '已移除本机连接，已保存的文档不受影响。要撤销账号授权，请前往知识库的授权设置。',
  completed: '已读取《Alpha 发布规范》。',
};
const status = {
  waiting: ['等待授权', ''], ready: ['已连接', 'ready'], permission: ['待授权给助理', ''],
  failed: ['连接失败', 'failed'], cancelled: ['接入已取消', ''], disabled: ['已停用', ''], removed: ['已移除', ''], completed: ['已读取', 'ready'],
};
function button(label, action, primary = false) { return `<button data-action="${action}" class="${primary ? 'primary' : 'quiet'}">${label}</button>`; }
function hasAccount() { return !['waiting', 'cancelled', 'removed'].includes(state); }
function render() {
  const [label, tone] = status[state];
  let actions = '';
  if (state === 'waiting') actions = button('登录并授权', 'authorize', true) + button('取消接入', 'cancel') + (taskStopped ? '' : button('停止任务，继续接入', 'stop'));
  if (state === 'ready') actions = button(taskStopped ? '继续这项任务' : '读取上线要求', 'run', true);
  if (state === 'permission') actions = button('允许助理读取此项目', 'permit', true) + button('暂不允许', 'decline');
  if (state === 'failed') actions = button('重新检查连接', 'retry', true) + button('查看连接详情', 'details');
  if (state === 'cancelled' || state === 'removed') actions = button('重新发起接入', 'reconnect', true);
  if (state === 'disabled') actions = button('重新启用', 'enable', true);
  if (state === 'completed') actions = button('查看连接详情', 'details');
  const next = taskStopped ? '任务已停止。完成授权后，需手动继续任务才会读取资料。'
    : state === 'waiting' && !completed ? '关闭授权页后可以再打开。授权完成后，助理会按下方的任务要求继续。'
    : '这是交互演示，不会连接真实服务。';
  byId('reply').innerHTML = `<p class="reply-copy">${descriptions[state]}</p>
    <section class="connection" aria-label="知识库连接状态"><div class="connection-heading"><span class="service-mark" aria-hidden="true">知</span><div class="connection-title"><strong>团队知识库</strong><small>Alpha 团队 · 工作账号 · 仅 Alpha 项目</small></div><span class="status ${tone}">${label}</span></div>
    <p class="connection-meta">请求范围：检索和读取项目资料。</p></section>
    ${notice ? `<p class="secondary">${notice}</p>` : ''}
    ${state === 'completed' ? `<div class="result"><strong>Alpha 上线要求</strong><p>周四 10:00–12:00 发布。先完成权限复核，再发送客户通知。</p><small>来源：团队知识库 / Alpha 发布规范（演示资料）</small><p class="note">${resultSaved ? '已保存到 Pages 的「上线准备」演示文档。' : '本次只读取了资料，未写入文档。'}</p></div>` : ''}
    <div class="actions">${actions}</div><p class="note">${next}</p>`;
}
function reset() {
  const scenario = byId('scenario').value;
  state = { new: 'waiting', reuse: 'ready', permission: 'permission', failure: 'failed' }[scenario];
  completed = false; resultSaved = false; taskStopped = false;
  notice = scenario === 'reuse' ? '沿用 Coding 的连接，无需重新登录。' : '';
  byId('instruction').value = 'save'; byId('saved-result').hidden = true; byId('assistant').hidden = false;
  render();
}
function run() {
  if (state !== 'ready') return;
  taskStopped = false; completed = true; state = 'completed'; notice = '';
  resultSaved = byId('instruction').value === 'save';
  if (resultSaved) byId('saved-result').hidden = false;
  render();
}
function details() {
  const connected = hasAccount();
  const available = connected && state !== 'disabled' && state !== 'failed';
  const permission = state === 'permission' || (state === 'disabled' && disabledFrom === 'permission');
  const authorization = state === 'removed' ? '请在服务端确认' : connected ? '允许读取资料' : '未完成';
  const actions = connected ? (state === 'disabled' ? button('重新启用', 'enable', true) : button('停用连接', 'disable')) + button('移除连接', 'remove') : '';
  byId('connection-details').innerHTML = `<p>团队知识库 · Alpha 团队工作账号</p>
    <div class="state-grid">
      <div><span>连接</span><span>${available ? '已连接' : status[state][0]}</span></div>
      <div><span>账号授权</span><span>${authorization}</span></div>
      <div><span>助理使用权限</span><span>${!connected ? '无可用连接' : permission ? '尚未授予' : '仅 Alpha 项目'}</span></div>
      <div><span>助理可执行的操作</span><span>${available && !permission ? '检索、读取' : '暂不可用'}</span></div>
      <div><span>本次任务</span><span>${completed ? '已读取资料' : taskStopped ? '已停止' : '尚未读取'}</span></div>
    </div><div class="actions">${actions}</div><p class="note">此处显示的是演示状态。</p>`;
  if (!byId('details').open) byId('details').showModal();
}
function act(action) {
  if (action === 'authorize') byId('authorization').showModal();
  if (action === 'cancel') { state = 'cancelled'; notice = ''; render(); }
  if (action === 'stop') { taskStopped = true; notice = ''; render(); }
  if (action === 'run') run();
  if (action === 'permit') { state = 'ready'; notice = '助理现在可以读取 Alpha 项目的资料。Coding 的权限不变。'; render(); }
  if (action === 'decline') { notice = '未授予助理读取权限。Coding 仍可使用原连接。'; render(); }
  if (action === 'retry' && state === 'failed') { state = 'ready'; notice = '连接检查通过。'; render(); }
  if (action === 'disable' && hasAccount() && state !== 'disabled') { disabledFrom = state; state = 'disabled'; notice = ''; byId('details').close(); render(); }
  if (action === 'enable' && state === 'disabled') { state = disabledFrom; byId('details').close(); render(); }
  if (action === 'remove' && hasAccount()) { state = 'removed'; notice = ''; byId('details').close(); render(); }
  if (action === 'details') details();
  if (action === 'reconnect') { state = 'waiting'; notice = ''; render(); }
}
document.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action) act(action);
});
byId('authorization').addEventListener('close', () => {
  const result = byId('authorization').returnValue;
  if (state !== 'waiting') return;
  if (result === 'cancel') { state = 'cancelled'; notice = ''; }
  else if (result === 'authorize') { state = 'ready'; notice = ''; if (!taskStopped && !completed) { run(); return; } }
  else notice = '授权页已关闭。需要时可重新打开。';
  render();
});
byId('instruction').addEventListener('change', () => { notice = completed ? '要求已更新。已完成的操作不会撤回。' : '要求已更新。下次读取时按新要求处理。'; render(); });
byId('scenario').addEventListener('change', reset);
byId('restart').addEventListener('click', reset);
byId('collapse').addEventListener('click', () => { byId('assistant').hidden = true; });
byId('reopen').addEventListener('click', () => { byId('assistant').hidden = false; });
byId('home-view').addEventListener('click', () => { byId('assistant').hidden = true; });
byId('connections-view').addEventListener('click', details);
byId('close-details').addEventListener('click', () => byId('details').close());
byId('show-guide').addEventListener('click', () => byId('guide').showModal());
byId('close-guide').addEventListener('click', () => byId('guide').close());
reset();
