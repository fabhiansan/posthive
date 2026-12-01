import type { Metadata } from "next";
import { BlogStickyCtaBanner } from "../../components/BlogStickyCtaBanner";

export const metadata: Metadata = {
  title: "Blog",
  description:
    "Product updates, creator guides, and insights from the Lilt team. Learn how to schedule smarter across Bluesky, Threads, Instagram, LinkedIn, and more.",
  openGraph: {
    title: "Lilt Blog — Updates & Insights",
    description:
      "Product updates, creator guides, and insights from the Lilt team.",
    url: "https://posthive.co/blog",
    images: [
      {
        url: "/api/og?layout=blog&title=Lilt%20Blog&desc=Guides%20on%20social%20media%20scheduling.",
        width: 1200,
        height: 630,
        alt: "Lilt Blog — Updates & Insights",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Lilt Blog — Updates & Insights",
    description:
      "Product updates, creator guides, and insights from the Lilt team.",
    images: ["/api/og?layout=blog&title=Lilt%20Blog&desc=Guides%20on%20social%20media%20scheduling."],
  },
};

export default function BlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <BlogStickyCtaBanner />
    </>
  );
}
