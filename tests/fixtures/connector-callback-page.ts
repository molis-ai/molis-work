/**
 * How a service's login callback ended, as its page says it to the login's window: the outcome, the service whose request it ended and
 * the connection it made (each `null` when the page does not name it). `null` when the body is not that page.
 */
export function callbackEnding(html: string): readonly [outcome: string, service: string | null, connection: string | null] | null {
  const marker = /<p data-connector-authorization-ended="([a-z]+)"(?: data-connector="([^"]*)")?(?: data-connection="([^"]*)")?>/u.exec(html);
  return marker ? [marker[1]!, marker[2] ?? null, marker[3] ?? null] : null;
}
