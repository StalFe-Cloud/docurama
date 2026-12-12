import type { Metadata } from "next";
import { JoinCustomer } from "@/components/onboarding/join-customer";

export const metadata: Metadata = {
  title: "Your Docurama invitation",
  description: "Set up your Docurama access from your invitation.",
  robots: { index: false, follow: false }, // invitation links are private
};

/** /join/[token] - a customer invited by Docurama (src/lib/customer-invite.ts). */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <JoinCustomer token={token} />;
}
