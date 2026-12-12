/**
 * Email wording and branding for envelope mail (Settings > Personalization).
 *
 * Pure: no server imports, so the settings page previews exactly what is sent.
 * A template is plain text with {{placeholders}}. The HTML alternative escapes
 * every character of it, so neither a workspace template nor a document title
 * can inject markup into a recipient's inbox; the only markup is ours (logo,
 * paragraphs, one button for the link).
 */

export type EmailKind =
  | "invite" | "reminder" | "completed" | "copy"          // editable
  | "cc" | "signed" | "viewed" | "declined" | "sent"      // fixed wording
  | "expired" | "files"
  | "approve" | "approved" | "skipped" | "withdrawn" | "delegated"; // signing order

export const EDITABLE_EMAILS = ["invite", "reminder", "completed", "copy"] as const;
export type EditableEmail = (typeof EDITABLE_EMAILS)[number];

export const EMAIL_LABELS: Record<EditableEmail, { title: string; desc: string }> = {
  invite: { title: "Signature request email", desc: "Sent to each signer with their personal signing link." },
  reminder: { title: "Reminder email", desc: "Sent by manual and automated reminders to the signer whose turn it is." },
  completed: { title: "Completed notification email", desc: "Sent to the sender once every signer has signed." },
  copy: { title: "Documents copy email", desc: "Sent to every signer and copy recipient once everyone has signed: the signed document and the signature certificate, attached (Settings, Data & retention) and linked." },
};

export type EmailVars = Partial<Record<
  | "recipient.name" | "recipient.email" | "sender.name" | "sender.email" | "workspace.name"
  | "document.title" | "document.code" | "message" | "link" | "verify.link" | "signer.name" | "reason"
  | "files.until" | "sign.by" | "waiting.on" | "delegate.name",
  string
>>;

export const EMAIL_VARIABLES: { key: keyof EmailVars; desc: string }[] = [
  { key: "recipient.name", desc: "Name of the person receiving this email" },
  { key: "recipient.email", desc: "Their email address" },
  { key: "sender.name", desc: "Who sent the document" },
  { key: "sender.email", desc: "The sender's email address" },
  { key: "workspace.name", desc: "Your workspace (company) name" },
  { key: "document.title", desc: "Document title" },
  { key: "document.code", desc: "Public verification code (DOC-…)" },
  { key: "message", desc: "The sender's message, when there is one" },
  { key: "link", desc: "Signing link, or download link for copies" },
  { key: "verify.link", desc: "Public verification page for this document" },
  { key: "files.until", desc: "Completion emails: until when the download link works" },
  { key: "sign.by", desc: "Signing deadline (\"Please sign by\")" },
  { key: "waiting.on", desc: "Signing order: whose turn it is now" },
];

type Template = { subject: string; body: string; button?: string };

