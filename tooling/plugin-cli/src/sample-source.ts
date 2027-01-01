/**
 * What `plugin create` writes: the smallest plugin that is of use, a page with one list, one read and one write. An author reads all of it
 * before changing any of it, so nothing goes in here to show that it exists; `examples/plugin-sample` shows what else a plugin can declare.
 */
import type { ActionDefinition, ActionMetadata, ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

export interface SampleIdentity {
  readonly plugin_id: string;
  readonly publisher_id: string;
  /** The name exactly as it was typed. */
  readonly name: string;
  /** The first segment of the plugin's keys and action names. No two installed plugins may share one, so it carries a piece of the UUID. */
  readonly prefix: string;
}

export function sampleManifest({ plugin_id, publisher_id, name, prefix }: SampleIdentity): PluginManifest {
  const notes = objectSchema({ notes: { type: "array", items: objectSchema({ id: { type: "string" }, text: { type: "string" } }) } });
  const action = (id: "list" | "add", shape: "query" | "local_write", title: string, description: string, input_schema: ActionSchema, more: Partial<ActionMetadata> = {}): ActionDefinition =>
    createActionDefinition(`${prefix}.${id}`, shape, { title, title_text: { key: `${prefix}.action.${id}` }, description, description_text: { key: `${prefix}.action.${id}-about` },
      audiences: ["user", "agent"], permissions: ["storage:private"], subject_kinds: [], input_schema, output_schema: notes, ...more });
  const contribution = `${plugin_id}.main`;
  return {
    plugin_uuid: plugin_id,
    name, name_text: { key: `${prefix}.name` },
    publisher: { publisher_id },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [{ permission: "storage:private", reason: "Keep the notes you add", reason_text: { key: `${prefix}.permission.storage` } }],
    actions: [
      action("list", "query", "List notes", "Read every note, the newest first.", objectSchema({})),
      action("add", "local_write", "Add a note", "Keep one note. Returns every note, the newest first.",
        objectSchema({ text: { type: "string", description: "The note, exactly as the person wrote it." } }), { invalidates: ["self"] }),
    ],
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [contribution],
      views: [{ view_id: "main", slot: "navigator", title: name, title_text: { key: `${prefix}.name` }, icon: "note", stage_data: { action: `${prefix}.list` } }],
      locales: { default: "en", available: Object.keys(SAMPLE_WORDS), text_prefix: prefix },
    },
  };
}

/** The sample's words by their key without the prefix, one file per language. */
export const SAMPLE_WORDS = {
  en: {
    "name": "Notes",
    "page.new": "New note",
    "page.add": "Add",
    "page.empty": "No notes yet",
    "page.empty-about": "What you add is kept here.",
    "error.blank": "Write something before you add the note.",
    "action.list": "List notes",
    "action.list-about": "Read every note, the newest first.",
    "action.add": "Add a note",
    "action.add-about": "Keep one note.",
    "permission.storage": "Keep the notes you add",
  },
  zh: {
    "name": "笔记",
    "page.new": "新笔记",
    "page.add": "添加",
    "page.empty": "还没有笔记",
    "page.empty-about": "添加的笔记会留在这里。",
    "error.blank": "先写点内容，再添加笔记。",
    "action.list": "列出笔记",
    "action.list-about": "读取全部笔记，新的在前。",
    "action.add": "添加笔记",
    "action.add-about": "保存一条笔记。",
    "permission.storage": "保存你添加的笔记",
  },
  ja: {
    "name": "メモ",
    "page.new": "新しいメモ",
    "page.add": "追加",
    "page.empty": "メモはまだありません",
    "page.empty-about": "追加したメモはここに残ります。",
    "error.blank": "内容を書いてからメモを追加してください。",
    "action.list": "メモの一覧",
    "action.list-about": "すべてのメモを新しい順に読み取ります。",
    "action.add": "メモを追加",
    "action.add-about": "メモを 1 件保存します。",
    "permission.storage": "追加したメモを保存します",
  },
} as const;

