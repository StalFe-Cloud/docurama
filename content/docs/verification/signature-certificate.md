---
title: The Signature Certificate
description: What the separate signature certificate contains, how it is delivered with the signed document, and how anyone can check it, online or offline, even after the files are deleted.
group: Verification
order: 2
tags: [certificate, verification, pades, evidence]
---

# The Signature Certificate

Every signed document comes with a second PDF: its **signature certificate**. At completion both files are attached to the email every party receives, and both can be downloaded from the link in that email while the files are kept.

## What it contains

- The document: title, verification code, when it was sent and sealed, and the signing order.
- Each participant, in the order of the route: name, email, role (signer, approver or copy), step, what they did (*signed*, *approved*, *not needed*), when, how they proved who they were (email link, email code, SMS code or a matching signed-in account), and their adopted signature.
- The consent wording each signer accepted, by version and fingerprint.
- The full event timeline up to sealing.
- The SHA-256 fingerprints of the original document and of the signed document, so each file can be matched to the other.
- The seal digest and its RFC 3161 timestamp, with a QR code to the public verification page.

The certificate is digitally signed (PAdES) by the same seal identity as the signed document, and it carries the seal record (`seal-manifest.json`) and the timestamp token inside it as attached files.

## Checking a certificate

On the [verification page](/verify), drop the certificate onto **Check a signature certificate**. The page reads the seal record from inside the PDF, recomputes the seal digest, and compares it with the timestamp and the record kept by Docurama. It works after the files have been deleted and after the record has been anonymised.

Because the seal record and timestamp are inside the certificate, an auditor can also check it offline: extract `seal-manifest.json`, compute its SHA-256, and compare it with the seal digest printed on the certificate and with the hash in the RFC 3161 timestamp token.

The signed document itself is not a certificate: dropping it on the certificate check says it carries no Docurama seal record. Check the signed document by its fingerprint, or in any PDF reader, which shows its PAdES signature.

## Documents sealed before December 2026

Documents completed before the separate certificate existed have a single PDF with the certificate pages appended. They verify exactly as before.
