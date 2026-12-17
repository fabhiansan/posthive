"use client";

import { useRef, useState, type DragEvent } from "react";
import { CloudUploadIcon, FileTextIcon, FileVideoIcon, LinkIcon, XIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiFetch, assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { DesignExport } from "@/lib/designExport";
import { designImageProblems, pruneDesigns, type PostDesign } from "@/lib/designImage";
import { useEditorMarks } from "./editorMarks";
import { IG_MAX_MB, IMAGE_TYPES, MAX_FILES, MAX_IMAGE_MB, MAX_VIDEO_MB, VIDEO_TYPES, captureVideoPoster, designLinkProblem, isVideoUrl, mediaFileProblem, pruneVideoPosters, readVideoSeconds, videoLengthProblem, type PostFormat } from "@/lib/post-editor";
import { platformMediaProblems, ratioProblems, type PictureSize } from "@/lib/platformMedia";
import { DESIGN_DISCLOSURE } from "./ApprovedDesignPicker";

type Props = {
  format: PostFormat | "";
  mediaUrls: string[];
  /** The approved Canvas designs among the pictures; the pictures and the designs always change together. */
  canvasDesigns: PostDesign[];
  /** The channels of the post, for the warning about a design a channel cannot take. */
  platforms: readonly string[];
  designFigmaUrl: string;
  /** The files the Studio saved for this draft, shown apart from the manual uploads. */
  designExport: DesignExport | null;
  /** The still image of each uploaded video, by the video's address. */
  videoPosters: Record<string, string>;
  onMedia: (change: { mediaUrls: string[]; canvasDesigns: PostDesign[]; videoPosters: Record<string, string> }) => void;
  onFigma: (url: string) => void;
  /** Removes every attached preview from this draft; the Canvas design, its slides and the manual uploads stay. */
  onDetachExport: () => Promise<void>;
  onBusy: (busy: boolean) => void;
  disabled?: boolean;
};

/**
 * Card C: the finished design as PNG or JPG, or a video (MP4 or MOV: one on its own is an Instagram Reel, and a carousel may mix
 * pictures and videos), one file per slide of a carousel; the files the Studio saved for this draft; and
 * optionally the Figma link to its source. Posts from before Path A may also carry approved Canvas designs among the pictures;
 * those are still marked and warned about, but the picker is no longer offered here.
 */
export function UploadDesignCard({ format, mediaUrls, canvasDesigns, videoPosters, platforms, designFigmaUrl, designExport, onMedia, onFigma, onDetachExport, onBusy, disabled }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [working, setWorking] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const { invalid, domId } = useEditorMarks();
  const [detaching, setDetaching] = useState(false);
  // the size of each uploaded picture, read from the picture once it has loaded (the server never opens a file when it checks a post)
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  // JPEGs over what Instagram takes (8 MB), by address: the size of a file is only known here, while it is chosen
  const [heavy, setHeavy] = useState<Record<string, string>>({});
  const designUrls = new Set(canvasDesigns.map((d) => d.mediaUrl));
  const designProblems = designImageProblems(canvasDesigns, platforms);
  // what a channel cannot take among the files (a GIF on Instagram, a video with pictures on LinkedIn); the server refuses the same
  const fileProblems = [
    ...platformMediaProblems(mediaUrls, platforms, designUrls),
    ...(platforms.includes("instagram") ? mediaUrls.flatMap((u) => (heavy[u] ? [`${heavy[u]} is over ${IG_MAX_MB} MB. Instagram takes pictures up to ${IG_MAX_MB} MB: export it smaller, or untick Instagram.`] : [])) : []),
  ];
  // 4:5 is the size designs are made at for Instagram and LinkedIn: a warning, never a block
  const ratioWarnings = ratioProblems(
    mediaUrls.map((url, i): PictureSize | null => (!sizes[url] ? null : { n: i + 1, ...sizes[url] })),
    platforms,
  );
  const single = format === "single";
  const link = touched ? designLinkProblem(designFigmaUrl) : null;

  async function upload(files: File[]) {
    if (files.length === 0) return;
    const found: string[] = [];
    // a single post takes the one file (a picture or a video); a carousel takes as many as it has slides
    const wanted = single ? files.slice(0, 1) : files;
    if (single && files.length > 1) found.push("A single post takes one file. The first one is used.");
    // a post takes at most MAX_FILES files, pictures and videos, the ones already there included
    const room = Math.max(0, MAX_FILES - mediaUrls.length);
    if (!single && wanted.length > room) found.push(`A post takes ${MAX_FILES} files at most. ${room === 0 ? "Remove one first." : `Only the first ${room} are used.`}`);
    setWorking(true);
    onBusy(true);
    const ok: File[] = [];
    for (const f of single ? wanted : wanted.slice(0, room)) {
      // a video's length is read here, before its upload: a 2-second clip never leaves the browser
      const problem = mediaFileProblem(f) ?? (VIDEO_TYPES.includes(f.type) ? videoLengthProblem(f.name, await readVideoSeconds(f)) : null);
      if (problem) found.push(problem);
      else ok.push(f);
    }
    setProblems([...found]);
    if (ok.length === 0) {
      setWorking(false);
      onBusy(false);
      if (input.current) input.current.value = "";
      return;
    }

    const added: string[] = [];
    const posters: Record<string, string> = {};
    // one after the other: the order the person chose is the order of the slides
    for (const file of ok) {
      try {
        const body = new FormData();
        body.append("file", file);
        const { url } = await apiFetch<{ url: string }>("/upload?keep=1", { method: "POST", body });
        added.push(url);
        // a still of the video for the notifications; any failure here leaves the video uploaded without one
        if (VIDEO_TYPES.includes(file.type) && !videoPosters[url] && !posters[url]) {
          try {
            const still = await captureVideoPoster(file);
            if (still) {
              const poster = new FormData();
              poster.append("file", new File([still], "poster.jpg", { type: "image/jpeg" }));
              posters[url] = (await apiFetch<{ url: string }>("/upload?keep=1", { method: "POST", body: poster })).url;
            }
          } catch {
            /* no poster: the notification shows its placeholder */
          }
        }
        // a PNG or WEBP becomes a smaller JPEG when it goes out; a JPEG is sent as it is, so only it can be too heavy
        if (file.type === "image/jpeg" && file.size > IG_MAX_MB * 1_000_000) setHeavy((prev) => ({ ...prev, [url]: file.name }));
      } catch (e) {
        found.push(`${file.name}: ${e instanceof Error && e.message ? e.message : "the upload failed."}`);
      }
    }
    setProblems([...found]);
    // a single post holds one file: the new one replaces whatever was there, a picture or a video
    if (added.length > 0) change(single ? added : [...mediaUrls, ...added], canvasDesigns, { ...videoPosters, ...posters });
    setWorking(false);
    onBusy(false);
    if (input.current) input.current.value = "";
  }

  /** The pictures and the designs change in ONE patch, so a design never outlives its picture (the server prunes the same way). */
  const change = (urls: string[], designs: PostDesign[] = canvasDesigns, stills: Record<string, string> = videoPosters) =>
    onMedia({ mediaUrls: urls, canvasDesigns: pruneDesigns(designs, urls), videoPosters: pruneVideoPosters(stills, urls) });
  const remove = (url: string) => change(mediaUrls.filter((u) => u !== url));
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!disabled) void upload(Array.from(e.dataTransfer.files));
  };

  return (
    <Card className="gap-4 border-0 p-5" role="region" aria-labelledby="upload-heading">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="upload-heading" className="type-body-sb-m text-fg">C · Upload design</h2>
        <p className="min-w-0 truncate text-right type-body-r-xs text-muted">PNG, JPG, WEBP or a video · works with or without a template</p>
      </div>

      <div
        id={domId("media")}
        tabIndex={-1}
        aria-invalid={invalid("media")}
        className={cn("dropzone flex flex-col items-center gap-2 px-4 py-8 text-center outline-none", over && "border-brand-500 bg-brand-100/40", invalid("media") && "border-red-400")}
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        {working ? <Spinner label="Uploading" /> : <CloudUploadIcon aria-hidden="true" className="size-7 text-neutral-500" />}
        <p className="type-body-sb-s text-fg">{working ? "Uploading…" : "Drag & drop your finished design here"}</p>
        <p className="type-body-r-xs text-muted">
          PNG, JPG or WEBP up to {MAX_IMAGE_MB} MB · MP4 or MOV up to {MAX_VIDEO_MB} MB · {single ? "one file" : "carousel = one file per slide"}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="secondary" size="sm" disabled={disabled || working} onClick={() => input.current?.click()}>Browse files</Button>
        </div>
        <input ref={input} type="file" accept={[...IMAGE_TYPES, ...VIDEO_TYPES].join(",")} multiple={!single} hidden disabled={disabled} aria-label="Choose design files" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
      </div>

      {designExport && designExport.files.length > 0 && (
        <div className="rounded-xl border border-border bg-surface p-3">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <p className="type-body-sb-xs text-fg">Latest saved design</p>
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled || detaching}
              onClick={async () => {
                setDetaching(true);
                try {
                  await onDetachExport();
                } finally {
                  setDetaching(false);
                }
              }}
            >
              Detach Preview
            </Button>
          </div>
          <p className="mt-1 type-body-r-xxs text-muted">
            {designExport.format === "carousel" ? `${designExport.slides} slides` : "Single Image/Video"} · saved from the Studio, read-only
          </p>
          <ol aria-label="Saved design preview" className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-5">
            {[...designExport.files].sort((a, b) => (a.slide ?? 0) - (b.slide ?? 0)).map((file) => (
              <li key={file.slideId ?? file.mediaUrl} className="relative aspect-square overflow-hidden rounded-xl bg-neutral-50">
                {file.format === "pdf" ? (
                  <a href={assetUrl(file.mediaUrl)} target="_blank" rel="noopener noreferrer" className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-muted hover:text-fg">
                    <FileTextIcon aria-hidden="true" className="size-6" />
                    <span className="type-body-sb-xxs">PDF</span>
                    <span className="type-body-r-xxs">Open</span>
                  </a>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={assetUrl(file.mediaUrl)}
                    alt={designExport.format === "carousel" ? `Saved slide ${file.slide ?? "?"}` : "Saved design"}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                )}
                <span className="absolute right-1 bottom-1 rounded-md bg-neutral-900/70 px-1.5 type-body-sb-xxs text-white">
                  {designExport.format === "carousel" ? `Slide ${file.slide ?? "?"}` : "Design"}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {problems.length > 0 && (
        <ul role="alert" className="space-y-1 type-body-r-xs text-red-600">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}

      {canvasDesigns.length > 0 && (
        <p className="type-body-r-xs text-muted">{DESIGN_DISCLOSURE}</p>
      )}
      {ratioWarnings.length > 0 && (
        <InlineAlert tone="warning" title="A picture is not 4:5">
          <ul className="list-disc space-y-1 pl-4">
            {ratioWarnings.map((p) => <li key={p}>{p}</li>)}
          </ul>
        </InlineAlert>
      )}
      {fileProblems.length > 0 && (
        <InlineAlert tone="warning" title="Some files can't go to every channel you picked">
          <ul className="list-disc space-y-1 pl-4">
            {fileProblems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        </InlineAlert>
      )}
      {designProblems.length > 0 && (
        <InlineAlert tone="warning" title="An approved design can't go to every channel you picked">
          <ul className="list-disc space-y-1 pl-4">
            {designProblems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        </InlineAlert>
      )}

      {mediaUrls.length > 0 && (
        <ol aria-label="Uploaded files" className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {mediaUrls.map((url, i) => {
            const video = isVideoUrl(url);
            const n = i + 1; // the same numbers as the warnings ("File 2 is a PNG…"), pictures and videos alike
            return (
              <li key={url} className="group relative aspect-square overflow-hidden rounded-xl bg-neutral-50">
                {video ? (
                  <>
                    <video src={assetUrl(url)} muted playsInline preload="metadata" aria-label={`Video, file ${n}`} className="size-full bg-neutral-900 object-cover" />
                    <FileVideoIcon aria-hidden="true" className="absolute top-1 left-1 size-4 text-white drop-shadow" />
                  </>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={assetUrl(url)}
                    alt={`File ${n}`}
                    loading="lazy"
                    className="size-full object-cover"
                    onLoad={(e) => {
                      const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                      setSizes((all) => (all[url]?.width === width && all[url]?.height === height ? all : { ...all, [url]: { width, height } }));
                    }}
                  />
                )}
                {!single && <span className="absolute bottom-1 left-1 rounded-md bg-neutral-900/70 px-1.5 type-body-sb-xxs text-white">{n}</span>}
                {designUrls.has(url) && <span className="absolute right-1 bottom-1 rounded-md bg-neutral-900/70 px-1.5 type-body-sb-xxs text-white">Canvas</span>}
                <Button variant="secondary" size="icon-sm" aria-label={video ? `Remove the video, file ${n}` : `Remove file ${n}`} disabled={disabled} onClick={() => remove(url)} className="absolute top-1 right-1 size-6">
                  <XIcon />
                </Button>
              </li>
            );
          })}
        </ol>
      )}

      <div>
        <label className="block">
          <span className="type-body-sb-xs text-muted">Figma link to your customised design (optional)</span>
          <span className="relative mt-1.5 block">
            <LinkIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-neutral-500" />
            <Input id={domId("designFigmaUrl")} type="url" value={designFigmaUrl} disabled={disabled} onChange={(e) => onFigma(e.target.value)} onBlur={() => setTouched(true)} placeholder="Paste a Figma frame link" className="pl-9" aria-invalid={link ? true : invalid("designFigmaUrl")} />
          </span>
        </label>
        {link ? <p role="alert" className="mt-1.5 type-body-r-xs text-red-600">{link}</p> : <p className="mt-1.5 type-body-r-xs text-muted">Kept on the post so reviewers can open the source file.</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-red-50/60 px-4 py-3">
          <p className="type-body-sb-xs text-fg">Workflow 1 · Using a template</p>
          <p className="type-body-r-xs text-muted">Choose template → Customise in the Studio → Save to this draft</p>
        </div>
        <div className="rounded-xl bg-red-50/60 px-4 py-3">
          <p className="type-body-sb-xs text-fg">Workflow 2 · Using an existing design</p>
          <p className="type-body-r-xs text-muted">Skip the template and upload a finished PNG/JPG, or an MP4/MOV video</p>
        </div>
      </div>
    </Card>
  );
}
