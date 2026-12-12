---
title: Document Verification Portal
description: How public verification works on verify.docurama.eu without requiring an account.
group: Verification
order: 1
tags: [verification, public, pades]
---

# Document Verification Portal

The verification portal at `verify.docurama.eu` allows any recipient, counterparty or auditor to verify the authenticity of a sealed document using its public code.

## Verification States

When a code is queried, the seal is recomputed from the records and the engine returns one of these states:

| Status | Meaning |
| --- | --- |
| `VERIFIED` | The records match what was sealed: document, signers, signing order, audit trail and field values, with the timestamp. |
| `INTEGRITY_FAILED` | A record changed after sealing; the affected parts are named and no signer list is shown. |
| `VERIFIED_ATTESTED` | Sealed on a self-hosted instance that pushed its signed fingerprint. |
| `NOT_SEALED` | The document exists but is still being signed, or is a draft. |
| `VOIDED` | The sender voided it before completion. |
| `NOT_FOUND` | No document matches this code. |

Signers appear with masked email addresses (`c•••@example.com`). When the files were deleted under the retention policy, or the record anonymised, the page says so and still verifies the seal.

## Checking a file

**The signature certificate.** Drop it on **Check a signature certificate**: the seal record inside it is checked against its timestamp and Docurama's record. See [The Signature Certificate](/docs/verification/signature-certificate).

**The signed document.** The verification page shows the SHA-256 fingerprint of the signed PDF. Compare it with your copy:

```bash
sha256sum signed-contract.pdf
```

Any PDF reader also shows the document's PAdES signature.
