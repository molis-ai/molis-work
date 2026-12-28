// Exercise the same rendered phone-login path in the account contract and account-switch suites.
import assert from "node:assert/strict";

export async function expectNoAccountCookie(page, origin) {
  const { cookies } = await page.command("Network.getCookies", { urls: [origin] });
  assert.equal(cookies.some(cookie => cookie.name === "molis-work-session"), false, "the anonymous entry has no account session");
}

export async function submitPhoneNumber(page, nationalNumber) {
  // A code challenge hides the active method. Go back to that number instead of clicking an invisible tab.
  if (await page.evaluate("Boolean(document.querySelector('.account-form input[name=code]'))")) {
    await page.click(".account-form .account-back");
  }
  await page.wait("document.querySelector('.account-form button[type=submit]')?.disabled === false");
  if (!await page.evaluate("Boolean(document.querySelector('.account-form input[type=tel]'))")) {
    await page.wait(`(() => {
      const text = globalThis.t.text("workbench.account.sign-in-with-phone-code");
      const mode = [...document.querySelectorAll('.account-dialog .account-modes button')]
        .find(button => button.textContent === text && !button.disabled && button.checkVisibility());
      if (!mode) return false;
      mode.setAttribute('data-test-phone-login', '');
      return true;
    })()`);
    await page.click('.account-dialog [data-test-phone-login]');
  }
  await page.fill('.account-form input[type=tel][name=address]', nationalNumber);
  const policy = '.account-form input[type=checkbox][required]';
  if (!await page.evaluate(`document.querySelector('${policy}').checked`)) await page.click(policy);
  await page.click('.account-form button[type=submit]');
}

export async function requestPhoneChallenge(page, nationalNumber) {
  await submitPhoneNumber(page, nationalNumber);
  await page.wait("Boolean(document.querySelector('.account-form input[name=code]'))");
}
