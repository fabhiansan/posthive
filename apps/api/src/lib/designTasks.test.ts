import { describe, expect, it } from "vitest";
import { isTaskTab, taskActivities, taskOrder, taskStatusOf, taskTabWhere, toTaskDetail, type TaskRow } from "./designTasks.js";

describe("taskStatusOf", () => {
  it("done is done; an open task is assigned until the designer saves a link or a note", () => {
    expect(taskStatusOf({ status: "done", figmaUrl: "x", designerNote: null })).toBe("done");
    expect(taskStatusOf({ status: "sent", figmaUrl: null, designerNote: null })).toBe("assigned");
    expect(taskStatusOf({ status: "sent", figmaUrl: "https://www.figma.com/design/a/b", designerNote: null })).toBe("progress");
    expect(taskStatusOf({ status: "sent", figmaUrl: null, designerNote: "wip" })).toBe("progress");
  });
});

describe("the tabs", () => {
  it("assigned and progress split the open tasks with no overlap, and done is the answered ones", () => {
    expect(taskTabWhere("assigned")).toEqual({ status: "sent", figmaUrl: null, designerNote: null });
    expect(taskTabWhere("progress")).toEqual({ status: "sent", OR: [{ figmaUrl: { not: null } }, { designerNote: { not: null } }] });
    expect(taskTabWhere("done")).toEqual({ status: "done" });
    expect(taskTabWhere("all")).toEqual({ status: { in: ["sent", "done"] } });
  });

  it("only a known tab is a tab", () => {
    expect(isTaskTab("progress")).toBe(true);
    expect(isTaskTab("revision")).toBe(false);
    expect(isTaskTab(undefined)).toBe(false);
  });

  it("open tasks: soonest deadline first, none last, open before done; done: newest first", () => {
    expect(taskOrder("all")).toEqual([{ status: "desc" }, { deadline: { sort: "asc", nulls: "last" } }, { id: "asc" }]);
    expect(taskOrder("done")).toEqual([{ doneAt: "desc" }, { id: "asc" }]);
  });
});

const row = (patch: Partial<TaskRow> = {}): TaskRow => ({
  id: "dr1",
  status: "sent",
  deadline: null,
  brief: "b".repeat(300),
  referenceUrl: "javascript:alert(1)",
  sentAt: new Date("2026-03-01T03:00:00Z"),
  doneAt: null,
  updatedAt: new Date("2026-03-02T03:00:00Z"),
  figmaUrl: null,
  designerNote: null,
  createdById: "rina",
  createdBy: null,
  postJob: {
    id: "p1",
    status: "draft",
    approvalStatus: null,
    scheduledFor: null,
    content: JSON.stringify({ title: "T", designCopy: "ask Rina on Slack", assetNotes: "javascript:alert(1)" }),
    userId: "rina",
    user: { name: "Rina A." },
    targets: [],
  },
  ...patch,
});

