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
  | "approve" | "approved" | "skipped" | "withdrawn" | "delegated" // signing order
  | "stepdone" | "ccview"                                 // step notices
  | "question" | "answer" | "mention";                    // envelope conversation

export const EDITABLE_EMAILS = ["invite", "reminder", "completed", "copy"] as const;
export type EditableEmail = (typeof EDITABLE_EMAILS)[number];

export const EMAIL_LABELS: Record<EditableEmail, { title: string; desc: string }> = {
  invite: { title: "Signature request email", desc: "Sent to each signer with their personal signing link." },
  reminder: { title: "Reminder email", desc: "Sent by manual and automated reminders to the signer whose turn it is. {{message}} is the sender's personal note, when they write one." },
  completed: { title: "Completed notification email", desc: "Sent to the sender once every signer has signed." },
  copy: { title: "Documents copy email", desc: "Sent to every signer and copy recipient once everyone has signed: the signed document and the signature certificate, attached (Settings, Data & retention) and linked." },
};

export type EmailVars = Partial<Record<
  | "recipient.name" | "recipient.email" | "sender.name" | "sender.email" | "workspace.name"
  | "document.title" | "document.code" | "message" | "link" | "verify.link" | "signer.name" | "reason"
  | "files.until" | "sign.by" | "waiting.on" | "delegate.name" | "step.index" | "step.total",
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
  question: {
    subject: "{{signer.name}} has a question about {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} asked a question before signing \"{{document.title}}\":\n\n{{message}}\n\nAnswer it from the document page: your answer is emailed to them and shown on their signing page. Replying to this email reaches them directly, but is not recorded with the document.\n\nOpen the document:\n{{link}}",
    button: "Answer the question",
  },
  answer: {
    subject: "{{sender.name}} answered your question: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} answered your question about \"{{document.title}}\":\n\n{{message}}\n\nYour personal signing link:\n{{link}}",
    button: "Open the document",
  },
  mention: {
    subject: "{{sender.name}} mentioned you on {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} mentioned you in a team note on \"{{document.title}}\" ({{document.code}}):\n\n{{message}}\n\nTeam notes are visible to your workspace only.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  invite: {
    subject: "{{sender.name}} asks for your signature: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} ({{workspace.name}}) sent you \"{{document.title}}\" to sign electronically.\n\n{{message}}\n\nPlease sign by {{sign.by}}.\n\nOpen your personal signing link (unique to you, do not forward):\n{{link}}\n\nVerification code once completed: {{document.code}}",
    button: "Review and sign",
  },
  reminder: {
    subject: "Reminder: {{document.title}} is waiting for you",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} reminds you that \"{{document.title}}\" is waiting for you. Please respond by {{sign.by}}.\n\n{{message}}\n\nYour personal link:\n{{link}}",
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
    body: "Hello {{recipient.name}},\n\n{{signer.name}} has approved \"{{document.title}}\". Now waiting on: {{waiting.on}}.\n\nNote: {{reason}}\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  skipped: {
    subject: "No longer needed: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} has completed the step you shared for \"{{document.title}}\", so nothing more is needed from you. Your link no longer works.\n\nVerification code once completed: {{document.code}}",
  },
  withdrawn: {
    subject: "Withdrawn: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} no longer needs you to act on \"{{document.title}}\": someone else does it instead. Your link no longer works.\n\nReason: {{reason}}",
  },
  delegated: {
    subject: "{{signer.name}} forwarded {{document.title}} to {{delegate.name}}",
    body: "Hello {{recipient.name}},\n\n{{signer.name}} forwarded \"{{document.title}}\" to {{delegate.name}}, who now acts in their place.\n\nReason: {{reason}}\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  stepdone: {
    subject: "Step {{step.index}} of {{step.total}} completed: {{document.title}}",
    body: "Hello {{recipient.name}},\n\nStep {{step.index}} of {{step.total}} of \"{{document.title}}\" is complete, and the next step has started.\n\nNow waiting on: {{waiting.on}}.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
  ccview: {
    subject: "You can now view {{document.title}}",
    body: "Hello {{recipient.name}},\n\n{{sender.name}} added you as a copy recipient for \"{{document.title}}\". You can now view the document while it is being signed. No action is needed from you; you will receive the signed files once everyone has signed.\n\nYour view-only link (unique to you, do not forward):\n{{link}}\n\nVerification code once completed: {{document.code}}",
    button: "View the document",
  },
  sent: {
    subject: "Sent: {{document.title}}",
    body: "Hello {{recipient.name}},\n\n\"{{document.title}}\" was sent for signature (verification code {{document.code}}). You will be notified as it progresses.\n\nOpen the document:\n{{link}}",
    button: "Open the document",
  },
};

