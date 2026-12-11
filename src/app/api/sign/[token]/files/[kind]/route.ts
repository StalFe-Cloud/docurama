import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { jsonError } from "@/lib/serializers";
import { envelopeFile, isFileKind, pdfResponse, recordDownload, unavailable } from "@/lib/envelope-download";

/**
 * GET /api/sign/{token}/files/{document|certificate}: every signer, approver
 * and copy recipient of a completed envelope downloads both files with their
 * own link, until the files are deleted under the sender's retention policy.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string; kind: string }> }) {
  try {
    const { token, kind } = await ctx.params;
    if (!token || token.length > 256 || !isFileKind(kind)) return jsonError("This link is not valid.", 404);
    const recipient = await db.recipient.findUnique({
      where: { accessToken: token },
      select: { name: true, envelope: { select: {
        id: true, status: true, documentId: true, contractText: true, filesDeletedAt: true, sealedAt: true, tenant: { select: { status: true } },
      } } },
    });
    if (!recipient) return jsonError("This link is not valid.", 404);
    const e = recipient.envelope;
    if (e.tenant.status === "SUSPENDED") return jsonError("This document is not available.", 409);
    const blocked = unavailable(e);
    if (blocked) return blocked;
    const file = await envelopeFile(e.id, kind);
    if (file === "missing") return jsonError("The file is not available yet. Please try again in a moment.", 503);
    await recordDownload(e.id, recipient.name, kind, "with the recipient's link");
    return pdfResponse(file, req.nextUrl.searchParams.get("view") === "1" ? "inline" : "attachment");
  } catch (error) {
    console.error("[sign files]", error);
    return jsonError("Download failed", 500);
  }
}
