// A sentence that decides something is looked for whole: a part of one may be denied by the rest of it.

/** A colon, a semicolon or a comma goes on after a blank line. */
const goesOn = /[:;,]$/
const quotes = [["«", "»"], ["“", "”"], ["‘", "’"], ["\"", "\""], ["'", "'"]] as const

const isItem = (line: string) => line.startsWith("- ")

/** Each paragraph and each item of a list, in one line and with no emphasis. An item starts with `- `, also one with a number. */
const partsOf = (text: string): ReadonlyArray<string> => {
  const found: Array<Array<string>> = [[]]
  for (const line of text.split("\n")) {
    const its = line.trim().replace(/^(?:[*+]|\d+[.)])\s/, "- ").replaceAll(/[*_`]/g, "").replaceAll(/\s+/g, " ")
    const last = found.at(-1)!
    if (isItem(its)) found.push([its])
    else if (its !== "") last.push(its)
    else if (last.length > 0 && !goesOn.test(last.at(-1)!)) found.push([])
  }
  return found.filter((lines) => lines.length > 0).map((lines) => lines.join(" "))
}

/** The text in one line, to look for something that may be cut by the end of one. */
export const inOneLine = (text: string): string => partsOf(text).join(" ")

/** An item of a list is one of them, whole: what is over the list may deny it. */
export const sentencesOf = (text: string): ReadonlyArray<string> =>
  partsOf(text).flatMap((one) => isItem(one) ? [one] : one.split(/(?<=(?<!\.)[.!?][»”’"')]{0,2})(?<!\b(?:e\.g|i\.e)\.) /))

const withNoStop = (sentence: string) => sentence.replace(/[.!]$/, "")

/** What it says, with no full stop and no quotes around it: whoever copies one from a help copies them too. */
export const bare = (sentence: string): string => {
  const its = withNoStop(sentence)
  return quotes.some(([open, close]) => its.length > 1 && its.startsWith(open) && its.endsWith(close)) ? withNoStop(its.slice(1, -1)) : its
}
