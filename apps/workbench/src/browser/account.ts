import { openAccountManagement } from "./account-management.js";
import { openAccountTenants } from "./account-tenants.js";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { AccountView, LoginCapabilities } from "@molis-ai/molis-work-contracts/services/account";

const uiText = globalThis.t;
interface AuthReply { verificationId: string; handle: string; nextStep: string; challengeHandle: string; retryAfterSeconds: number; account?: AccountView; remoteRevocation?: string; status?: string; browserStartUrl?: string }
;(() => {
  const readText = uiText.text;
  const loginNonce=new URL(location.href).searchParams.get('accountLogin');
  const directEntry=!!loginNonce&&new URL(location.href).searchParams.get('accountEntry')==='1';
  const request = <T = AuthReply>(path: string, body?: unknown, headers?: Record<string, string>, method?: "PATCH") => globalThis.molisWorkRequest('/api/account' + path, { control: true, ...(method ? { method } : {}), ...(body === undefined ? {} : { body }), ...((headers||loginNonce)?{headers:{...headers,...(loginNonce?{'X-Molis-Account-Login':loginNonce}:{})}}:{}) }).then(reply => (reply as { data: T }).data);
  let opened: HTMLDialogElement | null = null;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const el = document.createElement(tag); if(text) el.textContent = text; if(cls) el.className = cls; return el; };
  document.addEventListener('click', event => {
    const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-unified-account-link]') : null;
    if(!trigger) return;
    event.preventDefault(); if(opened) { opened.focus(); return; }
    const dialog = node('dialog', '', 'mw-dialog account-dialog'); opened = dialog;
    dialog.setAttribute('aria-labelledby','account-title');
    const head = node('h2', readText('workbench.account.molis-account')); head.id = 'account-title';
    const close = node('button', readText('common.control.close'), 'mw-btn mw-btn--ghost'); close.hidden=directEntry; if(directEntry)dialog.addEventListener('cancel',event=>event.preventDefault()); close.type = 'button'; close.onclick = () => dialog.close();
    const modes = node('div', '', 'account-modes mw-toggle-group'), form = node('form', '', 'account-form'), message = node('p', '', 'account-message');
    message.setAttribute('role','status'); message.setAttribute('aria-live','polite');
    const social = node('div', '', 'account-social');
    const help=node('details','','mw-disclosure');help.hidden=true;
    const helpSummary = node('summary', readText('workbench.account.cant-use-sign-methods'));
    const helpLines = [
      node('p', readText('workbench.account.if-method-still-works-sign-verify-identity-profile')),
      node('p', readText('workbench.account.if-all-methods-lost-recover-original-method-through')),
      node('p', readText('workbench.account.molis-does-not-currently-offer-manual-account-recovery')),
    ];
    help.append(helpSummary, ...helpLines);
    dialog.append(head,close,modes,form,message,social,help); document.body.append(dialog); dialog.showModal();
    let mode = 'login', transaction: AuthReply | null = null, challenge: string | null = null, address = '', busy = false, generation = 0, retryAt = 0, timer: ReturnType<typeof setInterval> | undefined;
    let disposeManagement: (() => void) | undefined;
    let shownAccount: Extract<AccountView, {state: "AUTHENTICATED" | "OFFLINE_CACHED"}> | null = null;
    let methods: LoginCapabilities["methods"] | null = null;
    let providerTimer: ReturnType<typeof setTimeout> | undefined, providerWindow: Window | null = null;
    const buttons: [HTMLButtonElement, string, () => string][] = [];
    const socialButtons: [HTMLButtonElement, () => string][] = [];
    const cancel = () => { clearTimeout(providerTimer); providerWindow?.close(); providerWindow=null; const old = transaction; transaction = null; challenge = null; generation++; if(old) void request('/auth/transactions/'+old.handle+'/cancel',{}).catch(() => { /* Local page is already closed; Host expiry also fences abandoned attempts. */ }); };
    const field = (label: string,name: string,type: string,autocomplete: string) => { const wrap=node('label', '', 'mw-field'); wrap.append(node('span',readText(label))); const input=node('input','','mw-input'); input.name=name; input.type=type; input.setAttribute("autocomplete",autocomplete); input.required=true; if(type==='password') { input.minLength=mode==='login'?1:12; input.maxLength=128; } if(name==='code') { input.pattern='[0-9]{6}'; input.maxLength=6; input.inputMode='numeric'; } if(name==='address') { input.maxLength=mode==='phone'?11:254; if(mode==='phone') { input.pattern='1[3-9][0-9]{9}'; input.inputMode='tel'; } } wrap.append(input);form.append(wrap);return input; };
    const button = (text: string, action: () => void | Promise<void>, parent: HTMLElement = form) => { const b=node('button',readText(text),'mw-btn mw-btn--secondary'); b.type='button'; b.onclick=action;parent.append(b);return b; };
    function draw() {
      clearInterval(timer);form.replaceChildren();
      if (!methods) return;
      buttons.forEach(([b,m])=>{b.disabled=busy;b.setAttribute('aria-pressed',String(m===mode));});
      if(mode==='provider') { form.append(node('p',readText("workbench.account.complete-authorization-browser-view-updates-automatically"))); button("workbench.account.cancel-sign",()=>{cancel();mode='login';draw();});return; }
      if(challenge) { form.append(node('p',readText(mode==='reset'?'workbench.account.reset-recipient':'workbench.account.code-recipient',{address:mode==='phone'?address.replace(/^(\+86)(\d{3})\d{4}(\d{4})$/, '$1 $2****$3'):address}),'mw-muted')); field("workbench.account.six-digit-code",'code','text','one-time-code'); const resend=button("workbench.account.resend-code",()=>perform(async()=>{if(mode==='phone'||mode==='signup'){await sendCode(generation);}else{await request('/auth/transactions/'+transaction!.handle+'/resend',{});retryAt=Date.now()+60000;}})); resend.dataset.resend=''; const tick=()=>{resend.disabled=busy||Date.now()<retryAt;resend.textContent=readText("workbench.account.resend-code")+(Date.now()<retryAt?' ('+Math.ceil((retryAt-Date.now())/1000)+')':'');};timer=setInterval(tick,1000);tick(); }
      else if(mode==='reset-ready') { field("workbench.account.new-password-least-12-characters",'password','password','new-password');field("workbench.account.confirm-new-password",'confirm','password','new-password'); }
      else { field(mode==='phone'?"workbench.account.china-mainland-phone-number-86":mode==='login'?"workbench.account.email-or-phone":"workbench.account.email",'address',mode==='phone'?'tel':mode==='login'?'text':'email',mode==='phone'?'tel-national':mode==='login'?'username':'email');if(mode==='login') field("workbench.account.password",'password','password','current-password'); }
      if(!challenge&&(mode==='phone'||mode==='signup')) {
        form.append(node('p',readText('workbench.account.unregistered-phone-number-creates-account-after-verification'),'mw-muted'));
        const consent=node('label'),check=node('input');check.type='checkbox';check.required=true;
        const policy=node('a',readText('workbench.account.privacy-policy'));policy.href='https://molis.ai/privacy';policy.target='_blank';policy.rel='noopener noreferrer';
        consent.append(check,document.createTextNode(readText('workbench.account.privacy-consent')),policy);form.append(consent);
      }
      if(mode==='login'&&methods.includes('EMAIL_CODE'))button('workbench.account.recover-password',()=>switchMode('reset')).className='mw-btn mw-btn--link account-back';
      else if(challenge||mode==='reset'||mode==='reset-ready')button('workbench.account.back-to-login',()=>switchMode('login')).className='mw-btn mw-btn--link account-back';
      const submit=node('button',readText(challenge?"workbench.account.verify-continue":mode==='reset-ready'?"workbench.account.reset-password":mode==='login'?"workbench.account.sign":"workbench.account.send-code"),'mw-btn mw-btn--primary');submit.type='submit';submit.disabled=busy;form.append(submit);

      form.querySelector('input')?.focus();
    }
    const fail = (error: unknown) => { const failure = error as {code?: string; body?: {details?: {authCode?: string;retryAfterSeconds?: number}}}; const code=failure.body?.details?.authCode || failure.code; const wait=failure.body?.details?.retryAfterSeconds; const texts: Record<string, string>={INVALID_CREDENTIALS:readText("workbench.account.email-password-code-incorrect-please-try-again"),CHALLENGE_EXPIRED:readText("workbench.account.code-has-expired-request-new-code"),TRANSACTION_EXPIRED:readText("workbench.account.verification-expired-please-start-again"),RATE_LIMITED:readText("workbench.account.too-many-attempts-please-try-again-later"),IDENTITY_IN_USE:readText("workbench.account.sign-method-belongs-another-account"),LAST_LOGIN_METHOD:readText("workbench.account.keep-least-one-usable-sign-method-link-another"),VERSION_CONFLICT:readText("workbench.account.account-state-changed-go-back-reload-before-continuing"),SESSION_EXPIRED:readText("workbench.account.session-expired-please-sign-again"),REAUTH_REQUIRED:readText("workbench.account.verify-current-account-again"),FORBIDDEN:readText("workbench.account.do-not-have-permission-refresh-account-status"),TENANT_DISABLED:readText("workbench.account.tenant-disabled-contact-platform-administrator"),OWNER_TRANSFER_REQUIRED:readText("workbench.account.complete-ownership-transfer-before-leaving"),NOT_FOUND:readText("workbench.account.record-unavailable-refresh-try-again"),CAPACITY_CONFLICT:readText("workbench.account.capacity-changed-release-excess-assignments-refresh"),SUBSCRIPTION_INACTIVE:readText("workbench.account.inactive-subscription-cannot-assign-reassign-seats"),'account.invalid_configuration':readText("workbench.account.account-service-not-configured-local-features-remain-available")};message.textContent=texts[code || ""]||(code==='account.forbidden'&&failure instanceof Error&&failure.message)||readText("workbench.account.unable-complete-step-try-again-start-over");if(wait) { retryAt=Date.now()+wait*1000;message.textContent+=' '+Math.ceil(wait)+'s'; } };
    async function perform(run: () => Promise<void>) {if(busy)return;busy=true;message.textContent='';form.setAttribute('aria-busy','true');dialog.querySelectorAll<HTMLButtonElement>('button').forEach(b=>{if(b!==close)b.disabled=true;});try {await run();}catch(error){if(dialog.open)fail(error);}finally{busy=false;form.removeAttribute('aria-busy');if(dialog.open){buttons.forEach(([b])=>b.disabled=false);dialog.querySelectorAll<HTMLButtonElement>('button').forEach(b=>{b.disabled=b.hasAttribute('data-resend')&&Date.now()<retryAt;});}}}
    function showAccount(account: Extract<AccountView, {state: "AUTHENTICATED" | "OFFLINE_CACHED"}>) {
      shownAccount = account;
      disposeManagement?.();disposeManagement=undefined;form.onsubmit=e=>e.preventDefault();
      transaction=null;challenge=null;clearInterval(timer);modes.replaceChildren();social.replaceChildren();form.replaceChildren();
      if(loginNonce && account.state==='AUTHENTICATED') {
        dialog.close();
        if(directEntry){location.replace(document.body.dataset.nativeDesktop==='true'?'/?desktop=1':'/');return;}
        const status=node('main',readText('workbench.account.opening-workbench'),'arrival-stage');status.setAttribute('role','status');status.dataset.accountLoginComplete='';
        document.body.replaceChildren(status);
        if(typeof BroadcastChannel==='function'){const channel=new BroadcastChannel('molis-work-account');channel.postMessage({login:loginNonce});channel.close();}
        setTimeout(()=>{status.textContent=readText('workbench.account.close-sign-in-window');},5000);
        return;
      }
      help.hidden=false;
      form.append(node('p',account.user?.displayName||readText('workbench.account.signed')));
      if(account.state==='AUTHENTICATED') {
        const ui={form,dialog,message,readText,node,field,button,request,perform}, back=async()=>{const view=await request<AccountView>('/session');if(dialog.open&&(view.state==='AUTHENTICATED'||view.state==='OFFLINE_CACHED'))showAccount(view);};
        if(!loginNonce){button('workbench.account.profile-security',()=>{disposeManagement=openAccountManagement(ui,account.user,back);});
        button('workbench.account.personal-tenant-spaces',()=>{disposeManagement=openAccountTenants(ui,account,back);});}
      }
      if(account.state==='OFFLINE_CACHED')message.textContent=readText('workbench.account.offline-account-status-cannot-be-confirmed');
      for(const [scope,label] of (loginNonce?[]:[['CURRENT_LOGIN','workbench.account.sign-out'],['ALL_MOLIS_PRODUCTS','workbench.account.sign-out-on-all-products-and-devices']])) {
        const exit=button(label!,()=>dialog.close());exit.dataset.personalAction='logout';exit.dataset.accountLogoutScope=scope;
      }
      document.querySelectorAll('[data-unified-account-name]').forEach(el=>el.textContent=account.user?.displayName||readText('workbench.account.signed'));
    }
    async function sendCode(own: number) {
      const sent=await request('/auth/verification-codes',{purpose:'LOGIN',channel:mode==='phone'?'SMS':'EMAIL',address});
      if(own!==generation){void request('/auth/transactions/'+sent.verificationId+'/cancel',{}).catch(()=>{/* A closed attempt also expires on the Host. */});return false;}transaction={...sent,handle:sent.verificationId};
      challenge=sent.verificationId;retryAt=Date.now()+sent.retryAfterSeconds*1000;return true;
    }
    const submitStep = (body: unknown) => request('/auth/transactions/'+transaction!.handle+'/submit',body);
    async function startProvider(provider: string) {
      const external=(globalThis as typeof globalThis & { molisWorkOpenExternalUrl?: (url: string) => Promise<void> }).molisWorkOpenExternalUrl;
      if(busy)return;cancel();const own=generation;
      const popup=external?null:window.open('about:blank','_blank');if(popup)popup.opener=null;
      if(!external&&!popup){message.textContent=readText("workbench.account.allow-sign-window-open-try-again");return;}
      providerWindow=popup;
      await perform(async()=>{try {
        transaction=await request('/auth/transactions',{purpose:'LOGIN',method:provider});if(own!==generation){cancel();return;}
        const result=await request('/auth/transactions/'+transaction!.handle+'/submit',{step:'START_PROVIDER'});
        if(own!==generation){cancel();return;}if(!result.browserStartUrl)throw Error('Provider URL missing');
        if(external)await external(result.browserStartUrl);else popup!.location.replace(result.browserStartUrl);
        mode='provider';draw();
        const poll=async()=>{if(own!==generation||!dialog.open)return;try {
          const status=await request('/auth/transactions/'+transaction!.handle);
          if(own!==generation)return;
          if(status.status==='CONSUMED'){const account=await request<AccountView>('/session');if(own!==generation)return;if(account.state!=='AUTHENTICATED')throw Error('Session missing');showAccount(account);providerWindow?.close();providerWindow=null;return;}
          if(['CANCELLED','EXPIRED'].includes(status.status||'')||popup?.closed){cancel();mode='login';draw();message.textContent=readText("workbench.account.sign-was-not-completed-please-start-again");return;}
          providerTimer=setTimeout(()=>void poll(),1000);
        }catch(error){if(own===generation){cancel();mode='login';draw();fail(error);}}};
        providerTimer=setTimeout(()=>void poll(),750);
      }catch(error){cancel();mode='login';draw();throw error;}});
    }

    async function finish() { let result=await submitStep({step:'COMPLETE'});if(result.account)showAccount(result.account as Extract<AccountView, {state: "AUTHENTICATED" | "OFFLINE_CACHED"}>);else {mode='reset-ready';draw();} }
    form.onsubmit = (event: SubmitEvent) => {event.preventDefault();const values=new FormData(form), own=generation;void perform(async()=>{
      const password=String(values.get('password')||'');
      if(values.has('confirm')&&password!==values.get('confirm')) {message.textContent=readText("workbench.account.passwords-do-not-match");return;}
      if(mode==='reset-ready') {await request('/password/reset',{resetHandle:transaction!.handle,newPassword:password});transaction=null;mode='login';draw();message.textContent=readText("workbench.account.password-reset-please-sign-again");return;}
      if(['login','phone','signup'].includes(mode)) {
        if(!challenge){address=String(values.get('address')||'').trim();if(/^1[3-9][0-9]{9}$/.test(address))address='+86'+address;}
        if(challenge||mode==='login'){
          const result=await request(challenge?'/auth/login/code':'/auth/login/password',challenge?{verificationId:challenge,code:String(values.get('code')||'')}:{identifier:address,password});
          if(own===generation&&result.account)showAccount(result.account as Extract<AccountView,{state:"AUTHENTICATED"|"OFFLINE_CACHED"}>);
        }else if(await sendCode(own))draw();
        return;
      }
      if(mode!=='reset')return;
      if(!transaction) {transaction=await request('/auth/transactions',{purpose:'PASSWORD_RESET',method:'EMAIL_CODE'});if(own!==generation){cancel();return;}}
      if(challenge) {transaction=await submitStep({step:'VERIFY_CHALLENGE',challengeHandle:challenge,credential:String(values.get('code')||'')});if(own!==generation)return;challenge=null;await finish();return;}
      address=String(values.get('address')||'').trim();
      const result=await submitStep({step:'REQUEST_CHALLENGE',address});if(own!==generation)return;challenge=result.challengeHandle;retryAt=Date.now()+result.retryAfterSeconds*1000;draw();
    });};
    function switchMode(next: string) { cancel(); mode=next; address='';retryAt=0;message.textContent='';draw(); }
    for (const [next, key, label] of [
      ['login', 'workbench.account.sign-in-with-email', () => readText('workbench.account.sign-in-with-email')],
      ['signup', 'workbench.account.sign-up-with-email', () => readText('workbench.account.sign-up-with-email')],
      ['phone', 'workbench.account.sign-in-with-phone-code', () => readText('workbench.account.sign-in-with-phone-code')],
    ] as const) {
      const modeButton = button(key, () => switchMode(next), modes);
      modeButton.className = 'mw-toggle';
      buttons.push([modeButton, next, label]);
      modeButton.hidden = true;
    }
    for (const [provider, key, label] of [
      ['GOOGLE', 'workbench.account.sign-in-with-google', () => readText('workbench.account.sign-in-with-google')],
      ['GITHUB', 'workbench.account.sign-in-with-github', () => readText('workbench.account.sign-in-with-github')],
    ] as const) {
      const b = button(key, () => startProvider(provider), social);
      b.dataset.method = provider;
      b.hidden = true;
      socialButtons.push([b, label]);
    }
    const onLanguageChanged = () => {
      if (!dialog.open) return;
      head.textContent = readText('workbench.account.molis-account');
      close.textContent = readText('common.control.close');
      helpSummary.textContent = readText('workbench.account.cant-use-sign-methods');
      helpLines[0]!.textContent = readText('workbench.account.if-method-still-works-sign-verify-identity-profile');
      helpLines[1]!.textContent = readText('workbench.account.if-all-methods-lost-recover-original-method-through');
      helpLines[2]!.textContent = readText('workbench.account.molis-does-not-currently-offer-manual-account-recovery');
      for (const [b, , label] of buttons) b.textContent = label();
      for (const [b, label] of socialButtons) b.textContent = label();
      if (shownAccount) {
        if (!disposeManagement) showAccount(shownAccount);
        return;
      }
      if (!methods) return;
      const saved = new Map([...form.querySelectorAll<HTMLInputElement>('input[name]')].map(input => [input.name, input.value]));
      const consentChecked = form.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked;
      draw();
      for (const input of form.querySelectorAll<HTMLInputElement>('input[name]')) {
        const value = saved.get(input.name);
        if (value !== undefined) input.value = value;
      }
      const nextCheck = form.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (nextCheck && consentChecked) nextCheck.checked = true;
    };
    document.addEventListener('molis-work:language-changed', onLanguageChanged);
    dialog.addEventListener('close', () => {
      document.removeEventListener('molis-work:language-changed', onLanguageChanged);
      disposeManagement?.();cancel();clearInterval(timer);form.reset();dialog.remove();opened=null;const back=trigger.closest('details:not([open])')?.querySelector<HTMLElement>(':scope > summary') || trigger;
      // Opened from the account menu, which has closed: the focus goes back to the avatar that opened that menu.
      (back.checkVisibility() ? back : [...document.querySelectorAll<HTMLElement>('[data-account-link]')].find(link => link.checkVisibility()) ?? back).focus();
    });
    draw();void perform(async()=>{const account=await request<AccountView>('/session');if(!dialog.open)return;if(account.state==='AUTHENTICATED'||account.state==='OFFLINE_CACHED'){showAccount(account);if(!loginNonce&&account.state==='AUTHENTICATED'&&document.visibilityState==='visible')await request('/activity',{eventId:crypto.randomUUID(),kind:'OPEN'});}else {methods=(await request<LoginCapabilities>('/auth/capabilities')).methods;if(!dialog.open)return;buttons.forEach(([b,m])=>b.hidden=!(methods as readonly string[]).includes(({login:'ACCOUNT_PASSWORD',signup:'EMAIL_CODE',phone:'PHONE_OTP'} as Record<string,string>)[m]!));social.querySelectorAll<HTMLElement>('[data-method]').forEach(b=>b.hidden=!(methods as readonly string[]).includes(b.dataset.method!));draw();if(account.state==='EXPIRED')message.textContent=readText('workbench.account.session-expired-please-sign-again');}});
  });
  if(loginNonce)document.querySelector<HTMLElement>('[data-unified-account-link]')?.click();
})();
