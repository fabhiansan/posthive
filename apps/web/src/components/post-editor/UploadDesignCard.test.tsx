// @vitest-environment jsdom
// Card C takes a video for Instagram too: checked in the browser (type, size, length) before it is uploaded, shown as a video, and a
// file a channel cannot take is named with the same sentence the server answers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({ uploads: [] as string[], seconds: 30 as number | null, next: 0 }));

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (_path: string, init: { body: FormData }) => {
    const file = init.body.get("file") as File;
    h.uploads.push(file.name);
    return { url: `/uploads/u${++h.next}.${file.name.split(".").pop()}` };
  }),
  assetUrl: (u: string) => u,
}));
vi.mock("@/lib/post-editor", async () => {
  const real = await vi.importActual<typeof import("@/lib/post-editor")>("@/lib/post-editor");
  return { ...real, readVideoSeconds: async () => h.seconds };
});

import { UploadDesignCard } from "./UploadDesignCard";

const onMedia = vi.fn();
const card = (props: Partial<Parameters<typeof UploadDesignCard>[0]> = {}) =>
  render(
    <UploadDesignCard format="single" mediaUrls={[]} canvasDesigns={[]} platforms={["instagram"]} designFigmaUrl="" designExport={null}
      onMedia={onMedia} onFigma={() => {}} onDetachExport={async () => {}} onBusy={() => {}} {...props} />,
  );
const file = (name: string, type: string, size = 1000) => new File([new Uint8Array(size)], name, { type });
const choose = (f: File) => userEvent.upload(screen.getByLabelText("Choose design files"), f, { applyAccept: false });

beforeEach(() => {
  h.uploads = [];
  h.seconds = 30;
  h.next = 0;
  onMedia.mockReset();
});
afterEach(cleanup);

describe("Card C: a video for Instagram", () => {
  it("the picker takes MP4 and MOV next to PNG and JPG", () => {
    card();
    expect(screen.getByLabelText("Choose design files").getAttribute("accept")).toBe("image/png,image/jpeg,video/mp4,video/quicktime");
  });

  it("uploads an MP4 of 30 seconds, and on a single post it replaces the picture that was there", async () => {
    card({ mediaUrls: ["/uploads/old.jpg"] });
    await choose(file("clip.mp4", "video/mp4"));
    await waitFor(() => expect(onMedia).toHaveBeenCalledWith({ mediaUrls: ["/uploads/u1.mp4"], canvasDesigns: [] }));
    expect(h.uploads).toEqual(["clip.mp4"]);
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
    expect(await screen.findByText("clip.webm is not a PNG, JPG, MP4 or MOV file.")).toBeTruthy();
    expect(h.uploads).toEqual([]);
  });

  it("shows an uploaded video as a video, numbered like the warnings", () => {
    card({ format: "carousel", mediaUrls: ["/uploads/a.jpg", "/uploads/v.mp4"] });
    expect(screen.getByLabelText("Video, file 2").tagName).toBe("VIDEO");
    expect(screen.getByRole("button", { name: "Remove the video, file 2" })).toBeTruthy();
  });
});

describe("Card C: what a channel cannot take", () => {
  it("Instagram: a transparent PNG is named by its number, with what to do", () => {
    card({ format: "carousel", mediaUrls: ["/uploads/a.jpg", "/uploads/b.png"] });
    expect(screen.getByText("Instagram takes JPEG pictures only. File 2 is a PNG with a transparent background: export it as JPG and upload it again.")).toBeTruthy();
  });

  it("LinkedIn: a video with pictures is refused; one video on its own, or no problem, gives no warning", () => {
    const { unmount } = card({ format: "carousel", mediaUrls: ["/uploads/v.mp4", "/uploads/a.jpg"], platforms: ["linkedin"] });
    expect(screen.getByText("LinkedIn takes one video on its own. Remove the other files, or untick LinkedIn.")).toBeTruthy();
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
