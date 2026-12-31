"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { CloudUploadIcon, FileTextIcon, XIcon } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { isAbortError } from "@/lib/aiGenerate";
import { apiFetch, assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import { SUPPORTING_ASSET_UPLOAD_TYPES, assetSizeLabel, supportingAssetProblem, type SupportingAsset, type SupportingAssetType } from "@/lib/post-editor";

type Props = {
  /** The files kept with the post, in the order they were uploaded. */
  assets: SupportingAsset[];
  onChange: (assets: SupportingAsset[]) => void;
  /** Told while files are being uploaded, so the page does not save or send meanwhile. */
  onBusy: (busy: boolean) => void;
  /** Read only: nothing can be added (the post is locked for this person); the stored files are still listed. */
  locked: boolean;
  /** Takes one file off the post (the page updates its list at once and saves it; it reports its own failure). */
  onRemove: (asset: SupportingAsset) => void | Promise<void>;
};

/** Card for the photos and files the AI and the designer work from (PNG or JPG up to 10 MB each). Google Drive import is not available yet. */
export function SupportingAssetsCard({ assets, onChange, onBusy, locked, onRemove }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [working, setWorking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const abort = useRef<AbortController | null>(null);
  // the list as it is NOW: an upload that ends later adds to this, never to the list it started with
  const latest = useRef(assets);
  latest.current = assets;

  // leaving the page stops the files not yet sent
  useEffect(() => () => abort.current?.abort(), []);

  async function remove(asset: SupportingAsset) {
    if (locked || working || removing) return;
    setRemoving(true);
    try {
      await onRemove(asset);
    } finally {
      setRemoving(false);
    }
  }

  async function upload(files: File[]) {
    if (locked || working || removing || files.length === 0) return;
    const found: string[] = [];
    const ok = files.filter((f) => {
      const problem = supportingAssetProblem(f);
      if (problem) found.push(problem);
      return !problem;
    });
    setProblems([...found]);
    if (input.current) input.current.value = "";
    if (ok.length === 0) return;

    setWorking(true);
    onBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    const added: SupportingAsset[] = [];
    try {
      // one after the other: the order the person chose is the order kept
      for (const file of ok) {
        if (controller.signal.aborted) break;
        try {
          const body = new FormData();
          body.append("file", file);
          const { url } = await apiFetch<{ url: string }>("/upload?keep=1", { method: "POST", body, signal: controller.signal });
          added.push({ url, name: file.name, size: file.size, type: file.type as SupportingAssetType });
        } catch (e) {
          if (controller.signal.aborted || isAbortError(e)) break; // a cancel is not a failure; the files already up stay
          found.push(`${file.name}: ${e instanceof Error && e.message ? e.message : "the upload failed."} Try again.`);
        }
      }
      setProblems([...found]);
      if (added.length > 0) onChange([...latest.current, ...added]);
    } finally {
      if (abort.current === controller) abort.current = null;
      setWorking(false);
      onBusy(false);
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void upload(Array.from(e.dataTransfer.files));
  };

  return (
    <Card className="gap-4 border-0 p-5" role="region" aria-labelledby="supporting-assets-heading">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="supporting-assets-heading" className="type-body-sb-m text-fg">Supporting assets</h2>
        <p className="type-body-r-xs text-muted">Used by the AI and by the designer</p>
      </div>

      <div role="tablist" aria-label="Where the files come from" className="flex gap-2">
        <button type="button" role="tab" aria-selected="true" className="chip chip-active">Upload</button>
        <button type="button" role="tab" aria-selected="false" disabled className="chip cursor-not-allowed opacity-60">
          Google Drive <span className="ml-1 type-body-r-xxs">Soon</span>
        </button>
      </div>

      <div
        className={cn("dropzone flex flex-col items-center gap-2 px-4 py-8 text-center outline-none", over && !locked && "border-brand-500 bg-brand-100/40")}
        onDragOver={(e) => { e.preventDefault(); if (!locked) setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        {working ? <Spinner label="Uploading" /> : <CloudUploadIcon aria-hidden="true" className="size-7 text-neutral-500" />}
        <p className="type-body-sb-s text-fg">Drag photos and files here</p>
        <p className="type-body-r-xs text-muted">PNG or JPG up to 10 MB each</p>
        <Button variant="secondary" size="sm" disabled={locked || working || removing} onClick={() => input.current?.click()}>Browse files</Button>
        {working && <Button variant="secondary" size="sm" onClick={() => abort.current?.abort()}>Cancel upload</Button>}
        <input ref={input} type="file" accept={SUPPORTING_ASSET_UPLOAD_TYPES.join(",")} multiple hidden disabled={locked} aria-label="Choose supporting files" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
      </div>

      {problems.length > 0 && (
        <ul role="alert" className="space-y-1 type-body-r-xs text-red-600">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}

      {assets.length > 0 && (
        <ul aria-label="Uploaded supporting assets" className="flex flex-col gap-2">
          {assets.map((a) => (
            <li key={a.url} className="flex items-center gap-3 rounded-xl border border-border bg-surface p-2">
              <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-neutral-50 text-muted">
                {a.type === "application/pdf" ? (
                  <FileTextIcon aria-label="PDF" className="size-5" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={assetUrl(a.url)} alt="" loading="lazy" className="size-full object-cover" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                {a.type === "application/pdf" ? (
                  // a legacy PDF stays openable for Marketing
                  <a href={assetUrl(a.url)} target="_blank" rel="noopener noreferrer" className="block truncate type-body-sb-xs text-fg underline">{a.name}</a>
                ) : (
                  <span className="block truncate type-body-sb-xs text-fg">{a.name}</span>
                )}
                <span className="block type-body-r-xxs text-muted">{assetSizeLabel(a.size)} · Ready</span>
              </span>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${a.name}`} disabled={locked || working || removing} onClick={() => void remove(a)}>
                <XIcon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <p className="type-body-r-xs text-muted">Stored with this post. To import from a Google Drive folder, connect Drive in Setting &amp; integration (coming later).</p>
    </Card>
  );
}
