// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TemplateInfoStep, type Info } from "./TemplateInfoStep";

afterEach(cleanup);

const create = vi.fn(() => "blob:chosen");
const revoke = vi.fn();
beforeEach(() => {
  create.mockClear();
  revoke.mockClear();
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
});

const EMPTY: Info = { type: { pillar: null, category: null }, format: "", slides: "", platforms: [], cover: null, caption: "", link: "" };

// A tiny host, like the page: the chosen file goes into info.cover.
function Host({ coverError = null, autoFormat = null }: { coverError?: string | null; autoFormat?: "single" | "carousel" | null }) {
  const [info, setInfo] = useState<Info>(EMPTY);
  return (
    <TemplateInfoStep
      info={info}
      onChange={setInfo}
      taken={new Set()}
      deckSlides={null}
      coverError={coverError}
      locked={false}
      autoFormat={autoFormat}
      onCoverFile={(file) => file && setInfo((i) => ({ ...i, cover: file }))}
    />
  );
}
const shown = () => screen.getByRole("img", { name: "Cover preview" }).getAttribute("src");
const chooser = () => screen.getByLabelText("Cover image", { selector: "input[type=file]" });

describe("TemplateInfoStep: cover image", () => {
  it("starts empty with an optional upload; no revision preview is shown or stored", () => {
    render(<Host />);
    expect(screen.queryByRole("img", { name: "Cover preview" })).toBeNull();
    expect(screen.getByText("No cover image yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose image" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("a chosen file is the override; Remove returns to the empty field and frees the file's url", async () => {
    render(<Host />);
    await userEvent.upload(chooser(), new File(["x"], "mine.png", { type: "image/png" }));
    expect(shown()).toBe("blob:chosen");
    expect(screen.getByText(/mine\.png/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(revoke).toHaveBeenCalledWith("blob:chosen");
    expect(screen.queryByRole("img", { name: "Cover preview" })).toBeNull();
    expect(screen.getByText("No cover image yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose image" })).toBeTruthy();
  });

  it("still shows the cover error", () => {
    render(<Host coverError="That image is over 10 MB." />);
    expect(screen.getByRole("alert").textContent).toBe("That image is over 10 MB.");
  });
});

describe("TemplateInfoStep: content format", () => {
  const formatSelect = () => document.getElementById("upload-format") as HTMLSelectElement;

  it("one Figma frame: Single Image/Video, read-only, set automatically", () => {
    render(<Host autoFormat="single" />);
    expect(formatSelect().value).toBe("single");
    expect(formatSelect().disabled).toBe(true);
    expect(formatSelect().closest("label")!.textContent).not.toMatch(/Optional/);
    expect(screen.getByText("Set automatically from the selected Figma frames.")).toBeTruthy();
    expect(formatSelect().selectedOptions[0].textContent).toBe("Single Image/Video");
  });

  it("two or more Figma frames: Carousel, read-only, set automatically", () => {
    render(<Host autoFormat="carousel" />);
    expect(formatSelect().value).toBe("carousel");
    expect(formatSelect().disabled).toBe(true);
    expect(formatSelect().selectedOptions[0].textContent).toBe("Carousel");
    expect(screen.getByText("Set automatically from the selected Figma frames.")).toBeTruthy();
  });

  it("a manual template keeps the optional, editable format", async () => {
    render(<Host />);
    expect(formatSelect().disabled).toBe(false);
    expect(formatSelect().value).toBe("");
    expect(formatSelect().closest("label")!.textContent).toMatch(/Optional/);
    expect(screen.queryByText("Set automatically from the selected Figma frames.")).toBeNull();
    await userEvent.selectOptions(formatSelect(), "single");
    expect(formatSelect().value).toBe("single");
  });
});
