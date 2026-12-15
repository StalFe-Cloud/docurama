import { getSessionUser } from "@/lib/auth";

/**
 * The way back into the portal from a public signing or download page, for a
 * visitor who is signed in to Docurama (a self-signer, or a member signing
 * their own envelope). The envelope's own workspace opens on the document;
 * another workspace's opens the account's home. Anonymous visitors get none.
 */
export type PortalReturn = { href: string; kind: "documents" | "workspace" };

export async function portalReturnFor(tenantId: string, code: string): Promise<PortalReturn | null> {
  const me = await getSessionUser().catch(() => null);
  if (!me) return null;
  return me.tenantId === tenantId
    ? { href: `/documents?code=${encodeURIComponent(code)}`, kind: "documents" }
    : { href: "/", kind: "workspace" };
}
