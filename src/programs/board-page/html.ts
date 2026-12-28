// A page as a text. What comes from a record is a text, and becomes a part of the page only through `html`, that escapes
// it. So there is one place where that can be wrong.

export class Html {
  readonly text: string
  constructor(text: string) {
    this.text = text
  }
}

const marks: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;", "`": "&#96;" }
/** What no page may have, and what turns around the order of what is read: a text could pass for another. */
const unseen = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g
export const escaped = (text: string): string => text.toWellFormed().replaceAll(unseen, "\ufffd").replaceAll(/[&<>"'`]/g, (mark) => marks[mark]!)

type Part = string | number | Html | undefined | ReadonlyArray<Html>

const textOf = (part: Part): string =>
  part === undefined ? "" : part instanceof Html ? part.text : Array.isArray(part) ? part.map((one: Html) => one.text).join("") : escaped(String(part))

/** Only around a value of an attribute with quotes, or as the text of an element: never in a style, a name or an address. */
export const html = (texts: TemplateStringsArray, ...parts: ReadonlyArray<Part>): Html =>
  new Html(texts.reduce((all, text, at) => `${all}${textOf(parts[at - 1])}${text}`))
