import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";

export const GATEWAY_TOOLS = { find: "find-capabilities", read: "read-capability", change: "change-capability", suggest: "suggest-action", direct: "change-reversible" } as const;
export const DELEGATION_TOOLS = { start: "delegate-work", check: "check-delegated-work", follow: "follow-up-delegated-work", stop: "stop-delegated-work" } as const;
export const DELIVERY_TOOLS = { report: "report-delivery" } as const;
export const MEMORY_TOOLS = { remember: "remember", list: "list-memories", forget: "forget-memory", erase: "erase-from-memory", propose: "suggest-memory" } as const;

export const ACTION_EFFECTS = {
  read: internalPrompt("system:agent-host", "tool.effect.read", "Read only"),
  irreversible: internalPrompt("system:agent-host", "tool.effect.irreversible", "Irreversible change"),
  change: internalPrompt("system:agent-host", "tool.effect.change", "Change"),
} as const;

export const CAPABILITY_FIELDS = {
  id: internalPrompt("system:agent-host", "tool.capability.id",
    "The exact capability id in the current catalog."),
  provider: internalPrompt("system:agent-host", "tool.capability.provider",
    "The provider id on the same entry. A display name cannot identify a provider."),
  input: internalPrompt("system:agent-host", "tool.capability.input",
    "Use the exact input_schema from find-capabilities. For an object schema, put the named fields inside input and use {} when it has no properties. Use a positional array only if the schema declares an array. Leave input out if the schema requires an empty array."),
} as const;

export const SUGGEST_FIELDS = {
  title: internalPrompt("system:agent-host", "tool.suggest.title",
    "The button's words, verb first, at most 40 characters, e.g. \"Add three items to the plan\"."),
  summary: internalPrompt("system:agent-host", "tool.suggest.summary",
    "What clicking does in the person's words: which object, which key values, dates with their day and time zone."),
  input: internalPrompt("system:agent-host", "tool.suggest.input",
    "The full prepared JSON value matching input_schema from find-capabilities. For an object schema, put every required field inside input, including a field named title. The button title and summary do not supply business fields."),
  editable: internalPrompt("system:agent-host", "tool.suggest.editable",
    "Top-level input fields the person may adjust before running it."),
  missing: internalPrompt("system:agent-host", "tool.suggest.missing",
    "Required fields you could not fill, each with the question to ask."),
} as const;

/**
 * The name of a round's own suggest tool, one per pack: it records, runs nothing, and is let through without a review
 * (prologue-execution-rules.ts), so it must never share the `act__` prefix every action asks under.
 */
export const SUGGEST_TOOL_PREFIX = "molis-suggest-";
export const FIXED_SUGGEST = {
  description: internalPrompt("system:agent-host", "tool.offer",
    "Offer the person one of this round's action tools as a button, with its prepared input, when you suggest something they may want done but have not asked you to do. Nothing runs until they click it."),
  action: internalPrompt("system:agent-host", "tool.offer.action",
    "The name of the action tool to offer."),
  title: internalPrompt("system:agent-host", "tool.offer.title",
    "The button's words, verb first, at most 40 characters."),
  effect: internalPrompt("system:agent-host", "tool.offer.effect",
    "What clicking does in the person's words: which object, which key values."),
  input: internalPrompt("system:agent-host", "tool.offer.input",
    "The full prepared input, exactly as that action tool takes it."),
  editable: SUGGEST_FIELDS.editable, missing: SUGGEST_FIELDS.missing,
} as const;

/** Each main description and each parameter hint can be traced independently. A deferred tool
 * can appear in the SDK roster long before its parameter schema reaches a request. */
