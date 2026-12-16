import { NextRequest } from "next/server";
import { frozenWorkspaceConsent } from "@/lib/consent-freeze";
import { createHash, randomBytes } from "crypto";
import { db } from "@/lib/db";
import { requireUser, recordAudit } from "@/lib/auth";
import { publicRecipient, isos, iso, envelopeRow, jsonError, jsonOk } from "@/lib/serializers";
import { getSettingsSection, postSettingsOp } from "@/lib/settings-handlers";
import { queueInvitations, queueReminders } from "@/lib/notify";
import { datesOnEnd, deadlineOnSend } from "@/lib/lifecycle";
import { foldForSearch } from "@/lib/search";
import { verifyEnvelopeCode } from "@/lib/verify";
import { dispatchEnvelopeEvent } from "@/lib/webhooks";
import { processOutbox } from "@/lib/mail";
import { EnvelopeQuotaError, currentAllowance, envelopeDeniedMessage, reserveEnvelopeAllowance } from "@/lib/billing";
import { requestOrigin } from "@/lib/onboarding";
import { parseSignerAuthMethod } from "@/lib/signing-policy";
import { SignerAuthError, maskPhone, resolveRecipientAuthMethods } from "@/lib/signer-auth";
import { RouteError, dueNow, parseStepRules } from "@/lib/routing";
import { asLocale, isLocale } from "@/lib/locale";
import { announceTurn, parseRecipientRole, parseStepRulesInput, parseViewStep, planRecipients, resolveNotifyEachStep, resolveRoutingMode, revealCopies } from "@/lib/route-send";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ section: string }> };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const me = await requireUser();
    const { section } = await ctx.params;
    const url = new URL(req.url);
    const q = url.searchParams;
    const search = foldForSearch(q.get("q") ?? "");
    const page = Math.max(1, Number(q.get("page") ?? 1));
    const perPage = Math.min(100, Math.max(5, Number(q.get("perPage") ?? 10)));
    const tenantId = me.tenantId;

    // Workspace context requires a tenant membership.
    if (
      ["envelopes", "templates", "settings", "overview", "settings-account", "settings-esign", "settings-notifications", "settings-personalization", "settings-sms", "settings-mcp", "settings-webhooks", "settings-retention"].includes(section) &&
      !tenantId
    ) {
      return jsonError("No workspace membership for this account", 403);
    }

    // Production settings sections (account security, eSign, notifications,
    // SMS gateway, MCP, webhooks) are served by the dedicated handlers module.
    if (["settings-account", "settings-esign", "settings-notifications", "settings-personalization", "settings-sms", "settings-mcp", "settings-webhooks", "settings-retention"].includes(section)) {
      return getSettingsSection(section, me);
    }

    switch (section) {
      case "overview": {
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
        const tenant = (await db.tenant.findUnique({ where: { id: tenantId! } }))!;
        const plan = await db.plan.findUnique({ where: { code: tenant.planCode } });
        const mySignWhere = signQueueWhere(me.email);
        const [sentThisMonth, completed, pending, awaitingMe, recent, mySignQueue] = await Promise.all([
          db.envelope.count({ where: { tenantId: tenantId!, createdAt: { gte: monthStart } } }),
          db.envelope.count({ where: { tenantId: tenantId!, status: "COMPLETED" } }),
          db.envelope.count({ where: { tenantId: tenantId!, status: { in: ["SENT", "PARTIALLY_SIGNED"] } } }),
          db.envelope.count({ where: mySignWhere }),
          db.envelope.findMany({
            where: { tenantId: tenantId! }, orderBy: { createdAt: "desc" }, take: 6,
            include: { recipients: true, createdBy: { select: { firstName: true, lastName: true } } },
          }),
          db.envelope.findMany({
            where: mySignWhere,
            orderBy: { createdAt: "desc" }, take: 5, include: { recipients: true, tenant: { select: { name: true } } },
          }),
        ]);
        const team = await db.member.findMany({
          where: { tenantId: tenantId! }, include: { user: true },
        });
        return jsonOk({
          plan: plan ? iso(plan) : null,
          tenant: iso(tenant),
          // Allowance incl. rollover (unused envelopes carried forward on
          // renewal, capped at one monthly allowance — src/lib/billing.ts).
          quota: await currentAllowance(tenantId!),
          kpis: { sentThisMonth, completed, pending, awaitingMe },
          recent: recent.map((e) => ({
            ...envelopeRow(e), createdBy: `${e.createdBy.firstName} ${e.createdBy.lastName}`,
            recipients: e.recipients.map(publicRecipient),
          })),
          mySignQueue: mySignQueue.map((e) => ({
            ...envelopeRow(e), tenantName: e.tenant.name, recipients: e.recipients.map(publicRecipient),
            signHref: ownSignHref(e.recipients, me.email),
          })),
          team: team.map((m) => ({
            id: m.id, role: m.role, name: `${m.user.firstName} ${m.user.lastName}`,
            email: m.user.email, status: m.user.status, totpEnabled: m.user.totpEnabled,
          })),
        });
      }

      case "envelopes": {
        const status = q.get("status");
        const where: Record<string, unknown> = { tenantId: tenantId! };
        if (status && status !== "ALL") where.status = status;
        // Title words, or the verification code that notification emails link to (?code=DOC-…).
        const rawQ = (q.get("q") ?? "").trim().toUpperCase();
        if (search) where.OR = [{ titleLower: { contains: search } }, ...(/^DOC-[A-Z0-9]{2,16}$/.test(rawQ) ? [{ publicCode: { startsWith: rawQ } }] : [])];
        const [total, rows, myQueue] = await Promise.all([
          db.envelope.count({ where }),
          db.envelope.findMany({
            where, orderBy: { createdAt: "desc" },
            skip: (page - 1) * perPage, take: perPage,
            include: { recipients: true, createdBy: { select: { firstName: true, lastName: true } } },
          }),
          db.envelope.findMany({
            where: signQueueWhere(me.email),
            include: { recipients: true, tenant: { select: { name: true } } },
          }),
        ]);
        return jsonOk({
          total, page, perPage,
          rows: rows.map((e) => ({
            ...envelopeRow(e), createdBy: `${e.createdBy.firstName} ${e.createdBy.lastName}`,
            recipients: e.recipients.map(publicRecipient),
          })),
          myQueue: myQueue.map((e) => ({
            ...envelopeRow(e), tenantName: e.tenant.name, recipients: e.recipients.map(publicRecipient),
            signHref: ownSignHref(e.recipients, me.email),
          })),
        });
      }

      case "envelope-detail": {
        const id = q.get("id")!;
        const e = await db.envelope.findFirst({
          where: { id, tenantId: tenantId! },
          include: {
            recipients: true,
            events: { orderBy: { at: "asc" } },
            tenant: { select: { name: true } },
            createdBy: { select: { firstName: true, lastName: true } },
            notes: { orderBy: { createdAt: "asc" } },
            messages: { orderBy: { createdAt: "asc" } },
          },
        });
        if (!e) return jsonError("Envelope not found in this workspace", 404);
        // Team notes and @mentions: members of this workspace only.
        const [members, myMembership] = await Promise.all([
          db.member.findMany({ where: { tenantId: tenantId!, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true, user: { select: { firstName: true, lastName: true } } } }),
          db.member.findFirst({ where: { tenantId: tenantId!, userId: me.id }, select: { role: true } }),
        ]);
        const canModerate = myMembership?.role === "OWNER" || myMembership?.role === "ADMIN";
        // WS9a fix: pick fields explicitly rather than spreading the relation-
        // loaded row, which would leak recipient accessTokens through iso(e).
        return jsonOk({
          envelope: {
            id: e.id, publicCode: e.publicCode, title: e.title, status: e.status,
            message: e.message, pages: e.pages, conformanceLevel: e.conformanceLevel,
            sha256: e.sha256, documentId: e.documentId,
            sealedAt: e.sealedAt?.toISOString() ?? null,
            completedAt: e.completedAt?.toISOString() ?? null,
            voidedAt: e.voidedAt?.toISOString() ?? null,
            voidReason: e.voidReason,
            createdAt: e.createdAt.toISOString(),
            lastRemindedAt: e.lastRemindedAt?.toISOString() ?? null,
            autoRemind: e.autoRemind, reminderCount: e.reminderCount,
            attestedAt: e.attestedAt?.toISOString() ?? null,
            attestStatus: e.attestStatus,
            verifiedSenderDomain: e.verifiedSenderDomain,
            createdBy: `${e.createdBy.firstName} ${e.createdBy.lastName}`,
            fields: e.fields ? JSON.parse(e.fields) : [],
            // Seal and the two sealed files (never their storage keys).
            sealFormat: e.sealFormat, sealTimestampAt: e.sealTimestampAt?.toISOString() ?? null, sealTimestampTsa: e.sealTimestampTsa,
            signedPdfLevel: e.signedPdfLevel, signedPdfSigner: e.signedPdfSigner, signedPdfSha256: e.signedPdfSha256,
            certificateSha256: e.certificateSha256, templateId: e.templateId,
            hasContractText: Boolean(e.contractText),
            separateCertificate: Boolean(e.certificateKey) && e.certificateKey !== "EMBEDDED",
            // Lifecycle (src/lib/lifecycle.ts).
            signingDeadline: e.signingDeadline?.toISOString() ?? null, endedAt: e.endedAt?.toISOString() ?? null,
            filesDeleteAt: e.filesDeleteAt?.toISOString() ?? null, filesDeletedAt: e.filesDeletedAt?.toISOString() ?? null,
            anonymiseAt: e.anonymiseAt?.toISOString() ?? null, anonymisedAt: e.anonymisedAt?.toISOString() ?? null,
            // Signing order (src/lib/routing.ts).
            routing: e.routing, stepRules: parseStepRules(e.stepRules), notifyEachStep: e.notifyEachStep,
          },
          tenantName: e.tenant.name,
          // Self-scoped: a signing link is the signer's private credential. It
          // is returned only for the caller's OWN pending recipient row (email
          // match), so senders and workspace members can never see, copy or QR
          // another person's link. Other signers get theirs by invitation mail.
          recipients: e.recipients.map((r) => ({
            ...publicRecipient(r),
            signLink:
              r.role !== "CC" && // a CC receives the completed copy — there is nothing to sign
              r.email.toLowerCase() === me.email.toLowerCase() &&
              ["SENT", "PARTIALLY_SIGNED"].includes(e.status) && ["PENDING", "DELIVERED"].includes(r.status)
                ? `/sign/${r.accessToken}`
                : null,
            phone: r.phone ? maskPhone(r.phone) : null,
          })),
          events: isos(e.events),
          // Signer questions with their answers (src/lib/envelope-conversation.ts).
          questions: e.messages.filter((m) => m.kind === "QUESTION").map((q) => ({
            id: q.id, recipientId: q.recipientId, authorName: q.authorName, body: q.body,
            createdAt: q.createdAt.toISOString(), answeredAt: q.answeredAt?.toISOString() ?? null,
            answers: e.messages.filter((a) => a.kind === "ANSWER" && a.questionId === q.id)
              .map((a) => ({ id: a.id, authorName: a.authorName, body: a.body, createdAt: a.createdAt.toISOString() })),
          })),
          notes: e.notes.map((n) => ({
            id: n.id, authorName: n.authorName, body: n.body, createdAt: n.createdAt.toISOString(),
            canDelete: n.authorId === me.id || canModerate,
          })),
          members: members.filter((m) => m.userId !== me.id).map((m) => ({ id: m.userId, name: `${m.user.firstName} ${m.user.lastName}`.trim() })),
        });
      }

      case "templates": {
        // WS9c: query accent-folded shadow column so "resiliation" matches "résiliation"
        const templateWhere = search
          ? { OR: [{ tenantId: tenantId! }, { isBuiltIn: true, tenantId: null }], AND: { OR: [{ nameLower: { contains: search } }, { category: { contains: foldForSearch(undefined) || search /* category is not folded yet, pass raw */ } }] } }
          : { OR: [{ tenantId: tenantId! }, { isBuiltIn: true, tenantId: null }] };
        const [rows, folders] = await Promise.all([
          db.template.findMany({
            where: search
              ? { OR: [{ tenantId: tenantId! }, { isBuiltIn: true, tenantId: null }], nameLower: { contains: search } }
              : { OR: [{ tenantId: tenantId! }, { isBuiltIn: true, tenantId: null }] },
            orderBy: { usageCount: "desc" },
          }),
          db.template.groupBy({ by: ["folder"], where: { OR: [{ tenantId: tenantId! }, { isBuiltIn: true, tenantId: null }] }, _count: true }),
        ]);
        void templateWhere; // suppress unused - will be removed when category folding is added
        return jsonOk({ rows: isos(rows), folders: folders.map((f) => ({ name: f.folder, count: f._count })) });
      }

      case "verify": {
        const code = (q.get("code") ?? "").trim().toUpperCase();
        if (!code) return jsonError("A verification code is required");
        // Honest verification states - never present an unsigned or modified
        // document as verified (src/lib/verify.ts).
        return jsonOk(await verifyEnvelopeCode(code));
      }

      case "settings": {
        // Profile, org, memberships, saved signatures, API keys, team - the
        // full production-settings base payload.
        return getSettingsSection("settings", me);
      }

      default:
        return jsonError(`Unknown section: ${section}`, 404);
    }
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("[workspace GET]", err);
    return jsonError("Failed to load data", 500);
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const me = await requireUser();
    const { section } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { op?: string; id?: string; data?: Record<string, unknown> };
    const op = body.op ?? "";
    const id = body.id ?? "";
    const data = body.data ?? {};
    const actor = `${me.firstName} ${me.lastName}`;
    const tenantId = me.tenantId;

    switch (section) {
      case "envelopes": {
        if (op === "send") {
          const title = String(data.title ?? "").trim();
          const recipients = Array.isArray(data.recipients) ? (data.recipients as { name?: string; email?: string; role?: string; step?: unknown; viewStep?: unknown; verification?: unknown }[]) : [];
          if (!title) return jsonError("Document title is required");
          const valid = recipients.filter((r) => r.email && String(r.email).includes("@"));
          if (valid.length === 0) return jsonError("At least one valid recipient email is required");
          // Per-signer verification from Manage Signers; omitted = workspace default.
          if (valid.some((r) => parseSignerAuthMethod(r.verification) === null)) return jsonError("Unknown verification method for a recipient");
          const allowance = await currentAllowance(tenantId!);
          const tenant = await db.tenant.findUnique({ where: { id: tenantId! } });
          if (allowance.used >= allowance.total) {
            return jsonError(`Monthly envelope quota reached (${allowance.used}/${allowance.total}). Unused envelopes roll over on renewal, or upgrade your plan to send more.`, 402);
          }

          // WS3: accept documentId or templateId for real page count and SHA-256
          const documentId = typeof data.documentId === "string" ? data.documentId : undefined;
          const templateId = typeof data.templateId === "string" ? data.templateId : undefined;
          let realPageCount = 1;
          let realSha256: string | undefined;
          let contractText: string | null = null;
          if (documentId) {
            const doc = await db.document.findFirst({ where: { id: documentId, tenantId: tenantId! } });
            if (!doc) return jsonError("Document not found in this workspace", 404);
            realPageCount = doc.pageCount;
            realSha256 = doc.sha256;
          } else if (templateId) {
            const tpl = await db.template.findFirst({
              where: { id: templateId, OR: [{ tenantId: tenantId! }, { isBuiltIn: true }] },
            });
            if (tpl) {
              realPageCount = tpl.pages;
              contractText = tpl.bodyMarkdown || null;
              await db.template.update({
                where: { id: tpl.id },
                data: { usageCount: { increment: 1 }, lastUsedAt: new Date() },
              });
            }
          }

          const code = `DOC-${randomBytes(4).toString("hex").toUpperCase()}`;

          // Signing links are absolute; derive the public origin from the
          // request so invitations carry the right host in any deployment.
          const origin = requestOrigin(req);

          // WS9e: atomic transaction - a mid-loop failure cannot leave an envelope
          // in SENT with partial recipients.
          const env = await db.$transaction(async (tx) => {
            const reservation = await reserveEnvelopeAllowance(tenantId!, tx);
            if (!reservation) throw new EnvelopeQuotaError(await envelopeDeniedMessage(tx, tenantId!));
            const fieldsJson = Array.isArray(data.fields) && data.fields.length > 0 ? JSON.stringify(data.fields) : null;
            const locale = isLocale(data.locale) ? data.locale : asLocale((await tx.tenant.findUnique({ where: { id: tenantId! }, select: { locale: true } }))?.locale);
            const consentSnapshot = await frozenWorkspaceConsent(tx, tenantId!, locale);
            const signingDeadline = await deadlineOnSend(tx, tenantId!, new Date());
            // Signing order (src/lib/route-send.ts): the first step is invited now, later steps in turn.
            const routing = await resolveRoutingMode(tx, tenantId!, data.routing);
            let planned: ReturnType<typeof planRecipients>;
            try {
              planned = planRecipients(routing, valid.map((r) => ({
                name: String(r.name ?? r.email), email: String(r.email).toLowerCase(), role: parseRecipientRole(r.role),
                step: typeof r.step === "number" ? r.step : undefined,
                viewStep: parseRecipientRole(r.role) === "CC" ? parseViewStep(r.viewStep) : null,
              })), parseStepRulesInput(data.stepRules), new Date());
            } catch (error) {
              throw error instanceof RouteError ? jsonError(error.message) : error;
            }
            const notifyEachStep = await resolveNotifyEachStep(tx, tenantId!, data.notifyEachStep);
            const envelope = await tx.envelope.create({
              data: {
                locale, routing, stepRules: Object.keys(planned.rules).length ? JSON.stringify(planned.rules) : null, notifyEachStep,
                publicCode: code, title, titleLower: foldForSearch(title), signingDeadline,
                tenantId: tenantId!, createdById: me.id, documentId,
                templateId, // evidence chain: which template produced this envelope
                status: "SENT", message: String(data.message ?? ""),
                pages: realPageCount, sha256: realSha256,
                fields: fieldsJson, contractText, consentSnapshot,
              },
            });
            // WS9b: signing tokens are cryptographically random, not derived from
            // the envelope id. Each token is 32 bytes of entropy encoded as base64url.
            const methods = await resolveRecipientAuthMethods(tx, tenantId!, planned.recipients.map((r, i) => ({
              role: r.role, verification: parseSignerAuthMethod(valid[i].verification) ?? undefined,
            }))).catch((error) => { throw error instanceof SignerAuthError ? jsonError(error.message, error.status) : error; });
            await tx.recipient.createMany({
              data: planned.recipients.map((r, i) => ({
                envelopeId: envelope.id, name: r.name, email: r.email, role: r.role, authMethod: methods[i],
                order: i + 1, step: r.step, status: r.status, invitedAt: r.invitedAt, accessToken: r.accessToken,
                viewFromStep: r.viewFromStep,
              })),
            });
            // Invitations (and copy notices) into the mail outbox for the first
            // step, each carrying the person's unique link (/sign/{token}), in the
            // workspace's wording (src/lib/notify.ts).
            const now1 = planned.recipients.filter((r) => r.status === "PENDING");
            await queueInvitations(tx, { tenantId: tenantId!, publicCode: code, title, message: envelope.message, createdBy: me, signingDeadline, locale },
              now1, { origin });
            const firstActors = now1.filter((r) => r.role !== "CC");
            await announceTurn(tx, tenantId!, { publicCode: code, title }, firstActors[0]?.step ?? 1, firstActors);
            // WS9f: record what actually happened — invitations are queued in
            // the outbox; the ledger does not claim SMTP delivery.
            await tx.envelopeEvent.createMany({
              data: [
                { envelopeId: envelope.id, actor, action: "CREATED", detail: "Document prepared in Builder" },
                { envelopeId: envelope.id, actor: "Docurama", action: "SENT", detail: `Signing invitations queued for ${valid.length} recipient${valid.length > 1 ? "s" : ""}` +
                  (notifyEachStep ? ". The sender is emailed as each step completes" : "") },
              ],
            });
            await revealCopies(tx, { ...envelope, createdBy: me }, planned.recipients.filter((r) => r.role === "CC" && r.invitedAt), { origin, now: new Date(), stepIndex: 1 });
            return envelope;
          });

          // Webhooks + mail are post-commit side effects: the envelope send
          // itself never depends on an SMTP relay or a customer endpoint
          // being up (same policy as the transparency append).
          void dispatchEnvelopeEvent(tenantId!, "envelope.sent", {
            code, title, status: "SENT",
            recipientCount: valid.length,
            recipients: valid.map((r) => ({ name: String(r.name ?? r.email), email: String(r.email).toLowerCase(), role: r.role === "CC" ? "CC" : "SIGNER" })),
          }).catch(() => undefined);
          void processOutbox(20).catch(() => undefined);

          return jsonOk({ ok: true, message: `Sent to ${valid.length} recipient${valid.length > 1 ? "s" : ""} - code ${code}` });
        }
        if (op === "remind") {
          const e = await db.envelope.findFirst({ where: { id, tenantId: tenantId! }, include: { recipients: true } });
          if (!e) return jsonError("Envelope not found", 404);
          if (!["SENT", "PARTIALLY_SIGNED"].includes(e.status)) return jsonError("Reminders can only be sent for active envelopes");
          // Anti-spam throttle - the original UI allowed unlimited reminder spam.
          if (e.lastRemindedAt && Date.now() - e.lastRemindedAt.getTime() < 6 * 3600000) {
            return jsonError("A reminder was already sent recently - please wait before sending another.");
          }
          const pending = dueNow(e.recipients, parseStepRules(e.stepRules));
          if (!pending.length) return jsonError("Nobody is waiting to sign or approve right now");
          const queued = await queueReminders(db, { tenantId: tenantId!, publicCode: e.publicCode, title: e.title, createdBy: me, signingDeadline: e.signingDeadline, locale: e.locale }, pending, { origin: requestOrigin(req) });
          await db.envelope.update({ where: { id }, data: { lastRemindedAt: new Date(), reminderCount: { increment: 1 } } });
          await db.envelopeEvent.create({ data: { envelopeId: id, actor, action: "REMINDED", detail: `${queued} reminder email(s) queued` } });
          void dispatchEnvelopeEvent(tenantId!, "reminder.sent", { code: e.publicCode, title: e.title, status: e.status }).catch(() => undefined);
          void processOutbox(20).catch(() => undefined);
          return jsonOk({ ok: true, message: "Reminder sent" });
        }
        if (op === "void") {
          const reason = String(data.reason ?? "").trim();
          if (!reason) return jsonError("A void reason is required");
          const e = await db.envelope.findFirst({ where: { id, tenantId: tenantId! } });
          if (!e) return jsonError("Envelope not found", 404);
          if (["COMPLETED", "VOIDED", "DECLINED", "EXPIRED"].includes(e.status)) return jsonError("This envelope can no longer be voided");
          const voidedAt = new Date();
          await db.envelope.update({ where: { id }, data: { status: "VOIDED", voidedAt, voidReason: reason, ...(await datesOnEnd(db, tenantId!, voidedAt)) } });
          await db.envelopeEvent.create({ data: { envelopeId: id, actor, action: "VOIDED", detail: reason } });
          await recordAudit({ actor, actorRole: me.role, action: "envelope.voided", resource: `envelope:${e.publicCode}`, severity: "WARNING", tenantName: me.tenantName, detail: reason });
          void dispatchEnvelopeEvent(tenantId!, "envelope.voided", { code: e.publicCode, title: e.title, status: "VOIDED", reason }).catch(() => undefined);
          return jsonOk({ ok: true, message: "Envelope voided" });
        }
        return jsonError("Unsupported operation");
      }

      case "templates": {
        if (op === "create") {
          const name = String(data.name ?? "").trim();
          if (!name) return jsonError("Template name is required");
          const slug = `t-${sha(name + Date.now()).slice(0, 10)}`;
          await db.template.create({
            data: {
              tenantId: tenantId!, name, nameLower: foldForSearch(name),
              description: String(data.description ?? ""),
              category: String(data.category ?? "General"), pages: Number(data.pages ?? 1), publicSlug: slug,
            },
          });
          return jsonOk({ ok: true, message: `Template "${name}" created` });
        }
        if (op === "use") {
          const t = await db.template.findFirst({
            where: { id, OR: [{ tenantId: tenantId! }, { isBuiltIn: true }] },
          });
          if (!t) return jsonError("Template not found", 404);
          await db.template.update({ where: { id: t.id }, data: { usageCount: { increment: 1 }, lastUsedAt: new Date() } });
          return jsonOk({
            ok: true,
            message: `Starting a new envelope from “${t.name}”`,
            template: {
              id: t.id,
              name: t.name,
              category: t.category,
              pages: t.pages,
              bodyMarkdown: t.bodyMarkdown,
              fields: t.fields ? JSON.parse(t.fields) : [],
            },
          });
        }
        if (op === "delete") {
          const t = await db.template.findFirst({ where: { id, tenantId: tenantId! } });
          if (!t) return jsonError("Template not found", 404);
          await db.template.delete({ where: { id } });
          return jsonOk({ ok: true, message: `Template “${t.name}” deleted` });
        }
        return jsonError("Unsupported operation");
      }

      case "settings": {
        // All workspace settings mutations (profile, signatures, orgs, 2FA,
        // sessions, domains, certificates, TSA, eSign, notifications, SMS,
        // API keys, MCP) live in the dedicated handlers module.
          // Personal two-factor setup needs no workspace (platform admins have none).
          if (!tenantId && !(op === "org.create" && me.role === "PLATFORM_ADMIN") && !op.startsWith("2fa.")) return jsonError("No workspace membership for this account", 403);
        return postSettingsOp(me, { op, id, data }, req);
      }

      default:
        return jsonError(`Unknown section: ${section}`, 404);
    }
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof EnvelopeQuotaError) return jsonError(err.message, 402);
    console.error("[workspace POST]", err);
    return jsonError("Operation failed", 500);
  }
}

