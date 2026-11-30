// @vitest-environment jsdom
// /tasks is one link and three pages: each role gets its own, and only its own.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ perms: { canManageTemplates: false, canReview: false } }));

vi.mock("@/lib/usePermissions", () => ({ usePermissions: () => h.perms }));
vi.mock("@/components/design-tasks/DesignTasksPage", () => ({ DesignTasksPage: () => <p>design team page</p> }));
vi.mock("@/components/review-tasks/ReviewTasksPage", () => ({ ReviewTasksPage: () => <p>approver page</p> }));
vi.mock("@/components/my-tasks/MyTasksPage", () => ({ MyTasksPage: () => <p>marketing page</p> }));

import TasksPage from "./page";

afterEach(cleanup);

describe("/tasks by role", () => {
  it.each([
    ["the design team", { canManageTemplates: true, canReview: false }, "design team page"],
    ["an owner or an admin", { canManageTemplates: false, canReview: true }, "approver page"],
    ["Marketing", { canManageTemplates: false, canReview: false }, "marketing page"],
  ])("%s gets its own page and no other", (_name, perms, text) => {
    h.perms = perms;
    render(<TasksPage />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getAllByText(/page$/)).toHaveLength(1);
  });
});
