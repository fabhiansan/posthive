// @vitest-environment jsdom
// Card C takes a video for Instagram too: checked in the browser (type, size, length) before it is uploaded, shown as a video, and a
// file a channel cannot take is named with the same sentence the server answers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({ uploads: [] as string[], seconds: 30 as number | null, next: 0, poster: null as Blob | null, posterTypes: [] as string[], posterFails: false, captured: 0 }));

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (_path: string, init: { body: FormData }) => {
    const file = init.body.get("file") as File;
    h.uploads.push(file.name);
    if (file.name === "poster.jpg") {
      h.posterTypes.push(file.type);
      if (h.posterFails) throw new Error("poster upload failed");
    }
    return { url: `/uploads/u${++h.next}.${file.name.split(".").pop()}` };
  }),
  assetUrl: (u: string) => u,
}));
vi.mock("@/lib/post-editor", async () => {
  const real = await vi.importActual<typeof import("@/lib/post-editor")>("@/lib/post-editor");
  return { ...real, readVideoSeconds: async () => h.seconds, captureVideoPoster: async () => { h.captured++; return h.poster; } };
});

import { apiFetch } from "@/lib/api";
import { useState } from "react";
import { UploadDesignCard } from "./UploadDesignCard";

/** The card with the post's files kept like the editor keeps them: what onMedia reports is what the card is given next. */
function Stateful({ platforms }: { platforms: string[] }) {
  const [urls, setUrls] = useState<string[]>([]);
  return (
    <UploadDesignCard format="carousel" mediaUrls={urls} canvasDesigns={[]} videoPosters={{}} platforms={platforms} designFigmaUrl="" designExport={null}
      onMedia={(p) => setUrls(p.mediaUrls ?? [])} onFigma={() => {}} onDetachExport={async () => {}} onBusy={() => {}} />
  );
}

const onMedia = vi.fn();
const card = (props: Partial<Parameters<typeof UploadDesignCard>[0]> = {}) =>
  render(
    <UploadDesignCard format="single" mediaUrls={[]} canvasDesigns={[]} videoPosters={{}} platforms={["instagram"]} designFigmaUrl="" designExport={null}
      onMedia={onMedia} onFigma={() => {}} onDetachExport={async () => {}} onBusy={() => {}} {...props} />,
  );
const file = (name: string, type: string, size = 1000) => new File([new Uint8Array(size)], name, { type });
const choose = (f: File) => userEvent.upload(screen.getByLabelText("Choose design files"), f, { applyAccept: false });

beforeEach(() => {
  h.uploads = [];
  h.seconds = 30;
  h.next = 0;
  h.poster = null;
  h.posterTypes = [];
  h.posterFails = false;
  h.captured = 0;
  onMedia.mockReset();
});
afterEach(cleanup);

