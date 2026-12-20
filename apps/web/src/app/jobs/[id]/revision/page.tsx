"use client";

import { useParams } from "next/navigation";
import { RevisionPage } from "@/components/revision/RevisionPage";

/** Marketing's Revision page of one post the Admin sent back (docs/comments/reference). */
export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <RevisionPage key={id} jobId={id} />;
}
