// The text of a message, as the board keeps it whole. The package changes some texts and refuses others:
//
//   `@name` of somebody who wrote on the board      becomes `@[local:user:name]`
//   a block of code marked `json#…`                 is refused, unless it is one of the board's own forms
//   the character NUL, or half of a pair            is refused
//
// A mark with no width after the `@` or before the `#` stops the first two, and the text reads the same. Each mark counts
// in the length that the board takes, so a text with thousands of names has a small `@` in place of each one.

const mark = "\u2060"
const small = "\uFE6B"
/** One more is `text_too_long`. */
const longest = 10_000

export const asOnBoard = (text: string): string => {
  const kept = text.toWellFormed().replaceAll("\0", "\uFFFD").replaceAll("json#", `json${mark}#`)
  const marked = kept.replace(names, `@${mark}`)
  return marked.length <= longest ? marked : kept.replace(names, small)
}
const names = /(?<![\w@.-])@(?=[a-z0-9])/gi

/** What was written. Only a text that had one of those characters itself comes back without it, so two texts are compared with `asOnBoard`. */
export const fromBoard = (text: string): string => text.replaceAll(`@${mark}`, "@").replaceAll(small, "@").replaceAll(`json${mark}#`, "json#")
