---
name: skill-authoring
summary: "Write or improve a Skill so an AI picks it at the right time and can follow it."
description: "Shape a Skill's name, when to use it and when not to, and a body of what to find out first, numbered steps, the result and checkable done criteria. Use it when drafting, revising or reviewing a Skill."
when_to_use: "Someone wants to write a new Skill, improve one, or understand why a Skill is not picked or not followed."
when_not_to_use: "Carrying out the work a Skill describes."
applies_to: assistant
---

# Writing a Skill

A Skill is a way of working written for an AI: the AI picks it by its description and when to use it, then follows its body.

- **Name**: say what it produces, in a few words, without words such as "skill" or "assistant".
- **Description and when to use**: name the concrete occasions and what the person would say, so an AI can tell whether a task calls for it.
- **When not to use**: the cases easily confused with it. Leave it out when there are none.
- **Body**: instructions to an AI, in the imperative, without pleasantries.
  1. Find out first: what to confirm before starting.
  2. Method: numbered steps, one action each.
  3. Result: what is delivered, and in what form.
  4. Done when: criteria that can be checked one by one.
- A step that sends, spends, publishes or deletes something says which authorization it needs. The platform lets it through on the permissions already given, so do not write it as a stop for approval every time.
- Do not invent tools, accounts, files or numbers. Put what is unknown under "Find out first" as something to ask.
- Keep placeholders that start with `~~`, such as `~~project tracker`: each stands for a service the person connects.
- Write plainly and concisely, without internal architecture terms or filler.
