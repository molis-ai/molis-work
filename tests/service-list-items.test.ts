import assert from "node:assert/strict";
import test from "node:test";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";

const PARTS = "it reads one thing, and the list is that thing's own parts";

/**
 * Reads that hand back a list of objects without `result_items`, and why. A workflow that does its steps for each item remembers an item
 * by its id, so an id that two items can share skips work, and one that changes does it twice. A new read declares its items or is added
 * here with its reason.
 */
const UNDECLARED: Readonly<Record<string, string>> = {
  "airtable.table.list": "a duplicated base keeps its table ids, and the answer has nothing that names the base",
  "airtable.record.list": "a duplicated base keeps its record ids, and the answer has nothing that names the base",
  "outlook.message.search": "the id changes when the message is moved to another folder, and Graph's immutable id fails with $search",
  "outlook.thread.read": "the id changes when the message is moved to another folder",
  "slack.channel.messages": "ts tells messages apart within one channel only, and the answer has no permalink",
  "teams.chat.messages": "the id tells messages apart within one chat only, and Graph gives a chat message no address",
  "zoom.meeting.list": "each occurrence of a recurring meeting has the same id, and the uuid changes once a meeting has ended",
  "github.pull.discussion": "threads, comments and reviews are three lists side by side, and a declaration names one",
  "asana.task.read": PARTS, "bitbucket.pull.read": PARTS, "clickup.task.read": PARTS, "github.check.read": PARTS, "github.issue.read": PARTS,
  "github.pull.read": PARTS, "gitlab.issue.read": PARTS, "intercom.conversation.read": PARTS, "jira.task.read": PARTS, "linear.task.read": PARTS,
  "monday.task.read": PARTS, "vercel.deployment.read": PARTS,
};

interface Field { readonly type?: unknown; readonly items?: Field; readonly properties?: Readonly<Record<string, Field>> }
const holdsObjects = (field: Field) => field.type === "array" && field.items?.type === "object";

test("each service read a workflow can use that answers with a list says what tells its items apart, or is named here with the reason", () => {
  const lists = registration.flatMap(({ manifest }) => manifest.actions ?? []).filter(({ operation, action }) => operation === "query"
    && action.audiences.includes("workflow") && Object.values((action.output_schema as Field | undefined)?.properties ?? {}).some(holdsObjects));
  assert.ok(lists.some(({ action }) => action.result_items), "the sweep reads the service Manifests");
  assert.deepEqual(lists.filter(({ action }) => !action.result_items).map(({ capability_id }) => capability_id).sort(), Object.keys(UNDECLARED).sort());
});
