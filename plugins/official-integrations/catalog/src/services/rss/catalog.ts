/**
 * Molis Work-owned public RSS catalog.
 *
 * Base list comes from `@adeptify/search-evidence-layer` MEDIA_FEED_SOURCES.
 * We append additional working public feeds, attach categories, and honest
 * limitations (e.g. 36氪 HTML WAF — not "no messages").
 */

import { listEnabledFeedSources } from "@adeptify/search-evidence-layer/feeds";
import { rssSays } from "./words.js";

/** Closed product categories for Sources UI grouping/filter. */
export type FeedCategory =
  | "finance"
  | "tech_cn"
  | "tech_global"
  | "science"
  | "security"
  | "ai_research"
  | "dev"
  | "policy"
  | "general_news";

/** Each category's name, a key of the RSS integration's own words. */
const FEED_CATEGORY_TEXT: Record<FeedCategory, string> = {
  finance: "rss.category.finance",
  tech_cn: "rss.category.tech-cn",
  tech_global: "rss.category.tech-global",
  science: "rss.category.science",
  security: "rss.category.security",
  ai_research: "rss.category.ai-research",
  dev: "rss.category.dev",
  policy: "rss.category.policy",
  general_news: "rss.category.general-news",
};

/** A category's name in the reader's language. */
export const feedCategoryLabel = (category: FeedCategory): string => rssSays(FEED_CATEGORY_TEXT[category]);

export interface FeedSourceCatalogEntry {
  sourceId: string;
  name: string;
  feedUrl: string;
  format: "rss" | "atom";
  paywall: "none" | "partial" | "full";
  enabled: boolean;
  category: FeedCategory;
  limitations?: readonly string[];
}

const KR36_LIMITATIONS = Object.freeze(["rss.limitation.kr36-1", "rss.limitation.kr36-2", "rss.limitation.kr36-3"]);

/** SDK sourceId → category when merging base registry. */
const SDK_CATEGORY: Record<string, FeedCategory> = {
  "36kr": "tech_cn",
  sspai: "tech_cn",
  "infoq-cn": "tech_cn",
  techcrunch: "tech_global",
  theverge: "tech_global",
  arstechnica: "tech_global",
  cnbc: "finance",
  reuters: "finance",
  wsj: "finance",
  bloomberg: "finance",
  ft: "finance",
};

