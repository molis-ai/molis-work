---
name: redact
summary: "Replace sensitive details in the selected scope with [REDACTED]."
description: "Produce a Markdown copy with contact details, financial and identity information or a wider range of sensitive details masked."
when_to_use: "The reader needs a copy with selected sensitive details removed."
when_not_to_use: "The material must be sanitized locally before any model can receive it."
applies_to: both
---

# Redact sensitive information

Keep the source language and use Markdown. Replace each item in the selected scope with `[REDACTED]`.

## contact

Mask contact details such as phone numbers, email addresses and postal addresses.

## ids

Mask amounts, identity document numbers, account numbers and similar identifiers.

## all

Mask sensitive names, phone numbers, email addresses, secrets and amounts.