/** French versions of every email (same placeholders), used when the email's language is French. */
export const EMAIL_DEFAULTS_FR: Record<EmailKind, Template> = {
  question: {
    subject: "{{signer.name}} a une question sur {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a posé une question avant de signer « {{document.title}} » :\n\n{{message}}\n\nRépondez depuis la page du document : votre réponse lui est envoyée par e-mail et s'affiche sur sa page de signature. Répondre à cet e-mail lui parvient directement, mais n'est pas consigné avec le document.\n\nOuvrir le document :\n{{link}}",
    button: "Répondre à la question",
  },
  answer: {
    subject: "{{sender.name}} a répondu à votre question : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} a répondu à votre question sur « {{document.title}} » :\n\n{{message}}\n\nVotre lien de signature personnel :\n{{link}}",
    button: "Ouvrir le document",
  },
  mention: {
    subject: "{{sender.name}} vous a mentionné sur {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} vous a mentionné dans une note d'équipe sur « {{document.title}} » ({{document.code}}) :\n\n{{message}}\n\nLes notes d'équipe ne sont visibles que par votre espace.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  invite: {
    subject: "{{sender.name}} vous demande de signer : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} ({{workspace.name}}) vous a envoyé « {{document.title}} » à signer électroniquement.\n\n{{message}}\n\nMerci de signer avant le {{sign.by}}.\n\nOuvrez votre lien de signature personnel (il vous est propre, ne le transférez pas) :\n{{link}}\n\nCode de vérification une fois signé : {{document.code}}",
    button: "Relire et signer",
  },
  reminder: {
    subject: "Rappel : {{document.title}} vous attend",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} vous rappelle que « {{document.title}} » vous attend. Merci de répondre avant le {{sign.by}}.\n\n{{message}}\n\nVotre lien personnel :\n{{link}}",
    button: "Ouvrir le document",
  },
  completed: {
    subject: "Finalisé : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\nTout le monde a signé « {{document.title}} ». Le document est scellé et chacun peut le vérifier avec le code {{document.code}}.\n\nLe document signé et son certificat de signature restent sur Docurama jusqu'au {{files.until}}.\n\nOuvrir le document :\n{{link}}\n\nVérification publique :\n{{verify.link}}",
    button: "Ouvrir le document",
  },
  copy: {
    subject: "Votre exemplaire signé : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n« {{document.title}} » de {{workspace.name}} a été signé par tous et scellé.\n\nVos fichiers : le document signé, et son certificat de signature dans un fichier séparé. Téléchargez-les jusqu'au {{files.until}} ; ils sont ensuite supprimés des serveurs de Docurama, conservez donc vos copies.\n{{link}}\n\nChacun peut vérifier les signatures avec le code {{document.code}}, même après la suppression des fichiers :\n{{verify.link}}",
    button: "Télécharger vos fichiers",
  },
  cc: {
    subject: "{{sender.name}} vous a mis en copie : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} vous a mis en copie de « {{document.title}} ». Aucune signature ne vous est demandée ; vous recevrez le document signé une fois que tout le monde aura signé.\n\nCode de vérification : {{document.code}}",
  },
  signed: {
    subject: "{{signer.name}} a signé {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a signé « {{document.title}} ». En attente de : {{waiting.on}}.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  viewed: {
    subject: "{{signer.name}} a ouvert {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a ouvert « {{document.title}} » pour la première fois.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  declined: {
    subject: "{{signer.name}} a refusé de signer {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a refusé de signer « {{document.title}} ».\n\nMotif : {{reason}}\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  expired: {
    subject: "Expiré : {{document.title}} n'a pas été signé à temps",
    body: "Bonjour {{recipient.name}},\n\nLa date limite de signature de « {{document.title}} » est passée avant que tout le monde ait signé : le document a expiré et ne peut plus être signé. Vous pouvez le renvoyer depuis vos documents.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  files: {
    subject: "Les fichiers de {{document.title}} seront supprimés le {{files.until}}",
    body: "Bonjour {{recipient.name}},\n\nSelon la politique de conservation de votre espace, le document signé et le certificat de signature de « {{document.title}} » seront supprimés de Docurama le {{files.until}}. Chacun les a reçus par e-mail à la finalisation. Téléchargez-les maintenant si vous avez besoin d'une autre copie ; le dossier de preuve et le code {{document.code}} continuent de prouver les signatures ensuite.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  approve: {
    subject: "{{sender.name}} vous demande d'approuver : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} ({{workspace.name}}) vous demande de relire et d'approuver « {{document.title}} ». Vous l'approuvez ou le rejetez ; vous ne le signez pas.\n\n{{message}}\n\nMerci de répondre avant le {{sign.by}}.\n\nOuvrez votre lien personnel (il vous est propre, ne le transférez pas) :\n{{link}}\n\nCode de vérification une fois finalisé : {{document.code}}",
    button: "Relire et approuver",
  },
  approved: {
    subject: "{{signer.name}} a approuvé {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a approuvé « {{document.title}} ». En attente de : {{waiting.on}}.\n\nNote : {{reason}}\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  skipped: {
    subject: "Plus nécessaire : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a terminé l'étape que vous partagiez pour « {{document.title}} » : rien de plus n'est attendu de vous. Votre lien ne fonctionne plus.\n\nCode de vérification une fois finalisé : {{document.code}}",
  },
  withdrawn: {
    subject: "Retiré : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} n'a plus besoin que vous interveniez sur « {{document.title}} » : quelqu'un d'autre s'en charge. Votre lien ne fonctionne plus.\n\nMotif : {{reason}}",
  },
  delegated: {
    subject: "{{signer.name}} a transféré {{document.title}} à {{delegate.name}}",
    body: "Bonjour {{recipient.name}},\n\n{{signer.name}} a transféré « {{document.title}} » à {{delegate.name}}, qui agit désormais à sa place.\n\nMotif : {{reason}}\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  stepdone: {
    subject: "Étape {{step.index}} sur {{step.total}} terminée : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\nL'étape {{step.index}} sur {{step.total}} de « {{document.title}} » est terminée et l'étape suivante a commencé.\n\nEn attente de : {{waiting.on}}.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
  },
  ccview: {
    subject: "Vous pouvez maintenant consulter {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n{{sender.name}} vous a mis en copie de « {{document.title}} ». Vous pouvez maintenant consulter le document pendant sa signature. Aucune action ne vous est demandée ; vous recevrez les fichiers signés une fois que tout le monde aura signé.\n\nVotre lien de consultation (il vous est propre, ne le transférez pas) :\n{{link}}\n\nCode de vérification une fois finalisé : {{document.code}}",
    button: "Consulter le document",
  },
  sent: {
    subject: "Envoyé : {{document.title}}",
    body: "Bonjour {{recipient.name}},\n\n« {{document.title}} » a été envoyé pour signature (code de vérification {{document.code}}). Vous serez informé de son avancement.\n\nOuvrir le document :\n{{link}}",
    button: "Ouvrir le document",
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
    .replace(/[^.\n]*\{\{\s*(sign\.by|files\.until|waiting\.on|reason)\s*\}\}[^.\n]*[.:]?[ \t]*/gi, (m, key: string) => (vars[key as keyof EmailVars] ? m : ""))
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
export function renderEmail(kind: EmailKind, vars: EmailVars, opts: { overrides?: EmailOverrides; logoUrl?: string | null; brandName?: string; locale?: "en" | "fr" } = {}): RenderedEmail {
  const base = (opts.locale === "fr" ? EMAIL_DEFAULTS_FR : EMAIL_DEFAULTS)[kind];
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
    `<tr><td style="padding:14px 28px;border-top:1px solid #eaecf0;font:12px/1.5 Arial,sans-serif;color:#667085">${opts.locale === "fr" ? "Envoyé avec la signature électronique Docurama" : "Sent with Docurama electronic signatures"}${vars["document.code"] ? ` · ${escapeHtml(vars["document.code"])}` : ""}</td></tr>` +
    `</table></body></html>`;
  return { subject, text, html };
}
