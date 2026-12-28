"use client";

import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { designLinkProblem } from "@/lib/post-editor";
import { useEditorMarks } from "./editorMarks";

type Props = {
  value: string;
  /** What the post held when it was loaded: a plan import may have left plain text ("ask Rina"), which shows as it is until it is changed. */
  was: string;
  onChange: (value: string) => void;
  /** Read only: nothing here can be changed (the post is locked for this person). */
  locked: boolean;
};

/** The link to the pictures and files the designer may use. Optional; a changed value has to be an https link. */
export function SupportingAssetsCard({ value, was, onChange, locked }: Props) {
  const { invalid, domId } = useEditorMarks();
  const problem = value !== was ? designLinkProblem(value) : null;
  return (
    <Card className="gap-3 border-0 p-5" role="region" aria-labelledby="supporting-assets-heading">
      <h2 id="supporting-assets-heading" className="type-body-sb-m text-fg">Supporting assets</h2>
      <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
        <label className="block">
          <span className="type-body-sb-xs text-muted">Supporting assets link (optional)</span>
          <Input
            id={domId("assetNotes")}
            value={value}
            maxLength={500}
            onChange={(e) => onChange(e.target.value)}
            placeholder="https://drive.google.com/…"
            className="mt-1.5"
            aria-invalid={problem ? true : invalid("assetNotes")}
          />
          {problem && <span role="alert" className="mt-1.5 block type-body-r-xs text-red-600">{problem}</span>}
        </label>
      </fieldset>
      <p className="type-body-r-xs text-muted">The designer opens this from their task. A plan import fills it in.</p>
    </Card>
  );
}