export const GATEWAY_GUIDES = {
  [GATEWAY_TOOLS.find]: {
    description: internalPrompt("system:agent-host", "tool.find",
      "Browse the capability catalog in this scope. Choose by identity, description, effects and input schema. Pass next_cursor as cursor to continue. If a single entry is returned as a text reference, read it with the indicated tool to get its schema and next_cursor."),
  },
  [GATEWAY_TOOLS.read]: {
    description: internalPrompt("system:agent-host", "tool.read",
      `Run a read-only capability with its exact identity from find-capabilities or a catalog. For auto skills listed in the methods catalog, call ${SKILLS_PROVIDER_ID} / ${skillCatalogActions.readBodies.capability_id} with {"refs":["s1"]} (or complete SkillSelection) and ${skillCatalogActions.readResource.capability_id} with {"ref":"s1","path":"..."}; weigh description, when_to_use, and when_not_to_use, read only what fits this task, most relevant first. The auto skills you pick share a text budget from this model's context window, with no fixed count; past it the rest are refused (over_limit) and the answer's cut says how many. User-named skills are already loaded and do not count.`),
    ...CAPABILITY_FIELDS,
  },
  [GATEWAY_TOOLS.change]: {
    description: internalPrompt("system:agent-host", "tool.change",
      "Request a change or retry a query refused with service.review_required. Supply the exact capability and input. The Host checks permissions and obtains any required review. Do not ask separately."),
    ...CAPABILITY_FIELDS,
  },
  [GATEWAY_TOOLS.direct]: {
    description: internalPrompt("system:agent-host", "tool.direct",
      "Use only for an entry marked change-reversible when the person requested that exact effect. The Host enforces permission and supports undo from the work. Use change-capability for other changes."),
    ...CAPABILITY_FIELDS,
  },
  [GATEWAY_TOOLS.suggest]: {
    description: internalPrompt("system:agent-host", "tool.suggest",
      "Offer a ready-to-run action button with its exact capability and prepared input when suggesting work the person has not asked to run yet. Nothing runs until clicked."),
    id: CAPABILITY_FIELDS.id, provider: CAPABILITY_FIELDS.provider, ...SUGGEST_FIELDS,
  },
  [DELEGATION_TOOLS.start]: {
    description: internalPrompt("system:agent-host", "tool.delegate",
      "Create one background assignment. The required top-level fields are title, brief and acceptance. Put source text in materials as [{title, text}]. This form is always asynchronous. The worker sees only the assignment and cannot delegate further. The Host enforces permissions and reviews."),
    title: internalPrompt("system:agent-host", "tool.delegate.title",
      "Short name of the sub-task, as the person would recognise it."),
    brief: internalPrompt("system:agent-host", "tool.delegate.brief",
      "What to do, with the context it needs. It does not see this conversation."),
    acceptance: internalPrompt("system:agent-host", "tool.delegate.acceptance",
      "How to tell it is done and right: what must exist and hold."),
    materials: internalPrompt("system:agent-host", "tool.delegate.materials",
      "Provide the text needed for this task. Long originals can be read by range."),
    character: internalPrompt("system:agent-host", "tool.delegate.character",
      "Optional: the id of one professional role from \"Available delegates\" when this part needs that role; omit to run as the Assistant."),
    requirements: internalPrompt("system:agent-host", "tool.delegate.requirements",
      "Optional: what the result must satisfy, one item each, when the person asked for several things or will want to go through the result item by item. The sub-task reports against each, the platform records which were verified, and the person can accept or return them one by one. Set requires_person only on an item the person said they want to look at themselves."),
    statement: internalPrompt("system:agent-host", "tool.delegate.statement",
      "One requirement, in one sentence."),
    expected: internalPrompt("system:agent-host", "tool.delegate.expected",
      "What should be seen when it holds."),
    event: internalPrompt("system:agent-host", "tool.delegate.event",
      "Optional: the event on the work line this sub-task is done for, exactly as the line read gave its subject. Leave it out when it belongs to no event on the line."),
    track: internalPrompt("system:agent-host", "tool.delegate.track",
      "Optional: true puts this sub-task on the work line as an event of its own, for work the person will want to follow (it makes something, or they said to keep an eye on it). Not together with for_event; leave both out for a passing errand, which then shows only in the background task panel."),
  },
  [DELEGATION_TOOLS.check]: {
    description: internalPrompt("system:agent-host", "tool.check",
      "Read the state, latest reply and results of all delegated works or the given work_ids. Results return automatically. Omit wait_seconds for an immediate update. Queued, paused and waiting tasks return immediately. Verify results against the acceptance criteria."),
    report: internalPrompt("system:agent-host", "tool.check.report",
      "Read the referenced report by UTF-16 offset. Follow next until null."),
  },
  [DELEGATION_TOOLS.follow]: {
    description: internalPrompt("system:agent-host", "tool.follow",
      "Answer an information request with work_id, pending_id and facts. Copy one exact passage per field from the original instruction or assigned text. Match a choice label exactly or, if allow_other is true, give the verbatim fact as free text. Leave unsupported questions for the person."),
    text: internalPrompt("system:agent-host", "tool.follow.text", "For corrections after completion use work_id and text."),
  },
  [DELEGATION_TOOLS.stop]: {
    description: internalPrompt("system:agent-host", "tool.stop",
      "Stop a delegated work that is no longer needed or keeps falling short."),
  },
  [DELIVERY_TOOLS.report]: {
    description: internalPrompt("system:agent-host", "tool.delivery",
      "Record what you deliver against the requirements you were handed, once your part is done and before your last reply: what you made or changed, and for each requirement what you checked, how, and what you saw. It is saved as it is and shown to the person; whether an item counts as verified is the platform's finding, not yours, so report an item that falls short as contradicts. After a follow-up, report again and name the requirements this round touched."),
    summary: internalPrompt("system:agent-host", "tool.delivery.summary",
      "What this delivery is, and from the second one on what changed."),
    touched: internalPrompt("system:agent-host", "tool.delivery.touched",
      "From the second delivery on: the ids of the requirements this round changed anything for."),
    method: internalPrompt("system:agent-host", "tool.delivery.method",
      "How it was checked."),
    observed: internalPrompt("system:agent-host", "tool.delivery.observed",
      "What was seen."),
    hands: internalPrompt("system:agent-host", "tool.delivery.hands",
      "True when the product was tried by hand, as opposed to an engineering check."),
    artifacts: internalPrompt("system:agent-host", "tool.delivery.artifacts",
      "Exact artifact versions that demonstrate the outcome."),
    commands: internalPrompt("system:agent-host", "tool.delivery.commands",
      "Commands the platform ran in this round that show it."),
  },
  [MEMORY_TOOLS.remember]: {
    description: internalPrompt("system:agent-host", "tool.remember",
      "Store a preference, project background, fact summary, or experience the person explicitly asked to keep as reference data (not standing project rules, procedures, or one-off choices). What they ask to keep is kept, a password included; erase-from-memory takes a passage out again. Pass expires_at for time-limited items and replaces to supersede an existing memory id. Report what was actually saved, its scope, or that it stayed a pending suggestion."),
    text: internalPrompt("system:agent-host", "tool.remember.text",
      "What to keep. When it appears verbatim (case, width, whitespace, quote style and one trailing period may differ) inside exactly one message the person sent in this work, that whole message is recorded directly as their own words, never a cut piece; a rewrite, or text found in none or in several of their messages, becomes a suggestion awaiting approval."),
    scope: internalPrompt("system:agent-host", "tool.remember.scope",
      "personal: the person’s memory across all partitions. project: only this partition (the current project or the personal space). character: only work carried by the current Character."),
    said: internalPrompt("system:agent-host", "tool.remember.said",
      "The person's exact message this rests on (pointer only; verified against the Host's saved copy)."),
    kind: internalPrompt("system:agent-host", "tool.remember.kind",
      "preference | convention (reference practice, not a project rule) | fact | experience. Default: preference (personal) or convention (project)."),
    replaces: internalPrompt("system:agent-host", "tool.remember.replaces",
      "Existing memory id to supersede, from list-memories or memory Context (Context scope user maps to personal)."),
    expires: internalPrompt("system:agent-host", "tool.remember.expires",
      "Future ISO 8601 timestamp with offset for time-limited items (today = 23:59:59 today, this week = the last day of the week at 23:59:59 according to the locale's week start, this month = month-end 23:59:59 in the situation's time zone). Omit for long-term."),
  },
  [MEMORY_TOOLS.list]: {
    description: internalPrompt("system:agent-host", "tool.memories",
      "List a page of kept memories (personal, project, Character) with id, scope, and complete text. Pass next_cursor as cursor to continue. Reference data only; listing does not mean applying. Use before forgetting or replacing, or when asked what is remembered."),
  },
  [MEMORY_TOOLS.forget]: {
    description: internalPrompt("system:agent-host", "tool.forget",
      "Switch off one memory by id (from list-memories) when asked or outdated. It stops being used but stays in memory settings (not deleted); report it as switched off. Use remember with replaces to correct an existing memory."),
  },
  [MEMORY_TOOLS.erase]: {
    description: internalPrompt("system:agent-host", "tool.erase",
      "Erase a passage (a password, a key, anything the person wants gone) from one of their memories by id (from list-memories), when they ask. Their asking is the consent: do it, then tell them which memory it was. The passage becomes •••• in a new copy; the old one and its earlier versions are cleared, and it cannot be undone."),
    passage: internalPrompt("system:agent-host", "tool.erase.passage",
      "The exact text to erase, as it appears in the memory."),
  },
  [MEMORY_TOOLS.propose]: {
    description: internalPrompt("system:agent-host", "tool.propose",
      "Suggest keeping reference data the person did not ask to store (recurring preference, project background, or experience). Never for one-off choices, secrets, standing rules, procedures, or items already kept, pending, or declined. At most one per round; report it as a suggestion awaiting approval, not saved."),
    text: internalPrompt("system:agent-host", "tool.propose.text",
      "What would be kept, one short self-contained sentence in the person's language."),
    scope: internalPrompt("system:agent-host", "tool.propose.scope",
      "personal: the person’s memory across all partitions. project: only this partition (the current project or the personal space)."),
    why: internalPrompt("system:agent-host", "tool.propose.why",
      "What in this work it rests on (e.g. they corrected the same thing twice)."),
    applies: internalPrompt("system:agent-host", "tool.propose.applies",
      "When it applies (situation, kind of work), so it is not used outside that."),
  },
} as const;
export const GATEWAY_PROMPTS = [...new Set([...Object.values(GATEWAY_GUIDES), FIXED_SUGGEST, ACTION_EFFECTS].flatMap(guide => Object.values(guide)))];
