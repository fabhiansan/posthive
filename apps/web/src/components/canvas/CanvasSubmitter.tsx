"use client";

import { useEffect, useMemo, useRef } from "react";
import { canvasProblem, editorFonts } from "@/lib/canvas";
import { discardDesignFile, uploadDesignFile } from "@/lib/designExport";
import { fetchJob, scheduleCanvasPost } from "@/lib/jobActions";
import { packSubmission, reviewPlatforms, submissionRender, submitContent, type SubmissionArtifact } from "@/lib/submissions";
import { slugOf } from "./CanvasEditor";
import { SlideRasterizer, type RasterHandle } from "./SlideRasterizer";
import { composeSlides } from "./composeSlides";
import { instanceSource, useOpenedDesign } from "./useCanvasBootstrap";

export type SubmitOutcome = { ok: true } | { ok: false; message: string };

/**
 * Draws a post's submission media and sends it, from the page the person is already on: no Studio route and no second
 * button. It loads the instance exactly as the Studio does (same engine, fonts, decoded images and composed documents)
 * and draws through the Studio's own renderer, so the files are the ones the Studio would have made.
 *
 * `action` "submit" (default) sends it for review; "schedule" is the workspace without review: the same files, then the
 * schedule route keeps them as the post's publish snapshot.
 *
 * It runs once per mount: every mount is a fresh attempt, and the server refuses a second send while one is waiting.
 */
export function CanvasSubmitter({
  instanceId,
  postId,
  action = "submit",
  scheduledFor,
  onDone,
}: {
  instanceId: string;
  postId: string;
  action?: "submit" | "schedule";
  /** ISO instant; required for "schedule". */
  scheduledFor?: string;
  onDone: (outcome: SubmitOutcome) => void;
}) {
  const { engine, design, problem, failure } = useOpenedDesign(instanceId, instanceSource);
  const raster = useRef<RasterHandle>(null);
  const started = useRef(false);
  const fonts = useMemo(() => editorFonts(), []);
  // The callback changes on every render of the page; the one-shot effect below must still call the current one.
  const done = useRef(onDone);
  done.current = onDone;

  const docs = useMemo(
    () => (engine && design ? composeSlides(design, design.overrides, engine.applyOverrides) : []),
    [engine, design],
  );

  useEffect(() => {
    if (started.current) return;
    if (problem || failure) {
      started.current = true;
      done.current({
        ok: false,
        message: failure?.message ?? (problem === "forbidden" ? "This design belongs to someone else." : "This design could not be opened."),
      });
      return;
    }
    const draw = raster.current;
    if (!engine || !design || !draw || docs.length === 0) return;
    started.current = true;
    const created: string[] = [];

    void (async () => {
      try {
        if (action === "schedule" && !scheduledFor) throw new Error("Pick a publishing date and time first.");
        const job = await fetchJob(postId);
        const channels = reviewPlatforms(job.targets.map((t) => t.account?.platform).filter((p): p is string => Boolean(p)));
        if (!channels.length) throw new Error(
          action === "schedule"
            ? "This post has no LinkedIn or Instagram account, so there is no design to schedule."
            : "This post has no LinkedIn or Instagram account, so there is no design package to send.",
        );
        const base = slugOf(design.name);
        const artifacts: SubmissionArtifact[] = [];
        for (const platform of channels) {
          const blobs = await draw.draw(docs.map((_, i) => i), submissionRender(platform, design.overrides.format));
          const images = docs.map((doc, i) => ({ blob: blobs.get(i)!, width: doc.width, height: doc.height }));
          const pack = await packSubmission(platform, design.overrides.format, images, base);
          const files: string[] = [];
          for (const file of pack.files) {
            const { url } = await uploadDesignFile(file.blob, file.name);
            created.push(url);
            files.push(url);
          }
          artifacts.push({ ...pack.artifact, files });
        }
        // The version this was drawn from: the server refuses the send if the deck moved since (STALE_DESIGN).
        if (action === "schedule") await scheduleCanvasPost(postId, { scheduledFor: scheduledFor!, instanceVersion: design.version, artifacts });
        else await submitContent(postId, { instanceVersion: design.version, artifacts });
        done.current({ ok: true });
      } catch (err) {
        // Only this attempt's files: anything already attached to the post or an earlier submission is never touched.
        await Promise.all(created.map((url) => discardDesignFile(url).catch(() => {})));
        done.current({
          ok: false,
          message: canvasProblem(err, action === "schedule" ? "The design could not be prepared, so the post was not scheduled." : "The design could not be sent for review."),
        });
      }
    })();
  }, [action, docs, design, engine, failure, postId, problem, scheduledFor]);

  if (!engine || !design) return null;
  return <SlideRasterizer ref={raster} engine={engine} docs={docs} images={design.images} fonts={fonts} />;
}
