// @vitest-environment jsdom
// The footer's save line: one text run, 24h WIB time (the app's own formatTime), no icon.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { AutosaveInfo } from "@/lib/autosave";
import { DraftSaveStatus } from "./DraftSaveStatus";

const AT = Date.parse("2026-12-11T05:07:00Z"); // 12:07 in WIB
const text = (info: AutosaveInfo) => render(<DraftSaveStatus info={info} />).container;

afterEach(cleanup);

describe("DraftSaveStatus", () => {
  it("dirty with a known time", () => {
    expect(text({ state: "dirty", dirty: true, savedAt: AT }).textContent).toBe("Unsaved changes · last saved as Draft 12:07");
  });

  it("clean with a known time", () => {
    expect(text({ state: "saved", dirty: false, savedAt: AT }).textContent).toBe("Last saved as Draft 12:07");
  });

  it("clean with no time", () => {
    expect(text({ state: "saved", dirty: false }).textContent).toBe("Not saved yet");
  });

  it("saving and retrying", () => {
    expect(text({ state: "saving", dirty: true, savedAt: AT }).textContent).toBe("Saving…");
    cleanup();
    expect(text({ state: "retrying", dirty: true, message: "x" }).textContent).toBe("Couldn't save, trying again…");
  });

  it("failure: the message when there is one, else Not saved", () => {
    expect(text({ state: "conflict", dirty: true, message: "This design was changed somewhere else." }).textContent).toBe("This design was changed somewhere else.");
    cleanup();
    expect(text({ state: "failed", dirty: true }).textContent).toBe("Not saved");
  });

  it("is one paragraph with the muted caption classes and no icon", () => {
    const c = text({ state: "saved", dirty: false });
    const p = c.querySelector("p")!;
    expect(p.className).toBe("type-body-r-xs text-muted");
    expect(c.querySelector("svg")).toBeNull();
    expect(p.hasAttribute("style")).toBe(false);
  });
});
