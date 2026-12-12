---
title: Signing Order
description: Send to everyone at once, one after another, or in custom steps with "any one of" rules; approvers, copy recipients, presets, replacing a recipient and delegation.
group: Documents
order: 2
tags: [signing-order, routing, approvers, workflow]
---

# Signing Order

Every envelope has a signing order. It decides who is emailed when, who may act, and when the document is complete. You choose it in the send dialog (or in the Document Builder) under **Signing order**; your workspace default lives in **Settings → E-signature**.

## The three ways to route a document

| Signing order | Who is emailed, and when |
| --- | --- |
| **Everyone at once** | Every signer and approver is emailed when you send. They act in any order. |
| **One after another** | Only the first person is emailed. Each next person is emailed when the one before them has finished, in the order listed. |
| **Custom steps** | You group people into steps. People in the same step act at the same time; the steps run in order. |

In custom steps, each step with more than one person has a rule:

- **Everyone**: the step is done when all of its people have acted.
- **Any one of them**: the step is done as soon as one of them acts. The others are marked *not needed*, their link stops working, and they get a short email saying nothing more is needed from them.

Example: both parties sign together (step 1, everyone), then any one of two directors countersigns (step 2, any one of them), then finance approves (step 3).

Move a person to another step by dragging them to another lane, or with the step menu next to their name. The line under the lanes always says exactly what will happen, for example *1. all of Ann, Ben → 2. any one of Dora, Dan → 3. Rita*.

## Roles

| Role | What they do |
| --- | --- |
| **Signs** | Reviews the document, fills in the fields placed for them, and signs. |
| **Approves** | Reviews the document and approves or rejects it, with an optional note. No signature and no fields. |
| **Gets a copy** | Receives a notice when you send and the signed files at the end. Outside the signing order. |

A rejection by an approver, like a decline by a signer, stops the document for everyone, and you are told why.

## What signers see

The signing page shows the route and where things stand. Someone who opens their link before their turn sees *It is not your turn to sign yet · Step 1 of 3 · waiting on Ann Martin, Ben Petit* and is emailed when their turn comes. After signing, they see who is next.

## Reminders follow the turn

Manual reminders, automatic reminders and the deadline reminders (3 days and 1 day before the sign-by date) go only to the people whose turn it is. People in later steps are never reminded about a document they have not been invited to yet.

## Presets

Save a route you use often (for example *Client, then countersign*) with **Save as preset** in the send dialog. Anyone in the workspace can apply it to the people listed, in order, with **Apply a preset**. Presets store roles and steps, never names or addresses. Manage them in **Settings → E-signature**.

## Replacing a recipient

In a document's details, **Replace** appears next to anyone who has not acted yet. The new person takes the same place in the signing order with a new private link; the fields placed for the previous person move to them. If the previous person already had a link, it stops working and they are told. Replacements are recorded in the audit trail.

## Delegation

When an admin switches on **Let recipients forward a document to a colleague** (Settings → E-signature, off by default), a signer or approver whose turn it is can forward the document to someone else, with a reason. You are emailed who and why, and the audit trail records it.

## Evidence

The seal (format `docurama-seal/3`) covers the signing order: the mode, each recipient's step and role, and which steps needed only one person. Changing any of it after signing makes verification fail. The signature certificate lists each participant by step, with *signed*, *approved* or *not needed*.

Webhooks: `recipient.turn` fires each time someone's step starts, and `envelope.approved` when an approver approves. See [Webhooks](/docs/webhooks).
