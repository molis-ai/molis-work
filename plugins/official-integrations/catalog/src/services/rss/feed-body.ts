/**
 * Pure classification of HTTP feed bodies before/instead of RSS parse.
 * Distinguishes real empty feeds from WAF/HTML challenges that return 200.
 */

export type FeedBodyClass =
  | "rss_xml"
  | "html_waf_challenge"
  | "html_other"
  | "empty"
  | "unknown";

export interface FeedBodyClassification {
  class: FeedBodyClass;
  /** Safe machine code for lastErrorCode / SearchError.code */
  errorCode?: string;
  /** Diagnostic only. The source reports the failure by code. */
  reason: string;
}
/**
 * Classify a response body (+ optional Content-Type).
 * Does not throw; pure and deterministic.
 */
export function classifyFeedBody(
  body: string,
  contentType?: string | null,
): FeedBodyClassification {
  const trimmed = body.trim();
  if (!trimmed) {
    return {
      class: "empty",
      errorCode: "feed_empty_body",
      reason: "Feed response body is empty",
    };
  }

  const ct = (contentType ?? "").toLowerCase();
  const head = trimmed.slice(0, 800).toLowerCase();
  const looksXml =
    head.startsWith("<?xml") ||
    head.includes("<rss") ||
    head.includes("<feed") ||
    /application\/(rss|atom)\+xml|text\/xml|application\/xml/u.test(ct);

  // Classify the third-party envelope before inspecting embedded article HTML, including CDATA.
  const root = head.replace(/^(?:\s|<\?xml[^>]*>|<!--[\s\S]*?-->)+/u, "");
  if (/^<(?:rss|feed|rdf:rdf)(?:\s|>)/u.test(root) || (looksXml && !head.includes("<!doctype html") && !head.includes("<html"))) {
    return {
      class: "rss_xml",
      reason: "正文看起来是 RSS/Atom XML。",
    };
  }

  const looksHtml =
    head.includes("<!doctype html") ||
    head.includes("<html") ||
    ct.includes("text/html");

  if (looksHtml) {
    // 兜底（决定 90）：第三方站点的拦截页不给结构化标记；命中只把这次抓取记为被拦，不做别的决定。
    const waf =
      /captcha|challenge|waf|security|verify|robot|access denied|ddos|火山|火山引擎|x-tt-system|geetest|cloudflare/iu.test(
        body.slice(0, 20_000),
      ) ||
      /x-tt-system-error|proxy-status/iu.test(ct);
    // Also scan common WAF markers in body (火山 appears in 36kr challenge page).
    const bodyWaf = /火山|challenge|captcha|waf|security.?check/iu.test(
      body.slice(0, 20_000),
    );
    if (waf || bodyWaf) {
      return {
        class: "html_waf_challenge",
        errorCode: "feed_blocked_html",
        reason: "Feed response is an HTML verification challenge",
      };
    }
    return {
      class: "html_other",
      errorCode: "feed_not_rss",
      reason: "Expected RSS or Atom but received HTML",
    };
  }

  return {
    class: "unknown",
    errorCode: "feed_parse_failed",
    reason: "Unrecognized feed response format",
  };
}
