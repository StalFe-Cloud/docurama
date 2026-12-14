import type { Metadata } from "next";
import { BlogList } from "@/components/blog/blog-list";
export const dynamic = "force-dynamic";
// Result pages are endless combinations of words: crawl the articles, not the searches.
export const metadata: Metadata = {
  title: "Search the knowledge library | Docurama",
  robots: { index: false, follow: true },
  alternates: { canonical: "/blog/search" },
};
type Props = { searchParams: Promise<{ q?: string | string[]; page?: string | string[] }> };
export default async function BlogSearchPage({ searchParams }: Props) {
  const sp = await searchParams;
  const q = (Array.isArray(sp.q) ? sp.q[0] : sp.q) ?? "";
  const raw = Array.isArray(sp.page) ? sp.page[0] : sp.page;
  const page = raw && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
  return <BlogList q={q} page={page} />;
}
