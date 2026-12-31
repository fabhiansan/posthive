// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { AssistantMessageText } from "./AssistantMessageText";

afterEach(cleanup);

describe("AssistantMessageText", () => {
  it("renders plain text as a paragraph findable by its text, keeping line breaks", () => {
    const { container } = render(<AssistantMessageText text={"Here is your draft.\nSecond line."} />);
    expect(screen.getByText(/Here is your draft\./)).toBeTruthy();
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container.querySelector("p")?.className).toContain("whitespace-pre-wrap");
  });

  it("renders paragraphs, headings and lists", () => {
    render(<AssistantMessageText text={"# Title\n### Sub\n\nPara one\n\n- a\n- b\n\n1. x\n2. y"} />);
    expect(screen.getByRole("heading", { level: 2, name: "Title" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Sub" })).toBeTruthy();
    expect(screen.getByText("Para one").tagName).toBe("P");
    const [ul, ol] = screen.getAllByRole("list");
    expect(ul!.tagName).toBe("UL");
    expect(ol!.tagName).toBe("OL");
    expect(within(ul!).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a", "b"]);
    expect(within(ol!).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["x", "y"]);
  });

  it("renders a table inside a horizontal scroller", () => {
    const { container } = render(<AssistantMessageText text={"| Day | Topic |\n|---|---|\n| Mon | Safety |"} />);
    const table = screen.getByRole("table");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Day", "Topic"]);
    expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["Mon", "Safety"]);
    expect(container.querySelector("[style]")).toBeNull();
  });

  it("never renders raw HTML or scripts", () => {
    const { container } = render(<AssistantMessageText text={'<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n<b>bold</b>'} />);
    expect(container.querySelector("script, img, b")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("<b>bold</b>");
  });

  it("never makes buttons or links from the words", () => {
    const { container } = render(
      <AssistantMessageText text={"[Create draft](https://evil.test)\n\nGenerate\n\n<button>Generate</button>\n\n- [Approve](javascript:alert(1))\n\n| a |\n|---|\n| [Go](https://x.test) |"} />,
    );
    expect(container.querySelector("button, a, [role=button], [role=link], [onclick]")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.textContent).toContain("[Create draft](https://evil.test)");
  });

  it("renders literal backslash-n as separate blocks, never as \\n text", () => {
    const { container } = render(<AssistantMessageText text={String.raw`# Title\n\nIntro\n\n- a\n- b\n\n| Day | Topic |\n|---|---|\n| Mon | Safety |`} />);
    expect(container.textContent).not.toContain("\\n");
    expect(screen.getByRole("heading", { level: 2, name: "Title" })).toBeTruthy();
    expect(screen.getByText("Intro").tagName).toBe("P");
    expect(within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a", "b"]);
    expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["Mon", "Safety"]);
  });

  it("shows a Windows path literally and still formats the escaped newlines around it", () => {
    const { container } = render(
      <AssistantMessageText text={String.raw`Saved to C:\new\file.txt and \\server\share\new\n\n## **Next** steps\n- open _it_\n- C:\new\n\n| Path |\n|---|\n| C:\new\reports |`} />,
    );
    expect(screen.getByText(/Saved to/).textContent).toBe(String.raw`Saved to C:\new\file.txt and \\server\share\new`);
    expect(screen.getByRole("heading", { level: 2, name: "Next steps" })).toBeTruthy();
    expect(within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["open it", String.raw`C:\new`]);
    expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual([String.raw`C:\new\reports`]);
    expect(container.querySelectorAll("strong")).toHaveLength(1);
    expect(container.querySelectorAll("em")).toHaveLength(1);
    expect(container.querySelector("a, button, img, script, [onclick]")).toBeNull();
  });

  it("renders bold and italic in paragraphs, headings, list items and table cells", () => {
    const text = "## **Head** and *it*\n\nPara **b1** __b2__ *i1* _i2_\n\n- **li** _x_\n1. *num*\n\n| **H** | _I_ |\n|---|---|\n| **c** | *d* |";
    const { container } = render(<AssistantMessageText text={text} />);
    const pairs = (sel: string) => [...container.querySelectorAll(sel)].map((e) => `${e.parentElement!.tagName}:${e.textContent}`);
    expect(pairs("strong")).toEqual(["H2:Head", "P:b1", "P:b2", "LI:li", "TH:H", "TD:c"]);
    expect(pairs("em")).toEqual(["H2:it", "P:i1", "P:i2", "LI:x", "LI:num", "TH:I", "TD:d"]);
    expect(container.textContent).not.toMatch(/[*]|__/);
    expect(container.querySelector("p")?.className).toContain("whitespace-pre-wrap");
  });

  it("keeps unmatched and in-word markers literal", () => {
    const { container } = render(<AssistantMessageText text={"**open and foo_bar_baz and 2 * 3 * 4 and *dangling"} />);
    expect(container.querySelector("strong, em")).toBeNull();
    expect(container.textContent).toBe("**open and foo_bar_baz and 2 * 3 * 4 and *dangling");
  });

  it("keeps HTML inside emphasis as text and never makes links or buttons", () => {
    const { container } = render(
      <AssistantMessageText text={"**<script>alert(1)</script>** *<img src=x onerror=alert(1)>* **[Go](javascript:alert(1))** _<button>Go</button>_ **[x](https://x.test)**"} />,
    );
    expect(container.querySelector("script, img, button, a, [role], [onclick], [href]")).toBeNull();
    expect(container.querySelectorAll("strong")).toHaveLength(3);
    expect(container.querySelector("strong")?.textContent).toBe("<script>alert(1)</script>");
    expect(container.textContent).toContain("[Go](javascript:alert(1))");
    expect(container.textContent).toContain("<button>Go</button>");
  });

  it("falls back to plain text for malformed markdown", () => {
    const { container } = render(<AssistantMessageText text={"| a | b |\n|---|---|---|\n| c | d |\n\n##no space\n\n-nospace"} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(container.textContent).toContain("##no space");
    expect(container.textContent).toContain("-nospace");
  });
});
