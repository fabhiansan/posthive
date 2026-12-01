import type { Metadata } from "next";

const docsSchema = {
  "@context": "https://schema.org",
  "@type": "TechArticle",
  name: "Lilt Documentation",
  description:
    "Complete documentation for Lilt — the open-source social media scheduler. Learn how to self-host, connect platforms, use the REST API, and integrate with Claude via MCP.",
  url: "https://posthive.co/docs",
  publisher: {
    "@type": "Organization",
    name: "Lilt",
    url: "https://posthive.co",
  },
  about: [
    { "@type": "SoftwareApplication", name: "Lilt" },
    { "@type": "Thing", name: "Social media scheduling" },
    { "@type": "Thing", name: "MCP server" },
    { "@type": "Thing", name: "Self-hosted social scheduler" },
  ],
};

export const metadata: Metadata = {
  title: "Lilt Docs — Self-Host, API & MCP Setup Guide",
  description:
    "Complete docs for Lilt — self-host with Docker, connect 14 platforms, use the REST API, and integrate Claude or ChatGPT via MCP server.",
  openGraph: {
    title: "Lilt Docs — Setup, Platforms & API Reference",
    description:
      "Self-host guide, platform setup, REST API, and MCP server reference for Lilt.",
    url: "https://posthive.co/docs",
    images: [
      {
        url: "/api/og?layout=docs&title=Lilt%20Docs&desc=API%2C%20MCP%20and%20platform%20guides.",
        width: 1200,
        height: 630,
        alt: "Lilt Docs — Setup, Platforms & API Reference",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Lilt Docs — Setup, Platforms & API Reference",
    description:
      "Self-host guide, platform setup, REST API, and MCP server reference for Lilt.",
    images: ["/api/og?layout=docs&title=Lilt%20Docs&desc=API%2C%20MCP%20and%20platform%20guides."],
  },
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(docsSchema) }}
      />
      {children}
    </>
  );
}