export const EMAIL_DEFAULTS: Record<EmailKind, Template> = {
  invite: {
    subject: "{{sender.name}} asks for your signature: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} ({{workspace.name}}) sent you \"{{document.title}}\" to sign electronically.\n\n{{message}}\n\nPlease sign by {{sign.by}}.\n\nOpen your personal signing link (unique to you, do not forward):\n{{link}}\n\nVerification code once completed: {{document.code}}",
    button: "Review and sign",
  },
  reminder: {
    subject: "Reminder: {{document.title}} is waiting for you",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} reminds you that \"{{document.title}}\" is waiting for you. Please respond by {{sign.by}}.\n\nYour personal link:\n{{link}}",
    button: "Open the document",
  },
  completed: {
    subject: "Completed: {{document.title}}",
    body: "Hello {{recipient.name}},\n\nEveryone has signed \"{{document.title}}\". It is sealed and can be verified by anyone with code {{document.code}}.\n\nThe signed document and its signature certificate stay on Docurama until {{files.until}}.\n\nOpen the document:\n{{link}}\n\nPublic verification:\n{{verify.link}}",
    button: "Open the document",
  },
  copy: {
    subject: "Your signed copy: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n\"{{document.title}}\" from {{workspace.name}} has been signed by everyone and sealed.\n\nYour files: the signed document, and its signature certificate as a separate file. Download them until {{files.until}}; after that date they are deleted from Docurama's servers, so keep your copies.\n{{link}}\n\nAnyone can verify the signatures with code {{document.code}}, even after the files are deleted:\n{{verify.link}}",
    button: "Download your files",
  },
  cc: {
    subject: "{{sender.name}} added you as a copy recipient: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} added you as a copy recipient for \"{{document.title}}\". No signature is required from you; you will receive the signed document once everyone has signed.\n\nVerification code: {{document.code}}",
  },
  signed: {
    subject: "{{signer.name}} signed {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} has signed \"{{document.title}}\". Now waiting on: {{waiting.on}}.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  viewed: {
    subject: "{{signer.name}} opened {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} opened \"{{document.title}}\" for the first time.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  declined: {
    subject: "{{signer.name}} declined to sign {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} declined to sign \"{{document.title}}\".\n\nReason: {{reason}}\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  expired: {
    subject: "Expired: {{document.title}} was not signed in time",
    body: "Hello {{recipient.name}},\n\nThe signing deadline of \"{{document.title}}\" passed before everyone signed, so it has expired and can no longer be signed. You can send it again from your documents.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  files: {
    subject: "Files of {{document.title}} will be deleted on {{files.until}}",
    body: "Hello {{recipient.name}},\n\nUnder your workspace's retention policy, the signed document and signature certificate of \"{{document.title}}\" will be deleted from Docurama on {{files.until}}. Everyone received them by email at completion. Download them now if you need another copy; the evidence record and code {{document.code}} keep verifying the signatures afterwards.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  approve: {
    subject: "{{sender.name}} asks for your approval: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} ({{workspace.name}}) asks you to review and approve \"{{document.title}}\". You approve or reject it; you do not sign it.\n\n{{message}}\n\nPlease respond by {{sign.by}}.\n\nOpen your personal link (unique to you, do not forward):\n{{link}}\n\nVerification code once completed: {{document.code}}",
    button: "Review and approve",
  },
  approved: {
    subject: "{{signer.name}} approved {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} has approved \"{{document.title}}\". Now waiting on: {{waiting.on}}.\n\n{{reason}}\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  skipped: {
    subject: "No longer needed: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} has completed the step you shared for \"{{document.title}}\", so nothing more is needed from you. Your link no longer works.\n\nVerification code once completed: {{document.code}}",
  },
  withdrawn: {
    subject: "Withdrawn: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} no longer needs you to act on \"{{document.title}}\": someone else does it instead. Your link no longer works.\n\n{{reason}}",
  },
  delegated: {
    subject: "{{signer.name}} forwarded {{document.title}} to {{delegate.name}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} forwarded \"{{document.title}}\" to {{delegate.name}}, who now acts in their place.\n\nReason: {{reason}}\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  sent: {
    subject: "Sent: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n\"{{document.title}}\" was sent for signature (verification code {{document.code}}). You will be notified as it progresses.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
};

export type EmailOverrides = Partial<Record<EditableEmail, { subject?: string; body?: string }>>;

export const MAX_SUBJECT = 200;
export const MAX_BODY = 5_000;

