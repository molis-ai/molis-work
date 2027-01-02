import type { OAuthNetworkAnswer } from "./oauth-network.js";

export interface FakeLetter {
  readonly id: string; readonly thread: string; readonly from: string; readonly subject: string; readonly at: string; readonly body: string;
  /** Where it is, as Gmail says it. Left out: in the inbox. */
  readonly in?: "SENT" | "DRAFT" | "TRASH" | "SPAM";
  /** More than one answer may bring. */
  readonly large?: true;
}
const ME = "linwan@corner.example", FOLDERS = { INBOX: "inbox", SENT: "sentitems", DRAFT: "drafts", TRASH: "deleteditems", SPAM: "junkemail" } as const;

/** One mailbox as Gmail and as Outlook answer for it, page by page. */
export function mailThings() {
  const history: { readonly id: string; readonly labels?: readonly string[] }[] = [];
  const world = {
    letters: [] as FakeLetter[], asked: [] as string[], /** How many requests were under way at once at most. */ most: 0,
    /** The history before this place is no longer kept. */ kept_from: 0,
    come(...letters: FakeLetter[]) { world.letters.push(...letters); history.push(...letters.map(({ id }) => ({ id }))); },
    /** Somebody puts a label on one that is there, or moves it to where that label says. */
    label(id: string, label: string) { if (label === "INBOX") world.letters = world.letters.map(({ in: _in, ...one }) => one.id === id ? one : { ...one, ...(_in ? { in: _in } : {}) }); history.push({ id, labels: [label] }); },
  };
  const json = (value: unknown, status = 200) => Response.json(value, { status }), missing = () => json({ error: { code: 404, message: "Not Found" } }, 404), padding = ({ large }: FakeLetter) => large ? "x".repeat(1_200_000) : "";
  const labelsOf = (one: FakeLetter) => [one.in ?? "INBOX"], newest = (letters: readonly FakeLetter[]) => [...letters].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  let under_way = 0;
  const answer: OAuthNetworkAnswer = async url => {
    world.most = Math.max(world.most, under_way += 1);
    try { await new Promise(resolve => setImmediate(resolve)); return said(url); } finally { under_way -= 1; }
  };
  const said = (url: string): Response => {
    const { pathname, searchParams } = new URL(url), find = (id: string | undefined) => world.letters.find(one => one.id === decodeURIComponent(id ?? ""));
    world.asked.push(pathname);
    const gmail = /^\/gmail\/v1\/users\/me\/(\w+)(?:\/([^/]+))?$/u.exec(pathname);
    if (gmail) {
      const [, list, id] = gmail, historyId = String(100 + history.length);
      if (list === "profile") return json({ emailAddress: ME, historyId });
      if (list === "history") {
        const from = Number(searchParams.get("startHistoryId")) - 100;
        return from < world.kept_from ? missing() : json({ historyId, history: history.slice(from).map(({ id: changed, labels }, at) => { const one = find(changed)!, message = { id: changed, threadId: one.thread, labelIds: [...labelsOf(one), ...labels ?? []] };
          return { id: String(from + at + 101), ...(labels ? { labelsAdded: [{ message, labelIds: labels }] } : { messagesAdded: [{ message }] }) }; }) });
      }
      if (list === "threads") { const found = world.letters.filter(({ thread }) => thread === id); return found.length ? json({ id, messages: found.map(one => ({ id: one.id, labelIds: labelsOf(one), internalDate: String(Date.parse(one.at)) })) }) : missing(); }
      if (!id) {
        const after = Number(/after:(\d+)/u.exec(searchParams.get("q") ?? "")?.[1] ?? 0), found = newest(world.letters.filter(one => !one.in && Math.floor(Date.parse(one.at) / 1_000) >= after)), start = Number(searchParams.get("pageToken") ?? 0), end = start + Number(searchParams.get("maxResults") ?? 100);
        return json({ messages: found.slice(start, end).map(one => ({ id: one.id, threadId: one.thread })), ...(end < found.length ? { nextPageToken: String(end) } : {}), resultSizeEstimate: found.length });
      }
      const one = find(id), full = searchParams.get("format") === "full" && !searchParams.has("fields");
      return one ? json({ id: one.id, threadId: one.thread, labelIds: labelsOf(one), snippet: one.body.slice(0, 40), internalDate: String(Date.parse(one.at)),
        payload: { mimeType: "text/plain", headers: [["From", one.from], ["To", ME], ["Subject", one.subject], ["Date", one.at]].map(([name, value]) => ({ name, value })), ...(full ? { body: { data: Buffer.from(one.body + padding(one)).toString("base64url") } } : {}) } }) : missing();
    }
    const wanted = searchParams.get("$select")?.split(","), folderOf = (one: FakeLetter) => `folder-${FOLDERS[one.in ?? "INBOX"]}`;
    const graph = (one: FakeLetter) => Object.fromEntries(Object.entries({ id: one.id, conversationId: one.thread, subject: one.subject, receivedDateTime: one.at, webLink: `https://outlook.office.com/mail/${one.id}`, bodyPreview: one.body.slice(0, 40), isDraft: one.in === "DRAFT", parentFolderId: folderOf(one),
      from: { emailAddress: { address: one.from } }, body: { contentType: "text", content: one.body + padding(one) } }).filter(([name]) => !wanted || wanted.includes(name)));
    const page = (letters: readonly FakeLetter[]) => { const start = Number(searchParams.get("$skip") ?? 0), end = start + Number(searchParams.get("$top") ?? 10); return json({ "@odata.count": letters.length, value: newest(letters).slice(start, end).map(graph), ...(end < letters.length ? { "@odata.nextLink": `https://graph.microsoft.com${pathname}?$skip=${end}` } : {}) }); };
    if (pathname === "/v1.0/me") return json({ id: "me", userPrincipalName: ME, mail: ME });
    if (pathname === "/v1.0/me/mailFolders/inbox/messages") return page(world.letters.filter(one => !one.in));
    const folder = /^\/v1\.0\/me\/mailFolders\/(\w+)$/u.exec(pathname)?.[1];
    if (folder) return json({ id: `folder-${folder}` });
    if (pathname === "/v1.0/me/messages") { const thread = /conversationId eq '(.*)'/u.exec(searchParams.get("$filter") ?? "")?.[1]; return page(world.letters.filter(one => one.thread === thread)); }
    const one = find(/^\/v1\.0\/me\/messages\/([^/]+)$/u.exec(pathname)?.[1]);
    return one ? json(graph(one)) : json({ error: { code: "ErrorItemNotFound" } }, 404);
  };
  return { world, answer };
}