describe("Card C: a video for Instagram", () => {
  it("the picker takes MP4 and MOV next to PNG, JPG and WEBP", () => {
    card();
    expect(screen.getByLabelText("Choose design files").getAttribute("accept")).toBe("image/png,image/jpeg,image/webp,video/mp4,video/quicktime");
  });

  it("a picture is uploaded as it is (?keep=1): the server never shrinks or re-encodes it, so a PNG never turns into a WEBP", async () => {
    card({ format: "carousel" });
    await choose(file("slide.png", "image/png"));
    await waitFor(() => expect(onMedia).toHaveBeenCalled());
    expect(vi.mocked(apiFetch).mock.calls[0]![0]).toBe("/upload?keep=1");
  });

  it("a JPEG over 8 MB on a post for Instagram is still uploaded, with a warning naming the file (Meta refuses it)", async () => {
    render(<Stateful platforms={["instagram"]} />);
    await choose(file("heavy.jpg", "image/jpeg", 8_000_001));
    expect(await screen.findByText("heavy.jpg is over 8 MB. Instagram takes pictures up to 8 MB: export it smaller, or untick Instagram.")).toBeTruthy();
    await waitFor(() => expect(h.uploads).toEqual(["heavy.jpg"]));
  });

  it("a PNG over 8 MB is not warned about (it becomes a smaller JPEG), nor is a big JPEG when Instagram is not picked", async () => {
    render(<Stateful platforms={["instagram"]} />);
    await choose(file("big.png", "image/png", 9_000_000));
    await waitFor(() => expect(h.uploads).toEqual(["big.png"]));
    expect(screen.queryByText(/is over 8 MB/)).toBeNull();
    cleanup();
    render(<Stateful platforms={["linkedin"]} />);
    await choose(file("big.jpg", "image/jpeg", 9_000_000));
    await waitFor(() => expect(h.uploads).toContain("big.jpg"));
    expect(screen.queryByText(/is over 8 MB/)).toBeNull();
  });

  it("a WEBP picture is accepted and uploaded", async () => {
    card({ format: "carousel" });
    await choose(file("slide.webp", "image/webp"));
    await waitFor(() => expect(onMedia).toHaveBeenCalledWith({ mediaUrls: ["/uploads/u1.webp"], canvasDesigns: [], videoPosters: {} }));
    expect(h.captured).toBe(0); // a picture never gets a poster
  });

  it("a carousel takes 20 files: with 19 there, only the first of three new ones fits, and the message says 20", async () => {
    const there = Array.from({ length: 19 }, (_, i) => `/uploads/s${i}.jpg`);
    card({ format: "carousel", mediaUrls: there });
    await userEvent.upload(screen.getByLabelText("Choose design files"), [file("a.jpg", "image/jpeg"), file("b.jpg", "image/jpeg"), file("c.jpg", "image/jpeg")], { applyAccept: false });
    expect(await screen.findByText("A post takes 20 files at most. Only the first 1 are used.")).toBeTruthy();
    await waitFor(() => expect(h.uploads).toEqual(["a.jpg"]));
  });

  it("uploads an MP4 of 30 seconds, and on a single post it replaces the picture that was there", async () => {
    card({ mediaUrls: ["/uploads/old.jpg"] });
    await choose(file("clip.mp4", "video/mp4"));
    await waitFor(() => expect(onMedia).toHaveBeenCalledWith({ mediaUrls: ["/uploads/u1.mp4"], canvasDesigns: [], videoPosters: {} }));
    expect(h.uploads).toEqual(["clip.mp4"]);
  });

  it("uploads the still of a video as a JPEG (?keep=1) and reports it by the video's address", async () => {
    h.poster = new Blob(["jpeg"], { type: "image/jpeg" });
    card();
    await choose(file("clip.mp4", "video/mp4"));
    await waitFor(() => expect(onMedia).toHaveBeenCalledWith({ mediaUrls: ["/uploads/u1.mp4"], canvasDesigns: [], videoPosters: { "/uploads/u1.mp4": "/uploads/u2.jpg" } }));
    expect(h.uploads).toEqual(["clip.mp4", "poster.jpg"]);
    expect(h.posterTypes).toEqual(["image/jpeg"]);
    expect(vi.mocked(apiFetch).mock.calls[1]![0]).toBe("/upload?keep=1");
  });

  it("a video the browser cannot take a still of, or a still that fails to upload, is still uploaded without one", async () => {
    card();
    await choose(file("clip.mp4", "video/mp4")); // capture gives null
    await waitFor(() => expect(onMedia).toHaveBeenCalledTimes(1));
    expect(onMedia.mock.calls[0]![0].videoPosters).toEqual({});
    h.poster = new Blob(["jpeg"], { type: "image/jpeg" });
    h.posterFails = true;
    await choose(file("two.mp4", "video/mp4"));
    await waitFor(() => expect(onMedia).toHaveBeenCalledTimes(2));
    expect(onMedia.mock.calls[1]![0].videoPosters).toEqual({});
    expect(screen.queryByText(/failed/)).toBeNull();
  });

  it("keeps the still of a video already in the post, and takes it away with the video", async () => {
    h.poster = new Blob(["jpeg"], { type: "image/jpeg" });
    card({ format: "carousel", mediaUrls: ["/uploads/v.mp4"], videoPosters: { "/uploads/v.mp4": "/uploads/v.jpg" } });
    await choose(file("a.jpg", "image/jpeg"));
    await waitFor(() => expect(onMedia).toHaveBeenCalledWith({ mediaUrls: ["/uploads/v.mp4", "/uploads/u1.jpg"], canvasDesigns: [], videoPosters: { "/uploads/v.mp4": "/uploads/v.jpg" } }));
    expect(h.captured).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Remove the video, file 1" }));
    expect(onMedia).toHaveBeenLastCalledWith({ mediaUrls: [], canvasDesigns: [], videoPosters: {} });
  });

  it("refuses a 2-second clip before uploading it, saying why", async () => {
    h.seconds = 2;
    card();
    await choose(file("short.mp4", "video/mp4"));
    expect(await screen.findByText("short.mp4 is 2 seconds long. Instagram takes videos of 3 seconds to 15 minutes.")).toBeTruthy();
    expect(h.uploads).toEqual([]);
    expect(onMedia).not.toHaveBeenCalled();
  });

  it("refuses a video over 100 MB and a WEBM without uploading them", async () => {
    card();
    await choose(file("big.mov", "video/quicktime", 100_000_001));
    expect(await screen.findByText("big.mov is over 100 MB.")).toBeTruthy();
    await choose(file("clip.webm", "video/webm"));
    expect(await screen.findByText("clip.webm is not a PNG, JPG, WEBP, MP4 or MOV file.")).toBeTruthy();
    expect(h.uploads).toEqual([]);
  });

  it("shows an uploaded video as a video, numbered like the warnings", () => {
    card({ format: "carousel", mediaUrls: ["/uploads/a.jpg", "/uploads/v.mp4"] });
    expect(screen.getByLabelText("Video, file 2").tagName).toBe("VIDEO");
    expect(screen.getByRole("button", { name: "Remove the video, file 2" })).toBeTruthy();
  });
});

