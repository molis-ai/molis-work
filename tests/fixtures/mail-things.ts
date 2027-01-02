import type { OAuthNetworkAnswer } from "./oauth-network.js";

export interface FakeLetter { readonly id: string; readonly thread: string; readonly from: string; readonly subject: string; readonly at: string; readonly body: string; /** The person wrote it: it is in the conversation and not in the inbox. */ readonly sent?: true }
/** One mailbox as Gmail and as Outlook answer for it. Tests add letters as they come; the history goes up by one for each. */
export function mailThings() {
  const world = { letters: [] as FakeLetter[], /** Letters somebody put a label on since, by the place in the history. */ labelled: [] as { id: string; after: number }[], status: 200, asked: [] as string[] };
  const inbox = () => world.letters.filter(one => !one.sent), json = (value: unknown) => Response.json(value, { status: world.status }), seconds = (at: string) => Math.floor(Date.parse(at) / 1_000);
  const answer: OAuthNetworkAnswer = url => {
    const { pathname, searchParams } = new URL(url);
    world.asked.push(pathname);
    const gmail = pathname.startsWith("/gmail/v1/users/me/") ? pathname.slice("/gmail/v1/users/me/".length) : undefined, [list, id] = gmail?.split("/") ?? [];
    const history = 100 + world.letters.length;
    if (list === "profile") return json({ emailAddress: "linwan@corner.example", historyId: String(history) });
    if (list === "history") {
      const from = Number(searchParams.get("startHistoryId")) - 100, added = world.letters.slice(from).filter(one => !one.sent).map(({ id: added, thread }) => ({ messagesAdded: [{ message: { id: added, threadId: thread, labelIds: ["INBOX"] } }] })), labels = world.labelled.filter(({ after }) => after >= from).map(({ id: labelled }) => ({ labelsAdded: [{ message: { id: labelled, threadId: labelled, labelIds: ["INBOX", "STARRED"] }, labelIds: ["STARRED"] }] }));
      return json({ historyId: String(history), history: [...added, ...labels].map((row, at) => ({ id: String(from + at + 101), ...row })) });
    }
    if (list === "messages" && !id) { const after = Number(/after:(\d+)/u.exec(searchParams.get("q") ?? "")?.[1] ?? 0); return json({ messages: inbox().filter(({ at }) => seconds(at) >= after).reverse().map(({ id: listed, thread }) => ({ id: listed, threadId: thread })), resultSizeEstimate: 1 }); }
    if (list === "threads") { const found = world.letters.filter(({ thread }) => thread === id); return found.length ? json({ id, messages: found.map(({ id: one, at }) => ({ id: one, internalDate: String(Date.parse(at)) })) }) : Response.json({ error: { code: 404, message: "Not Found" } }, { status: 404 }); }
    const named = gmail ? id : /^\/v1\.0\/me\/messages\/([^/]+)$/u.exec(pathname)?.[1], one = world.letters.find(letter => letter.id === decodeURIComponent(named ?? ""));
    if (gmail) return one ? json({ id: one.id, threadId: one.thread, labelIds: one.sent ? ["SENT"] : ["INBOX"], snippet: one.body.slice(0, 40), internalDate: String(Date.parse(one.at)),
      payload: { mimeType: "text/plain", headers: [["From", one.from], ["To", "linwan@corner.example"], ["Subject", one.subject], ["Date", one.at]].map(([name, value]) => ({ name, value })), body: { data: Buffer.from(one.body).toString("base64url") } } }) : Response.json({ error: { code: 404 } }, { status: 404 });
    const graph = ({ id: mail, thread, from, subject, at, body }: FakeLetter) => ({ id: mail, conversationId: thread, subject, receivedDateTime: at, webLink: `https://outlook.office.com/mail/${mail}`, bodyPreview: body.slice(0, 40), from: { emailAddress: { address: from } }, body: { contentType: "text", content: body } });
    if (pathname === "/v1.0/me") return json({ id: "me", userPrincipalName: "linwan@corner.example", mail: "linwan@corner.example" });
    if (pathname === "/v1.0/me/mailFolders/inbox/messages") return json({ value: inbox().reverse().map(graph) });
    if (pathname === "/v1.0/me/messages") { const wanted = /conversationId eq '(.*)'/u.exec(searchParams.get("$filter") ?? "")?.[1]; return json({ value: world.letters.filter(({ thread }) => thread === wanted).map(graph) }); }
    return one ? json(graph(one)) : Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 });
  };
  return { world, answer };
}
