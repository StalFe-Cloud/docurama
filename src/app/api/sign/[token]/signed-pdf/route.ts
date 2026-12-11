import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError } from "@/lib/serializers";
import { envelopeFile, pdfResponse, recordDownload, unavailable } from "@/lib/envelope-download";

/**
 * GET /api/sign/{token}/signed-pdf: the signed document, for links in emails
 * sent before the download page existed. Once the files are gone (or for a
 * browser that would rather see both files), the download page explains:
 * /d/{token}.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    if (!token || token.length > 256) return jsonError("This link is not valid.", 404);
    const recipient = await db.recipient.findUnique({
      where: { accessToken: token },
      select: { name: true, envelope: { select: {
        id: true, status: true, documentId: true, contractText: true, filesDeletedAt: true, sealedAt: true, tenant: { select: { status: true } },
      } } },
    });
    if (!recipient) return jsonError("This link is not valid.", 404);
    const e = recipient.envelope;
    if (e.tenant.status === "SUSPENDED") return jsonError("This document is not available.", 409);
    const page = new URL(`/d/${encodeURIComponent(token)}`, req.nextUrl.origin);
    if (e.filesDeletedAt) return NextResponse.redirect(page, 303);
    const blocked = unavailable(e);
    if (blocked) return blocked;
    const file = await envelopeFile(e.id, "document");
    if (file === "missing") return jsonError("The signed PDF is not available yet. Please try again in a moment.", 503);
    await recordDownload(e.id, recipient.name, "document", "with the signing link");
    return pdfResponse(file);
  } catch (error) {
    console.error("[sign signed-pdf]", error);
    return jsonError("Download failed", 500);
  }
}
