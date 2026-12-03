// @vitest-environment jsdom
// Marketing's way to send a delivered design back: with the Admin's note quoted when the Admin rejected the post.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch: api.apiFetch }));

import { DesignRevisionButton } from "./DesignRevisionButton";

afterEach(() => {
  cleanup();
  api.apiFetch.mockReset();
});

describe("DesignRevisionButton", () => {
  it("after an Admin rejection: forwards the note, and Send stays off until Marketing writes its own spec", async () => {
    api.apiFetch.mockResolvedValue({ request: null });
    const onChanged = vi.fn();
    render(<DesignRevisionButton postId="p1" adminNote="Logo too small" onChanged={onChanged} />);
    await userEvent.click(screen.getByRole("button", { name: "Forward revision to designer" }));
    expect(screen.getByText("Admin feedback · sent with it")).toBeTruthy();
    expect(screen.getByText("Logo too small")).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send to designer" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Revision spec for the designer"), "Enlarge the logo");
    expect(send.disabled).toBe(false);
    await userEvent.click(send);
    // only Marketing's words are sent: the server attaches the Admin's from the post
    expect(api.apiFetch).toHaveBeenCalledWith("/jobs/p1/design-request/revision", { method: "POST", body: JSON.stringify({ note: "Enlarge the logo" }) });
    expect(onChanged).toHaveBeenCalled();
  });

  it("without an Admin note it stays the plain Request design revision", async () => {
    render(<DesignRevisionButton postId="p1" onChanged={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Forward revision/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Request design revision" }));
    expect(screen.queryByText(/Admin feedback/)).toBeNull();
    expect(screen.getByLabelText("Design changes needed")).toBeTruthy();
  });
});
