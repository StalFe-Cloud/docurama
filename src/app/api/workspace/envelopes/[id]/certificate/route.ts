import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/serializers";
import { envelopeFile, pdfResponse, recordDownload, unavailable } from "@/lib/envelope-download";

/** GET /api/workspace/envelopes/{idOrCode}/certificate: the signature certificate, a separate signed PDF. */
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await requireUser();
    if (!me.tenantId) return jsonError("No workspace membership for this account", 403);
    const { id } = await ctx.params;
    const e = await db.envelope.findFirst({
      where: { tenantId: me.tenantId, OR: [{ id }, { publicCode: id.toUpperCase() }] },
      select: { id: true, status: true, documentId: true, contractText: true, filesDeletedAt: true, sealedAt: true },
    });
    if (!e) return jsonError("Envelope not found", 404);
    const blocked = unavailable(e);
    if (blocked) return blocked;
    const file = await envelopeFile(e.id, "certificate");
    if (file === "missing") return jsonError("The certificate could not be produced; see the envelope's audit trail", 503);
    await recordDownload(e.id, `${me.firstName} ${me.lastName}`.trim() || me.email, "certificate", "from the workspace");
    return pdfResponse(file);
  } catch (error) {
    if (error instanceof Response) return error;
    console.error("[workspace certificate]", error);
    return jsonError("Download failed", 500);
  }
}
