import { describe, expect, it } from "vitest";
import { groupComments, type StudioComment } from "./StudioComments";

const c = (id: string, position: number, slideId: string | null): StudioComment => ({ id, targetId: `t${id}`, position, slideId, body: id, categories: ["design"], authorName: "A", createdAt: "" });
const shape = (g: ReturnType<typeof groupComments>) => g.map((x) => [x.label, x.index, x.comments.map((m) => m.id)]);

describe("groupComments", () => {
  it("places a verified comment by its slide id, ignoring its old position", () => {
    expect(shape(groupComments([c("a", 1, "sa"), c("b", 2, "sb")], ["sb", "sa"]))).toEqual([["Slide 1", 0, ["b"]], ["Slide 2", 1, ["a"]]]);
  });

  it("a slide id that left the deck stays under its old position, marked removed, with no index", () => {
    expect(shape(groupComments([c("a", 1, "sa"), c("b", 2, "gone")], ["sa", "sc"]))).toEqual([["Slide 1", 0, ["a"]], ["Slide 2 (removed)", null, ["b"]]]);
  });

  it("a comment without a slide id is never mapped to a current slide by position, whatever the deck", () => {
    const legacy = [c("a", 2, null), c("b", 3, null), c("z", 0, null)];
    const expected = [["Slide 0 (legacy mapping unavailable)", null, ["z"]], ["Slide 2 (legacy mapping unavailable)", null, ["a"]], ["Slide 3 (legacy mapping unavailable)", null, ["b"]]];
    expect(shape(groupComments(legacy, ["sa", "sb"]))).toEqual(expected); // an unchanged deck
    expect(shape(groupComments(legacy, ["sb", "sa"]))).toEqual(expected); // a reordered deck
    expect(shape(groupComments(legacy, []))).toEqual(expected); // the original slide no longer exists
    expect(groupComments(legacy, ["sa", "sb", "sc", "sd"]).every((g) => g.index === null && g.key.startsWith("legacy:"))).toBe(true);
  });

  it("a legacy group is never merged with a verified or removed group of the same position", () => {
    const groups = groupComments([c("v", 2, "sb"), c("l", 2, null), c("r", 2, "gone"), c("l2", 2, null)], ["sa", "sb"]);
    expect(shape(groups)).toEqual([["Slide 2", 1, ["v"]], ["Slide 2 (removed)", null, ["r"]], ["Slide 2 (legacy mapping unavailable)", null, ["l", "l2"]]]);
    expect(groups.map((g) => g.key)).toEqual(["slide:1", "removed:gone:2", "legacy:2"]);
  });

  it("current slides come first, in order; removed and legacy ones after, by position", () => {
    expect(shape(groupComments([c("g", 9, "gone"), c("b", 2, "sb"), c("l", 1, null), c("a", 1, "sa")], ["sa", "sb"]))).toEqual([
      ["Slide 1", 0, ["a"]],
      ["Slide 2", 1, ["b"]],
      ["Slide 1 (legacy mapping unavailable)", null, ["l"]],
      ["Slide 9 (removed)", null, ["g"]],
    ]);
  });
});
