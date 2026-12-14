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
function Host({ coverError = null }: { coverError?: string | null }) {
  const [info, setInfo] = useState<Info>(EMPTY);
  return (
    <TemplateInfoStep
      info={info}
      onChange={setInfo}
      taken={new Set()}
      deckSlides={null}
      coverError={coverError}
      locked={false}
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