describe("Card C: what a channel cannot take", () => {
  it("Instagram: a PNG or a WEBP gives no warning (the server makes the JPEG); a GIF is named by its number, with what to do", () => {
    const { unmount } = card({ format: "carousel", mediaUrls: ["/uploads/a.jpg", "/uploads/b.png", "/uploads/c.webp"] });
    expect(screen.queryByText(/can't go to every channel/)).toBeNull();
    unmount();
    card({ format: "carousel", mediaUrls: ["/uploads/a.jpg", "/uploads/b.gif"] });
    expect(screen.getByText("Instagram takes still pictures only. File 2 is a GIF: export it as JPG or PNG and upload it again.")).toBeTruthy();
  });

  it("LinkedIn: a video with pictures is refused; one video on its own, or no problem, gives no warning", () => {
    const { unmount } = card({ format: "carousel", mediaUrls: ["/uploads/v.mp4", "/uploads/a.jpg"], platforms: ["linkedin"] });
    expect(screen.getByText("LinkedIn shows a carousel as a document, which cannot hold a video, and a video is posted on its own. Remove the other files, or untick LinkedIn or pause its account group (Instagram still goes out).")).toBeTruthy();
    unmount();
    const alone = card({ mediaUrls: ["/uploads/v.mp4"], platforms: ["linkedin"] });
    expect(screen.queryByText(/can't go to every channel/)).toBeNull();
    alone.unmount();
    card({ mediaUrls: ["/uploads/a.jpg"], platforms: ["instagram", "linkedin"] });
    expect(screen.queryByText(/can't go to every channel/)).toBeNull();
  });
});

describe("Card C: the ratio of a picture is a warning, read from the picture itself", () => {
  const loaded = (alt: string, width: number, height: number) => {
    const img = screen.getByAltText(alt) as HTMLImageElement;
    Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
    fireEvent.load(img);
  };

  it("a square picture on Instagram: the warning appears once the picture has loaded, and nothing is blocked", () => {
    card({ mediaUrls: ["/uploads/a.jpg"] });
    expect(screen.queryByText(/not 4:5/)).toBeNull(); // not measured yet
    loaded("File 1", 1080, 1080);
    expect(screen.getByText("File 1 is 1080 × 1080, not 4:5 (1080 × 1350), the size designs are made at for Instagram and LinkedIn. Check the preview: it may be cropped.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy();
  });

  it("a 9:16 picture: Instagram will refuse it, and the card says so", () => {
    card({ mediaUrls: ["/uploads/a.jpg"] });
    loaded("File 1", 1080, 1920);
    expect(screen.getByText(/Instagram takes pictures from 4:5 to 1\.91:1, so it will refuse this one/)).toBeTruthy();
  });

  it("a 4:5 picture gives no warning, and neither does a post with no Instagram or LinkedIn channel", () => {
    const { unmount } = card({ mediaUrls: ["/uploads/a.jpg"] });
    loaded("File 1", 1080, 1350);
    expect(screen.queryByText(/not 4:5|refuse this one/)).toBeNull();
    unmount();
    card({ mediaUrls: ["/uploads/a.jpg"], platforms: ["bluesky"] });
    loaded("File 1", 1080, 1080);
    expect(screen.queryByText(/not 4:5/)).toBeNull();
  });

  it("each picture is measured on its own, and the numbers are the file numbers of the other warnings", () => {
    card({ format: "carousel", mediaUrls: ["/uploads/a.jpg", "/uploads/b.jpg"] });
    loaded("File 1", 1080, 1350);
    loaded("File 2", 1080, 1080);
    expect(screen.queryByText(/File 1 is/)).toBeNull();
    expect(screen.getByText(/File 2 is 1080 × 1080/)).toBeTruthy();
  });
});
