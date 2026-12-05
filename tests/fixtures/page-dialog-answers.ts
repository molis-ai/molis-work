/**
 * Page script that answers the page's own confirm dialogs (apps/workbench/src/browser/page-dialog.ts), in the top document and its
 * same-origin frames, with `window.pageConfirmAnswer(title, body, acceptLabel, dialog)` (the dialog element, so a caller can tell which document asked): true accepts, false cancels, a promise answers when it settles. A native
 * `confirm()` is left unstubbed, so a call that still reaches it blocks the test instead of passing silently.
 */
export const pageConfirmAnswerer = `(()=>{
  if(window.pageConfirmAnswerer)return;
  window.pageConfirmAnswerer=setInterval(()=>{
    const docs=[document];
    for(const frame of document.querySelectorAll('iframe')){try{if(frame.contentDocument)docs.push(frame.contentDocument);}catch{/* Opaque plugin frames have no dialogs of this page. */}}
    for(const doc of docs)for(const dialog of doc.querySelectorAll('dialog[data-page-dialog=confirm][open]:not([data-answered])')){
      dialog.dataset.answered='';
      Promise.resolve(window.pageConfirmAnswer?.(dialog.querySelector('h2').textContent,dialog.querySelector('.mw-form__body').textContent,dialog.querySelector('button[type=submit]').textContent,dialog)).then(yes=>dialog.querySelector(yes?'button[type=submit]':'button[type=button]').click());
    }
  },20);
})();`;