/** Extra allowlisted feeds (smoke-verified XML where possible). */
const MOLIS_WORK_EXTRA_FEEDS: readonly FeedSourceCatalogEntry[] = Object.freeze([
  // —— 中文科技 ——
  feed({
    sourceId: "solidot",
    name: "Solidot",
    feedUrl: "https://www.solidot.org/index.rss",
    category: "tech_cn",
    limitations: ["rss.limitation.solidot"],
  }),
  feed({
    sourceId: "ithome",
    name: "IT之家",
    feedUrl: "https://www.ithome.com/rss/",
    category: "tech_cn",
    limitations: ["rss.limitation.ithome"],
  }),
  // —— 金融 / 财经 ——
  feed({
    sourceId: "cnbc-finance",
    name: "CNBC Finance",
    feedUrl: "https://www.cnbc.com/id/10000664/device/rss/rss.html",
    category: "finance",
    limitations: ["rss.limitation.cnbc-finance"],
  }),
  feed({
    sourceId: "marketwatch-top",
    name: "MarketWatch Top Stories",
    feedUrl: "https://feeds.marketwatch.com/marketwatch/topstories/",
    category: "finance",
    limitations: ["rss.limitation.marketwatch-top"],
  }),
  feed({
    sourceId: "yahoo-finance",
    name: "Yahoo Finance News",
    feedUrl: "https://finance.yahoo.com/news/rssindex",
    category: "finance",
    paywall: "partial",
    limitations: ["rss.limitation.yahoo-finance"],
  }),
  feed({
    sourceId: "investing-news",
    name: "Investing.com News",
    feedUrl: "https://www.investing.com/rss/news.rss",
    category: "finance",
    limitations: ["rss.limitation.investing-news"],
  }),
  feed({
    sourceId: "ft-home",
    name: "Financial Times (Home)",
    feedUrl: "https://www.ft.com/rss/home",
    category: "finance",
    paywall: "full",
    limitations: ["rss.limitation.ft-home"],
  }),
  feed({
    sourceId: "economist-finance",
    name: "The Economist · Finance & economics",
    feedUrl: "https://www.economist.com/finance-and-economics/rss.xml",
    category: "finance",
    paywall: "full",
    limitations: ["rss.limitation.economist-finance"],
  }),
  feed({
    sourceId: "seeking-alpha",
    name: "Seeking Alpha · Market Currents",
    feedUrl: "https://seekingalpha.com/market_currents.xml",
    category: "finance",
    paywall: "partial",
    limitations: ["rss.limitation.seeking-alpha"],
  }),
  feed({
    sourceId: "nber-papers",
    name: "NBER Working Papers",
    feedUrl: "https://www.nber.org/rss/new.xml",
    category: "finance",
    limitations: ["rss.limitation.nber-papers"],
  }),
  feed({
    sourceId: "npr-business",
    name: "NPR Business",
    feedUrl: "https://feeds.npr.org/1006/rss.xml",
    category: "finance",
    limitations: ["rss.limitation.npr-business"],
  }),
  feed({
    sourceId: "guardian-business",
    name: "The Guardian Business",
    feedUrl: "https://www.theguardian.com/uk/business/rss",
    category: "finance",
    limitations: ["rss.limitation.guardian-business"],
  }),
  feed({
    sourceId: "mckinsey-insights",
    name: "McKinsey Insights",
    feedUrl: "https://www.mckinsey.com/insights/rss",
    category: "finance",
    limitations: ["rss.limitation.mckinsey-insights"],
  }),
  feed({
    sourceId: "coindesk",
    name: "CoinDesk",
    feedUrl: "https://www.coindesk.com/arc/outboundfeeds/rss/",
    category: "finance",
    limitations: ["rss.limitation.coindesk"],
  }),
  // —— 央行 / 政策 / 监管 ——
  feed({
    sourceId: "fed-press",
    name: "Federal Reserve Press",
    feedUrl: "https://www.federalreserve.gov/feeds/press_all.xml",
    category: "policy",
    limitations: ["rss.limitation.fed-press"],
  }),
  feed({
    sourceId: "fed-monetary",
    name: "Federal Reserve · Monetary Policy",
    feedUrl: "https://www.federalreserve.gov/feeds/press_monetary.xml",
    category: "policy",
    limitations: ["rss.limitation.fed-monetary"],
  }),
  feed({
    sourceId: "ecb-press",
    name: "ECB Press",
    feedUrl: "https://www.ecb.europa.eu/rss/press.html",
    category: "policy",
    limitations: ["rss.limitation.ecb-press"],
  }),
  feed({
    sourceId: "ecb-stats",
    name: "ECB Statistical Press",
    feedUrl: "https://www.ecb.europa.eu/rss/statpress.html",
    category: "policy",
    limitations: ["rss.limitation.ecb-stats"],
  }),
  feed({
    sourceId: "bis-press",
    name: "BIS Press Releases",
    feedUrl: "https://www.bis.org/doclist/all_pressrels.rss",
    category: "policy",
    limitations: ["rss.limitation.bis-press"],
  }),
  feed({
    sourceId: "fsb-press",
    name: "Financial Stability Board",
    feedUrl: "https://www.fsb.org/feed/",
    category: "policy",
    limitations: ["rss.limitation.fsb-press"],
  }),
  feed({
    sourceId: "sec-press",
    name: "SEC Press Releases",
    feedUrl: "https://www.sec.gov/news/pressreleases.rss",
    category: "policy",
    limitations: ["rss.limitation.sec-press"],
  }),
  feed({
    sourceId: "cftc-press",
    name: "CFTC Press",
    feedUrl: "https://www.cftc.gov/RSS/RSSGP/rssgp.xml",
    category: "policy",
    limitations: ["rss.limitation.cftc-press"],
  }),
  feed({
    sourceId: "bankofengland",
    name: "Bank of England News",
    feedUrl: "https://www.bankofengland.co.uk/rss/news",
    category: "policy",
    limitations: ["rss.limitation.bankofengland"],
  }),
  feed({
    sourceId: "boj-en",
    name: "Bank of Japan (EN)",
    feedUrl: "https://www.boj.or.jp/en/rss/whatsnew.xml",
    category: "policy",
    limitations: ["rss.limitation.boj-en"],
  }),
  feed({
    sourceId: "bls-latest",
    name: "BLS Latest",
    feedUrl: "https://www.bls.gov/feed/bls_latest.rss",
    category: "policy",
    limitations: ["rss.limitation.bls-latest"],
  }),
  // —— 综合 / 国际 ——
  feed({
    sourceId: "bbc-world",
    name: "BBC World",
    feedUrl: "https://feeds.bbci.co.uk/news/world/rss.xml",
    category: "general_news",
    limitations: ["rss.limitation.bbc-world"],
  }),
  feed({
    sourceId: "nytimes-tech",
    name: "NYTimes Technology",
    feedUrl: "https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml",
    category: "tech_global",
    paywall: "partial",
    limitations: ["rss.limitation.nytimes-tech"],
  }),
  // —— 科学 / 健康 ——
  feed({
    sourceId: "nature-news",
    name: "Nature",
    feedUrl: "https://www.nature.com/nature.rss",
    category: "science",
    paywall: "partial",
    limitations: ["rss.limitation.nature-news"],
  }),
  feed({
    sourceId: "science-news",
    name: "Science Magazine News",
    feedUrl: "https://www.science.org/rss/news_current.xml",
    category: "science",
    paywall: "partial",
    limitations: ["rss.limitation.science-news"],
  }),
  feed({
    sourceId: "who-news",
    name: "WHO News",
    feedUrl: "https://www.who.int/rss-feeds/news-english.xml",
    category: "science",
    limitations: ["rss.limitation.who-news"],
  }),
  feed({
    sourceId: "mit-news",
    name: "MIT News",
    feedUrl: "https://news.mit.edu/rss/feed",
    category: "science",
    limitations: ["rss.limitation.mit-news"],
  }),
  feed({
    sourceId: "nasa-breaking",
    name: "NASA Breaking News",
    feedUrl: "https://www.nasa.gov/rss/dyn/breaking_news.rss",
    category: "science",
    limitations: ["rss.limitation.nasa-breaking"],
  }),
  feed({
    sourceId: "esa-space-science",
    name: "ESA Space Science",
    feedUrl: "https://www.esa.int/rssfeed/Our_Activities/Space_Science",
    category: "science",
    limitations: ["rss.limitation.esa-space-science"],
  }),
  feed({
    sourceId: "plos-one",
    name: "PLOS ONE",
    feedUrl: "https://journals.plos.org/plosone/feed/atom",
    format: "atom",
    category: "science",
    limitations: ["rss.limitation.plos-one"],
  }),
  // —— 安全 ——
  feed({
    sourceId: "krebs-security",
    name: "Krebs on Security",
    feedUrl: "https://krebsonsecurity.com/feed/",
    category: "security",
    limitations: ["rss.limitation.krebs-security"],
  }),
  feed({
    sourceId: "aws-security",
    name: "AWS Security Blog",
    feedUrl: "https://aws.amazon.com/blogs/security/feed/",
    category: "security",
    limitations: ["rss.limitation.aws-security"],
  }),
  feed({
    sourceId: "schneier",
    name: "Schneier on Security",
    feedUrl: "https://www.schneier.com/feed/atom/",
    format: "atom",
    category: "security",
    limitations: ["rss.limitation.schneier"],
  }),
  feed({
    sourceId: "eff-updates",
    name: "EFF Updates",
    feedUrl: "https://www.eff.org/rss/updates.xml",
    category: "security",
    limitations: ["rss.limitation.eff-updates"],
  }),
  // —— AI / 研究 ——
  feed({
    sourceId: "openai-blog",
    name: "OpenAI Blog",
    feedUrl: "https://openai.com/blog/rss.xml",
    category: "ai_research",
    limitations: ["rss.limitation.openai-blog"],
  }),
  feed({
    sourceId: "deepmind-blog",
    name: "Google DeepMind Blog",
    feedUrl: "https://deepmind.google/blog/rss.xml",
    category: "ai_research",
    limitations: ["rss.limitation.deepmind-blog"],
  }),
  feed({
    sourceId: "arxiv-cs",
    name: "arXiv cs (recent)",
    feedUrl: "https://rss.arxiv.org/rss/cs",
    category: "ai_research",
    limitations: ["rss.limitation.arxiv-cs"],
  }),
  // —— 工程 / 开发 ——
  feed({
    sourceId: "github-blog",
    name: "GitHub Blog",
    feedUrl: "https://github.blog/feed/",
    category: "dev",
    limitations: ["rss.limitation.github-blog"],
  }),
  feed({
    sourceId: "hnrss-frontpage",
    name: "Hacker News",
    feedUrl: "https://hnrss.org/frontpage",
    category: "dev",
    limitations: ["rss.limitation.hnrss-frontpage"],
  }),
  feed({
    sourceId: "cloudflare-blog",
    name: "Cloudflare Blog",
    feedUrl: "https://blog.cloudflare.com/rss/",
    category: "dev",
    limitations: ["rss.limitation.cloudflare-blog"],
  }),
  feed({
    sourceId: "stripe-blog",
    name: "Stripe Blog",
    feedUrl: "https://stripe.com/blog/feed.rss",
    category: "dev",
    limitations: ["rss.limitation.stripe-blog"],
  }),
  feed({
    sourceId: "lwn",
    name: "LWN.net",
    feedUrl: "https://lwn.net/headlines/rss",
    category: "dev",
    limitations: ["rss.limitation.lwn"],
  }),
  feed({
    sourceId: "ieee-spectrum",
    name: "IEEE Spectrum",
    feedUrl: "https://spectrum.ieee.org/feeds/feed.rss",
    category: "dev",
    limitations: ["rss.limitation.ieee-spectrum"],
  }),
  feed({
    sourceId: "acm-queue",
    name: "ACM Queue",
    feedUrl: "https://queue.acm.org/rss/feeds/queuecontent.xml",
    category: "dev",
    limitations: ["rss.limitation.acm-queue"],
  }),
  feed({
    sourceId: "rust-blog",
    name: "Rust Blog",
    feedUrl: "https://blog.rust-lang.org/feed.xml",
    category: "dev",
    limitations: ["rss.limitation.rust-blog"],
  }),
  feed({
    sourceId: "kubernetes-blog",
    name: "Kubernetes Blog",
    feedUrl: "https://kubernetes.io/feed.xml",
    category: "dev",
    limitations: ["rss.limitation.kubernetes-blog"],
  }),
  feed({
    sourceId: "scotusblog",
    name: "SCOTUSblog",
    feedUrl: "https://www.scotusblog.com/feed/",
    category: "general_news",
    limitations: ["rss.limitation.scotusblog"],
  }),
]);