describe("toTaskDetail", () => {
  it("a brief row is cut short and the whole brief is kept; a reference that is not a web address is dropped", () => {
    const d = toTaskDetail(row());
    expect(d.brief).toHaveLength(160);
    expect(d.briefFull).toHaveLength(300);
    expect(d.referenceUrl).toBeNull();
  });

  it("a plan cell that is text stays text and one that is not a web address is never a link", () => {
    const d = toTaskDetail(row());
    expect(d.copywriting).toEqual({ link: null, text: "ask Rina on Slack" });
    expect(d.assets).toEqual({ link: null, text: "javascript:alert(1)" });
  });

  it("Path B: structured copywriting is read safely, a post with none (or a damaged one) is one empty slide, and the legacy link is untouched", () => {
    const slides = [{ headline: "H", body: "B", description: "D" }, { headline: "", body: "", description: "" }];
    const withCopy = (copywriting: unknown, format: unknown = "carousel") => row({ postJob: { ...row().postJob, content: JSON.stringify({ designCopy: "ask Rina on Slack", format, copywriting }) } });
    expect(toTaskDetail(withCopy({ version: 1, slides })).copywritingSlides).toEqual(slides);
    expect(toTaskDetail(withCopy({ version: 1, slides: [] })).copywritingSlides).toEqual([{ headline: "", body: "", description: "" }]);
    expect(toTaskDetail(row()).copywritingSlides).toEqual([{ headline: "", body: "", description: "" }]);
    expect(toTaskDetail(withCopy({ version: 1, slides })).copywriting).toEqual({ link: null, text: "ask Rina on Slack" });
  });

  it("Path B: a single post shows only Slide 1 (the other saved slides are inactive); a post with no valid format never shows more than Slide 1", () => {
    const slides = [{ headline: "H1", body: "", description: "" }, { headline: "H2", body: "", description: "" }, { headline: "H3", body: "", description: "" }];
    const withFormat = (format: unknown) => row({ postJob: { ...row().postJob, content: JSON.stringify({ format, copywriting: { version: 1, slides } }) } });
    expect(toTaskDetail(withFormat("single")).copywritingSlides).toEqual([slides[0]]);
    expect(toTaskDetail(withFormat("carousel")).copywritingSlides).toEqual(slides);
    for (const bad of [undefined, null, "", "video"]) expect(toTaskDetail(withFormat(bad)).copywritingSlides).toEqual([slides[0]]);
  });

  it("supporting assets: the uploaded files are returned (valid ones, in order), a damaged list is [], the legacy assets link is untouched and no raw content leaks", () => {
    const file = (url: string, over: object = {}) => ({ url, name: "a.jpg", size: 10, type: "image/jpeg", ...over });
    const withFiles = (supportingAssets: unknown) => row({ postJob: { ...row().postJob, content: JSON.stringify({ assetNotes: "a folder, ask Rina", supportingAssets, privateKey: "never sent" }) } });
    const d = toTaskDetail(withFiles([file("/uploads/b.pdf", { type: "application/pdf" }), { url: "/uploads/x.jpg" }, file("/uploads/a.jpg")]));
    expect(d.supportingAssets).toEqual([file("/uploads/b.pdf", { type: "application/pdf" }), file("/uploads/a.jpg")]);
    expect(d.assets).toEqual({ link: null, text: "a folder, ask Rina" });
    expect(JSON.stringify(d)).not.toContain("never sent");
    for (const bad of [undefined, null, "x", {}, [null], [{ url: 5 }]]) expect(toTaskDetail(withFiles(bad)).supportingAssets).toEqual([]);
    expect(toTaskDetail(row()).supportingAssets).toEqual([]);
  });

  it("the history is the send, the last saved draft while the task is open, and the answer", () => {
    expect(toTaskDetail(row()).history.map((e) => e.kind)).toEqual(["sent"]);
    expect(toTaskDetail(row({ figmaUrl: "https://www.figma.com/design/a/b" })).history.map((e) => e.kind)).toEqual(["sent", "draft"]);
    expect(toTaskDetail(row({ status: "done", doneAt: new Date("2026-03-03T03:00:00Z") })).history.map((e) => e.kind)).toEqual(["sent", "done"]);
  });

  it("counts the revisions and shows the Admin's words of the open one only", () => {
    const admin = { note: "Logo too small", by: "Budi", at: "2026-03-03T07:00:00.000Z" };
    const history = [
      { kind: "submitted", at: "2026-03-02T01:00:00.000Z", by: "Dewi", figmaUrl: null, note: null },
      { kind: "revision", at: "2026-03-03T08:00:00.000Z", by: "Putri", figmaUrl: null, note: "Enlarge the logo", admin },
    ] as unknown as TaskRow["history"];
    const open = toTaskDetail(row({ history, revisionNote: "Enlarge the logo" } as Partial<TaskRow>));
    expect(open.revision).toBe(1);
    expect(open.revisionAdmin).toEqual(admin);
    // answered: the revision happened, but nothing is open any more
    const answered = toTaskDetail(row({ history, revisionNote: null, status: "done" } as Partial<TaskRow>));
    expect(answered.revision).toBe(1);
    expect(answered.revisionAdmin).toBeNull();
    // a first request is no revision
    const first = toTaskDetail(row({ history: [], revisionNote: null } as Partial<TaskRow>));
    expect(first.revision).toBe(0);
    expect(first.revisionAdmin).toBeNull();
  });

  it("the assigner is the sender, else the post's author", () => {
    expect(toTaskDetail(row()).assignedBy).toBe("Rina A.");
    expect(toTaskDetail(row({ createdBy: { name: "Putri" } })).assignedBy).toBe("Putri");
  });
});

describe("taskActivities", () => {
  const since = new Date("2026-11-10T00:00:00Z");
  const post = (title: string) => ({ content: JSON.stringify({ title }) });

  it("builds assigned, sent and template events, newest first, and counts only what the designer did as theirs", () => {
    const events = taskActivities(
      "dewi",
      {
        assigned: [{ sentAt: new Date("2026-11-16T07:22:00Z"), createdBy: { name: "Rina A." }, postJob: post("A") }],
        answered: [{ doneAt: new Date("2026-11-17T01:55:00Z"), postJob: post("B") }],
        templates: [{ name: "C", pillar: "Educational", createdAt: new Date("2026-11-16T09:00:00Z"), userId: "other", user: { name: "Putri" } }],
      },
      since,
      10,
    );
    expect(events.map((e) => [e.kind, e.title, e.mine])).toEqual([["sent", "B", true], ["template", "C", false], ["assigned", "A", false]]);
  });

  it("a task that lost its send time (cancelled) and an event older than the window are not events", () => {
    const events = taskActivities(
      "dewi",
      { assigned: [{ sentAt: null, createdBy: null, postJob: post("A") }], answered: [{ doneAt: new Date("2026-10-01T00:00:00Z"), postJob: post("B") }], templates: [] },
      since,
      10,
    );
    expect(events).toEqual([]);
  });

  it("keeps the newest few and sends nothing but the event", () => {
    const src = { assigned: [1, 2, 3].map((n) => ({ sentAt: new Date(`2026-11-1${n}T00:00:00Z`), createdBy: null, postJob: post(`P${n}`) })), answered: [], templates: [] };
    const events = taskActivities("dewi", src, since, 2);
    expect(events.map((e) => e.title)).toEqual(["P3", "P2"]);
    expect(Object.keys(events[0]).sort()).toEqual(["at", "by", "kind", "mine", "pillar", "title"]);
  });
});
