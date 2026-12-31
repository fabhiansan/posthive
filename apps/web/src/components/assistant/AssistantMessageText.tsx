import { parseAssistantText, parseInline } from "@/lib/assistantText";

/** Plain text with **bold** / *italic* as <strong> / <em>. Every span is a React text node: never HTML, links or buttons. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((s, i) =>
        s.type === "strong" ? <strong key={i}>{s.text}</strong> : s.type === "em" ? <em key={i}>{s.text}</em> : s.text,
      )}
    </>
  );
}

/** An assistant answer as text-only React nodes (paragraphs, headings, lists, tables). Never HTML, links or buttons: actions stay structured in the app. */
export function AssistantMessageText({ text }: { text: string }) {
  const blocks = parseAssistantText(text);
  return (
    <div className="flex flex-col gap-2 break-words">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "heading":
            return b.level === 2 ? (
              <h2 key={i} className="type-body-sb-m text-fg"><Inline text={b.text} /></h2>
            ) : (
              <h3 key={i} className="type-body-sb-s text-fg"><Inline text={b.text} /></h3>
            );
          case "list": {
            const List = b.ordered ? "ol" : "ul";
            return (
              <List key={i} className={b.ordered ? "list-decimal pl-5" : "list-disc pl-5"}>
                {b.items.map((item, j) => <li key={j}><Inline text={item} /></li>)}
              </List>
            );
          }
          case "table":
            return (
              <div key={i} className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-left type-body-r-xs">
                  <thead className="bg-surface text-fg">
                    <tr>{b.header.map((c, j) => <th key={j} scope="col" className="border-b border-border px-2 py-1.5 type-body-sb-xs"><Inline text={c} /></th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r} className="border-b border-border last:border-b-0">
                        {row.map((c, j) => <td key={j} className="px-2 py-1.5 align-top text-fg"><Inline text={c} /></td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return <p key={i} className="whitespace-pre-wrap"><Inline text={b.text} /></p>;
        }
      })}
    </div>
  );
}
