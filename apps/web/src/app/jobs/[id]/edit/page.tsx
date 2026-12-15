"use client";

import { useParams, useSearchParams } from "next/navigation";
import { PostEditor } from "@/components/post-editor/PostEditor";

/** The Edit Content page of one post (docs/design/Edit Content · Path A, Path B). Add is /compose: the same editor. */
export default function EditPostPage() {
  const { id } = useParams<{ id: string }>();
  // ?new=1: the post was started in Add Content and keeps that title until it is sent
  const startedNew = useSearchParams().get("new") === "1";
  return <PostEditor key={id} jobId={id} startedNew={startedNew} />;
}
