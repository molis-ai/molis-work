import { releaseApplication } from "../release-profile.js";
/**
 * Which apps the Assistant may look at and act in (specs/slimming-and-unified-permissions C-07):
 *
 * - forbidden: not even looked at — System Settings, Keychain Access, password managers, payment and banking apps,
 *   system authorization dialogs, loginwindow, and Molis Work itself (by bundle id and real OS PID). The person may
 *   add apps, never take built-in ones away.
 * - ask: every other app (including terminals, IDEs, browsers and ordinary apps); each step asks unless allowed.
 *
 * Matching is by bundle id first; names are a fallback that only ever makes an app stricter.
 */
export type AppTier = "forbidden" | "ask";

export interface AppIdentity { readonly bundle_id: string; readonly name: string }

export interface AppTierVerdict { readonly tier: AppTier; readonly reason: string; readonly built_in: boolean }

/** Molis Work's own desktop app and the helper: the Assistant must never reach its own approval cards. */
const MOLIS_BUNDLE_PREFIX = releaseApplication.identifier;

function parsePidList(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw.split(/[\s,;]+/u).map(part => Number(part.trim())).filter(pid => Number.isInteger(pid) && pid > 0);
}

/** Real OS PIDs belonging to Molis Work itself (this Host process plus any Desktop shell PIDs passed via environment). */
export function defaultSelfPids(): readonly number[] {
  return [...new Set([
    process.pid,
    ...parsePidList(process.env.MOLIS_WORK_DESKTOP_PID),
    ...parsePidList(process.env.MOLIS_WORK_SELF_PIDS),
  ])];
}

/** Whether `pid` is one of Molis Work's own OS processes (C-07 real OS PID self-window isolation). */
export function isSelfProcess(pid: number | undefined, selfPids: readonly number[] = defaultSelfPids()): boolean {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && selfPids.includes(pid);
}

/** Whether `app` is Molis Work's own desktop application or helper by bundle ID. */
export function isMolisApp(app: AppIdentity): boolean {
  return app.bundle_id === MOLIS_BUNDLE_PREFIX || app.bundle_id.startsWith(`${MOLIS_BUNDLE_PREFIX}.`);
}

const FORBIDDEN_IDS: Readonly<Record<string, string>> = {
  "com.apple.systempreferences": "系统设置",
  "com.apple.SystemSettings": "系统设置",
  "com.apple.keychainaccess": "钥匙串访问",
  "com.apple.Passwords": "密码",
  "com.apple.SecurityAgent": "系统授权对话框",
  "com.apple.loginwindow": "登录窗口",
  "com.apple.notificationcenterui": "通知中心",
  "com.1password.1password": "密码管理器",
  "com.agilebits.onepassword7": "密码管理器",
  "com.agilebits.onepassword-osx": "密码管理器",
  "com.agilebits.onepassword4": "密码管理器",
  "com.bitwarden.desktop": "密码管理器",
  "com.8bit.bitwarden": "密码管理器",
  "com.lastpass.LastPass": "密码管理器",
  "com.dashlane.dashlanephonefinal": "密码管理器",
  "org.keepassxc.keepassxc": "密码管理器",
  "com.keepassium.ios": "密码管理器",
  "in.sinew.Enpass-Desktop": "密码管理器",
  "com.callpod.keepermac": "密码管理器",
  "com.nordpass.macos.nordpass": "密码管理器",
  "me.proton.pass.electron": "密码管理器",
  "com.siber.roboform": "密码管理器",
  "com.markmcguill.strongbox.mac": "密码管理器",
  "com.alipay.iphoneclient": "支付应用",
  "com.paypal.PPClient": "支付应用",
  "com.cmbchina.MPBBank": "银行应用",
  "com.icbc.iphoneclient": "银行应用",
  "com.ccb.CCBMobileBank": "银行应用",
  "com.abchina.ebank": "银行应用",
  "com.boc.BOCMBCI": "银行应用",
  "com.unionpay.chsp": "支付应用",
};

// 词表：守 C-07（决定 90）；命中只会让助理不看不动，从不据此放行；含简体、繁体和日文写法；精确的应用 ID 见 FORBIDDEN_IDS。
const FORBIDDEN_NAME = /password|密码|1password|bitwarden|keepass|lastpass|dashlane|enpass|keeper|nordpass|proton pass|roboform|strongbox|keychain|钥匙串|\bbank\b|银行|\bpay\b|支付|钱包|wallet|alipay|paypal|unionpay|云闪付|证券|securities|broker|股票|基金|信用卡|robinhood|coinbase|binance|crypto|ledger live|trezor|富途|futu|老虎证券|雪球|同花顺|东方财富|銀行|証券|證券|密碼|パスワード|キーチェーン|鑰匙圈|錢包|ウォレット|クレジット|決済|paypay|雲閃付|暗号資産|coincheck|bitflyer|ビットフライヤー/iu;
const FORBIDDEN_ID = /bank|alipay|paypal|paypay|wallet|unionpay|securities|password|keychain/iu;

/**
 * The tier of one app. `userForbidden` are bundle ids the person added; they can only make an app forbidden.
 */
export function tierOf(app: AppIdentity, userForbidden: readonly string[] = []): AppTierVerdict {
  const id = app.bundle_id;
  if (isMolisApp(app)) {
    return { tier: "forbidden", reason: "Molis Work 自己的窗口：助理不能操作自己的确认卡", built_in: true };
  }
  const named = FORBIDDEN_IDS[id];
  if (named) return { tier: "forbidden", reason: `${named}：助理连看都不看`, built_in: true };
  if (FORBIDDEN_ID.test(id) || FORBIDDEN_NAME.test(app.name)) {
    return { tier: "forbidden", reason: "密码、支付或银行类应用：助理连看都不看", built_in: true };
  }
  if (userForbidden.includes(id)) return { tier: "forbidden", reason: "用户禁止助理查看或操作这个应用", built_in: false };
  return { tier: "ask", reason: "每一步先问用户", built_in: true };
}
