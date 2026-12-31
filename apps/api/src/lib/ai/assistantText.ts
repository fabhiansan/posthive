// The assistant's chat prose: a model sometimes double-escapes a newline inside a JSON string, so after JSON.parse the text holds a literal
// backslash + "n". Only those line breaks are repaired (CRLF first, so it becomes one break); tabs, quotes and any other text are left alone.
// A Windows drive or UNC path (C:\new\file, \\server\share\new) is kept as written: its "\n" is a folder name, not a line break.
// shortcut: a path segment that starts with "\n" or "\r" and runs on into letters or digits (C:\new\nNext) reads as a path; a break followed by
// a space, a backslash, the end of the text or a bullet, heading, quote or table mark is still repaired. Upgrade only if the model is seen to break this.
// Used on the messages shown to the person only, never on generated content (captions, titles, key points, suggestions).
const PATH_PART = String.raw`[^\s\\/:*?"<>|]`;
const PATH_SEGMENT = String.raw`\\(?!(?:r\\n|[nr])(?=$|[\s\\\-*#>|]))${PATH_PART}+`;
const PATH_OR_BREAK = new RegExp(String.raw`(?:(?<!\w)|(?<=\\[nr]))((?:[A-Za-z]:|\\\\${PATH_PART}+)(?:${PATH_SEGMENT})+)|\\r\\n|\\n|\\r`, "g");
export const normalizeAssistantNewlines = (value: string): string => value.replace(PATH_OR_BREAK, (m, path?: string) => (path ? m : "\n"));

/** Shared prompt rule for the chat prose: the markdown subset the chat renders and how a line break must be written in the JSON. */
export const ASSISTANT_FORMAT_RULE =
  "It may use a simple markdown subset (paragraphs, headings, bullet and numbered lists, pipe tables, **bold** or __bold__ and *italic* or _italic_) but never HTML, links, buttons or action syntax. " +
  'Write a line break inside a JSON string as the standard JSON escape \\n (one backslash). Never double-escape it as \\\\n, which would show a literal backslash and n to the person.';