export const sampleEntry = ({ prefix }: SampleIdentity) => `import { bindActionHandler, defineErrorCodes, definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import manifest from "./manifest.json" with { type: "json" };

const [listNotes, addNote] = manifest.actions;
// A refusal names the words a person reads by their key. The message is for developers, in English.
const errors = defineErrorCodes("notes", { note_blank: "invalid" });

export default definePlugin({
  manifest,
  async start({ services }) {
    // Text by key, this plugin's alone, under the permission \`storage:private\`.
    const { storage } = services;
    const readNotes = () => JSON.parse(storage.get("notes") ?? "[]");

    return {
      views: [{ descriptor: {
        contribution_id: manifest.ui.contributions[0], kind: "primary-page", label: manifest.name, slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
      } }],
      // The Host has checked the caller and the input against manifest.json before a handler runs.
      actions: [
        bindActionHandler(listNotes, () => ({ notes: readNotes() })),
        bindActionHandler(addNote, input => {
          const text = input.text.trim();
          if (!text) throw errors.note_blank("A note needs text", { key: "${prefix}.error.blank" });
          const notes = [{ id: crypto.randomUUID(), text }, ...readNotes()];
          storage.set("notes", JSON.stringify(notes));
          return { notes };
        }),
      ],
    };
  },
});
`;

export const samplePage = ({ prefix }: SampleIdentity) => `import { escapeHtml, renderButton, renderEmpty, renderInput, t } from "@molis-ai/molis-work-plugin-sdk/ui";

// The workbench calls this once, in this plugin's own frame. \`host.root\` is the page.
export default function mount(host) {
  const label = t.text("${prefix}.page.new");
  host.root.innerHTML = '<div class="notes"><h1>' + t("${prefix}.name") + "</h1><form>"
    + renderInput({ name: "text", placeholder: label, attrs: { "aria-label": label, autocomplete: "off" } })
    + renderButton({ label: t.text("${prefix}.page.add"), type: "submit" })
    + '</form><p class="mw-field__error" role="alert"></p><div data-list></div></div>';
  const form = host.root.querySelector("form"), field = form.elements.text, add = form.querySelector("button");
  const failure = host.root.querySelector("[role=alert]"), list = host.root.querySelector("[data-list]");

  // What a person wrote is escaped before it goes into HTML.
  function show({ notes }) {
    list.innerHTML = notes.length
      ? "<ul>" + notes.map(note => "<li>" + escapeHtml(note.text) + "</li>").join("") + "</ul>"
      : renderEmpty({ title: t.text("${prefix}.page.empty"), body: t.text("${prefix}.page.empty-about") });
  }
  // The answer of the read action that manifest.json names in \`stage_data\`.
  show(host.view.initial.data);
  // The notes changed somewhere else, in another window say: read them again.
  host.onRefresh(async ({ signal }) => show((await host.view.readData({ signal })).data));

  form.onsubmit = async event => {
    event.preventDefault();
    const text = field.value;
    add.disabled = true;
    failure.textContent = "";
    try {
      show(await host.invokeAction({ capability_id: "${prefix}.add" }, { text }));
      if (field.value === text) field.value = "";
    } catch (error) {
      // Says why in the person's language. What they wrote stays in the field.
      if (host.scope.alive) molisWorkRequest.show(failure, error);
    } finally {
      add.disabled = false;
    }
  };
}
`;

export const SAMPLE_STYLE = `.notes { box-sizing: border-box; height: 100%; overflow: auto; padding: 32px max(24px, 50% - 320px); }
.notes form { display: flex; gap: 8px; margin-bottom: 8px; }
.notes [role=alert]:empty { display: none; }
.notes .mw-empty { padding-inline: 0; }
.notes ul { margin: 16px 0; padding: 0; list-style: none; }
/* Line breaks and spaces stay as they were written. */
.notes li { padding: 8px 0; overflow-wrap: anywhere; white-space: pre-wrap; }
`;

export const sampleReadme = ({ name, prefix }: SampleIdentity) => `# ${name}

A Molis Work plugin: a page with a list of notes, a field and an Add button.

| File | What is in it |
| --- | --- |
| \`manifest.json\` | What the plugin is and what it may do: one permission, the actions \`${prefix}.list\` and \`${prefix}.add\`, the page and its languages |
| \`index.mjs\` | What runs in the Host: a handler for each action |
| \`client.mjs\`, \`client.css\` | What runs in the page |
| \`locales/\` | Every word a person reads, one file per language, under the prefix \`${prefix}\` |

\`molis-work plugin dev .\` checks the files, starts the plugin and stops it again. \`molis-work plugin install .\` installs it, and the page is in the
workbench. \`molis-work plugin pack .\` makes the one file to hand to someone else.

The plugin handbook (docs/platform/PLUGIN-DEVELOPMENT.md in the Molis Work repository) covers the rest. Its full sample, examples/plugin-sample, has
timed reminders and notifications, an Agent, saved versions in the Artifacts library, a source, a database and settings.
`;