/**
 * Envelopes this account can act on now, in any workspace: its own signer or
 * approver turn (invited or opened; a copy has nothing to sign), the envelope
 * still open, its workspace not suspended and its deadline not passed (the
 * worker expires it on its next pass). The home banner, the "Awaiting me"
 * count and the Documents queue all use this, so they agree.
 */
function signQueueWhere(email: string) {
  return {
    status: { in: ["SENT", "PARTIALLY_SIGNED"] },
    tenant: { status: { not: "SUSPENDED" } },
    OR: [{ signingDeadline: null }, { signingDeadline: { gt: new Date() } }],
    recipients: { some: { email, role: { in: ["SIGNER", "APPROVER"] }, status: { in: ["PENDING", "DELIVERED"] } } },
  };
}

/**
 * The caller's OWN signing link on an envelope of its queue (email match, as
 * for `signLink` in the envelope detail): the queue opens the signing page,
 * which still asks for the signer's second factor. Never another person's link.
 */
function ownSignHref(recipients: { email: string; role: string; status: string; accessToken: string }[], email: string): string | null {
  const mine = recipients.find((r) =>
    r.email.toLowerCase() === email.toLowerCase() && r.role !== "CC" && ["PENDING", "DELIVERED"].includes(r.status));
  return mine ? `/sign/${encodeURIComponent(mine.accessToken)}` : null;
}
