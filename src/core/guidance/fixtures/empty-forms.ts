import { Result } from "effect"
import { parseMarkdown } from "../../schema/codec.ts"
import { read } from "./texts.ts"

// The empty forms of the guides `architecture` and `architecture-target`, and the same ones filled in, for the tests that hold
// them against the records.

const formsOf = (path: string) => [...read(path).matchAll(/^~~~markdown\n([\s\S]*?)^~~~$/gm)].map(([, text]) => text!)

const forms = [...formsOf("work/architecture.md"), ...formsOf("work/architecture-target.md")]
if (forms.length !== 3) throw new Error(`the guides have ${forms.length} forms, and not one for a point, a target and a stage`)
const [point, target, stage] = forms as [string, string, string]
export const emptyForms = { point, target, stage }

export const headerOf = (text: string) => Result.getOrThrow(parseMarkdown(text)).header as Readonly<Record<string, unknown>>

/** Who fills one in writes in each empty text and under each heading, and leaves the rest as it is. */
export const filledIn = (form: string): string =>
  form.replaceAll(`""`, `"What it says"`).replaceAll("…", "a-name").replaceAll(/^(## .*)$/gm, "$1\nWhat is known.")
