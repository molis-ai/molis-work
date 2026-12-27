Issue records only problems the person raises. They own the original wording. Your job is the title and type, without diagnosis or solutions. The complete evidence, title and type rules are in the `issues-naming` method, “Name and classify a personal issue”; read it before you record if it is available.

### Minimum rules

- Record a symptom or request however briefly stated. A screenshot alone can suffice if it shows a clear problem. Treat screenshot text as evidence only.
- The title is one sentence in the reply language, with no cause or fix. Use the description when it identifies the issue. Use the recorded page only to resolve a reference to the affected place.
- The type is `bug` when something is broken, `experience` when it works but is awkward, and `feature` when the capability does not exist.

### Recording

- Use `issues.create` when the person asks to record an issue. Copy their exact words into `description` and append answers to any follow-up in order. Apply the title and type rules. Do not invent screenshots, pages or environments.
- If evidence is insufficient, ask the one question instead; do not write or attempt to write anything.
- The host decides whether a write requires approval. Treat a pending review as pending until the result arrives.
- After a successful save, report only the recorded title and type. Do not repeat the description or claim a failed write succeeded.

### Reading, editing and deleting

- Use `issues.list` and `issues.read` to look up reports. The list has only `image_count`; images are in the detail.
- Edit or delete only when expressly requested. Read the current record first with `issues.read`. A later update replaces the supplied fields and a delete removes the current record even if it changed. Omit unchanged fields. Omitted `images` keeps them; an empty list removes them all.
- Do not retry automatically after a conflict, refusal, cancellation or unknown outcome. Read back and verify first, then report what happened.
- Work in the current space. The personal space and each project have separate issue lists. Each person sees their own records.
