"use client";

import { createContext, useContext } from "react";
import { FIELD_DOM_ID, type EditorField } from "@/lib/post-editor";

/**
 * Which fields of the form are marked as a problem right now (only after a button was pressed that could not go on, and only the ones still
 * wrong). A card reads this instead of getting a prop for each field, so the marks reach every card without changing their signatures.
 */
const Marks = createContext<ReadonlySet<EditorField>>(new Set());
export const EditorMarksProvider = Marks.Provider;

/** `invalid(field)` is true when the field is marked; `domId(field)` is the id the page scrolls to and focuses. */
export function useEditorMarks() {
  const marked = useContext(Marks);
  return { invalid: (field: EditorField): true | undefined => (marked.has(field) ? true : undefined), domId: (field: EditorField) => FIELD_DOM_ID[field] };
}