/** Parse and clamp the stored JSON; anything unusable falls back to the defaults. */
export function parseEmailOverrides(json: string | null | undefined): EmailOverrides {
  try {
    const raw = json ? JSON.parse(json) : {};
    const out: EmailOverrides = {};
    for (const kind of EDITABLE_EMAILS) {
      const t = raw?.[kind];
      if (!t || typeof t !== "object") continue;
      const subject = typeof t.subject === "string" ? t.subject.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_SUBJECT) : "";
      const body = typeof t.body === "string" ? t.body.replace(/\r\n/g, "\n").trim().slice(0, MAX_BODY) : "";
      if (subject || body) out[kind] = { ...(subject ? { subject } : {}), ...(body ? { body } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

const fill = (text: string, vars: EmailVars) =>
  text
    // A sentence that only exists to carry an absent value goes with it ("Please sign by .").
    .replace(/[^.\n]*\{\{\s*(sign\.by|files\.until|waiting\.on)\s*\}\}[^.\n]*[.:]?[ \t]*/gi, (m, key: string) => (vars[key as keyof EmailVars] ? m : ""))
    .replace(/\{\{\s*([a-z.]+)\s*\}\}/gi, (_m, key: string) => vars[key as keyof EmailVars] ?? "")
    // "Hello ," when the recipient has no real name.
    .replace(/^(Hello|Hi|Dear|Bonjour)[ \t]+,/gm, "$1,");

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Escaped text as HTML: line breaks kept, bare http(s) URLs made clickable (already escaped, so inert). */
const textHtml = (s: string) => escapeHtml(s)
  .replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" style="color:#0f2a66">${url}</a>`)
  .replace(/\n/g, "<br>");

export type RenderedEmail = { subject: string; text: string; html: string };

/**
 * Render one email. The signing or download link always reaches the
 * recipient: if a custom body leaves out {{link}}, it is appended.
 */
export function renderEmail(kind: EmailKind, vars: EmailVars, opts: { overrides?: EmailOverrides; logoUrl?: string | null; brandName?: string } = {}): RenderedEmail {
  const base = EMAIL_DEFAULTS[kind];
  const custom = (EDITABLE_EMAILS as readonly string[]).includes(kind) ? opts.overrides?.[kind as EditableEmail] : undefined;
  let body = custom?.body || base.body;
  if (vars.link && !/\{\{\s*link\s*\}\}/i.test(body)) body += "\n\n{{link}}";
  const subject = fill(custom?.subject || base.subject, vars).replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 250);
  const text = fill(body, vars).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";

  // HTML: the same text, escaped, as paragraphs; the link line becomes a button.
  const LINK_MARK = "\u0000LINK\u0000";
  const htmlSource = fill(body.replace(/\{\{\s*link\s*\}\}/gi, LINK_MARK), vars).replace(/\n{3,}/g, "\n\n").trim();
  const button = vars.link
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:8px 0"><tr><td style="border-radius:8px;background:#0f2a66">` +
      `<a href="${escapeHtml(vars.link)}" style="display:inline-block;padding:12px 22px;font:600 15px/1.2 Arial,sans-serif;color:#ffffff;text-decoration:none">${escapeHtml(base.button ?? "Open")}</a>` +
      `</td></tr></table><p style="margin:0 0 16px;font:12px/1.5 Arial,sans-serif;color:#667085;word-break:break-all">${escapeHtml(vars.link)}</p>`
    : "";
  const paragraphs = htmlSource.split(/\n{2,}/).map((para) => {
    if (para.includes(LINK_MARK)) {
      const [before, ...rest] = para.split(LINK_MARK).map((part) => part.trim());
      const after = rest.filter(Boolean).join(" ");
      return (before ? `<p style="margin:0 0 8px;font:15px/1.6 Arial,sans-serif;color:#101828">${textHtml(before)}</p>` : "") + button +
        (after ? `<p style="margin:0 0 16px;font:15px/1.6 Arial,sans-serif;color:#101828">${textHtml(after)}</p>` : "");
    }
    return `<p style="margin:0 0 16px;font:15px/1.6 Arial,sans-serif;color:#101828">${textHtml(para)}</p>`;
  }).join("");
  const brand = opts.logoUrl
    ? `<img src="${escapeHtml(opts.logoUrl)}" alt="${escapeHtml(opts.brandName ?? "")}" style="max-height:48px;max-width:200px;display:block">`
    : `<span style="font:700 18px Arial,sans-serif;color:#0f2a66">${escapeHtml(opts.brandName ?? "Docurama")}</span>`;
  const html =
    `<!doctype html><html><body style="margin:0;padding:24px;background:#f2f4f7">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px">` +
    `<tr><td style="padding:24px 28px 8px">${brand}</td></tr>` +
    `<tr><td style="padding:8px 28px 20px">${paragraphs}<!--docurama:attachments--></td></tr>` +
    `<tr><td style="padding:14px 28px;border-top:1px solid #eaecf0;font:12px/1.5 Arial,sans-serif;color:#667085">Sent with Docurama electronic signatures${vars["document.code"] ? ` · ${escapeHtml(vars["document.code"])}` : ""}</td></tr>` +
    `</table></body></html>`;
  return { subject, text, html };
}
