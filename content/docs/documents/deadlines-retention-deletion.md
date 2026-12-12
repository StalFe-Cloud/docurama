---
title: Deadlines, Retention and Deletion
description: Sign-by dates, reminders and expiry; how long files and evidence are kept on each plan; deleting files now; legal holds; anonymisation that keeps signatures verifiable.
group: Documents
order: 3
tags: [retention, deadlines, gdpr, legal-hold, lifecycle]
---

# Deadlines, Retention and Deletion

Docurama keeps as little as it needs, for as long as you choose. Every party receives the signed document and the signature certificate by email at completion, so files do not have to stay on our servers. Settings live in **Settings → Data & retention**.

## Signing deadlines

Every document you send has a **sign by** date: 30 days after sending by default, or the date you pick in the send dialog (1 to 120 days). A chosen date ends at 23:59 Paris time.

- 3 days and 1 day before, the people whose turn it is get a reminder.
- At the deadline the document **expires**: nobody can sign it any more, and you are emailed. Send it again if you still need it.
- Before the deadline you can **extend** it from the document's details.

## How long files and evidence are kept

| Data | By default | You can choose |
| --- | --- | --- |
| Signed document and certificate | Deleted 7 days after signing | 1, 7, 30 or 90 days on every plan; up to 1 year on Business; 10 years or until deleted on Enterprise |
| Files of documents that expired, were declined or voided | Deleted 7 days after they ended | 1 to 30 days |
| Unsent drafts | Deleted 30 days after the last change | 7 to 90 days |
| Evidence record of a completed document | Kept 10 years, then anonymised | 5 or 10 years |
| Evidence record of a document that was not completed | Kept 1 year, then anonymised | 1 to 5 years |
| Email bodies in the delivery log | Cleared after 90 days (the log entry stays) | Not adjustable |

When files are about to be deleted under a period of 30 days or more, the sender is emailed 2 days before. Files are never deleted while the completion emails carrying them are still waiting to be sent.

**Delete files now**, in a completed document's details, removes its files at once.

## What stays after deletion

The **evidence record** stays: who took part, when and how they were verified, the audit trail, entered field values, the seal and its RFC 3161 timestamp. Anyone with the document's code can still verify the signatures, and the download link explains when and why the files were deleted.

## Anonymisation

At the end of the evidence period, names, email addresses, IP addresses, browser details, field values, signature images and the title are removed. The code, dates, status, document fingerprints, seal digest, timestamp and ledger entry stay, so verification still answers *sealed on this date, by two signers, with this timestamp*. The signature certificate, which carries the seal record inside it, still verifies too.

## Legal holds

An admin can place a legal hold on the whole workspace or on a single document. While a hold is in place nothing in its scope is deleted or anonymised. When it is released, anything that was due gets at least 2 more days.

## Changing the rules

New periods apply to documents created, sent or completed after the change; a shortened period never deletes anything with less than 2 days' notice. **Apply to earlier documents** brings older documents under the current rules, with at least 7 days before anything is deleted.