function feed(input: {
  sourceId: string;
  name: string;
  feedUrl: string;
  category: FeedCategory;
  format?: "rss" | "atom";
  paywall?: "none" | "partial" | "full";
  limitations?: readonly string[];
}): FeedSourceCatalogEntry {
  return Object.freeze({
    sourceId: input.sourceId,
    name: input.name,
    feedUrl: input.feedUrl,
    format: input.format ?? "rss",
    paywall: input.paywall ?? "none",
    enabled: true,
    category: input.category,
    ...(input.limitations
      ? { limitations: Object.freeze([...input.limitations]) }
      : {}),
  });
}

/**
 * Full registerable feed list: SDK enabled sources + Molis Work additions,
 * each with a stable category.
 */
export function listRegisterableFeeds(): readonly FeedSourceCatalogEntry[] {
  const sdk = listEnabledFeedSources().map((source) => {
    const category = SDK_CATEGORY[source.sourceId] ?? "general_news";
    const base: FeedSourceCatalogEntry = {
      sourceId: source.sourceId,
      name: source.name,
      feedUrl: source.feedUrl,
      format: source.format === "atom" ? "atom" : "rss",
      paywall:
        source.paywall === "full"
          ? "full"
          : source.paywall === "partial"
            ? "partial"
            : "none",
      enabled: source.enabled,
      category,
    };
    if (source.sourceId === "36kr") {
      return Object.freeze({
        ...base,
        limitations: KR36_LIMITATIONS,
      });
    }
    return Object.freeze(base);
  });

  const seen = new Set(sdk.map((s) => s.sourceId));
  // Avoid duplicate CNBC top (SDK cnbc) vs cnbc-finance
  const extras = MOLIS_WORK_EXTRA_FEEDS.filter(
    (s) => s.enabled && !seen.has(s.sourceId),
  );
  // The table keeps each limitation as a key of the RSS integration's words; the list says them in the reader's language.
  return Object.freeze([...sdk, ...extras].map(source => source.limitations
    ? Object.freeze({ ...source, limitations: Object.freeze(source.limitations.map(key => rssSays(key))) }) : source));
}

export function listFeedUrls(): readonly string[] {
  return Object.freeze(
    listRegisterableFeeds().map((source) => source.feedUrl),
  );
}
