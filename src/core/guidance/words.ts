import { wordsIn } from "../schema/records/record.ts"

// How a fact is written in a prompt. No text is made by a model.

/** The most that a text of a record takes. */
export const mostWords = 120
/** The most entries of a list. */
export const mostEntries = 5

/** A list gets shorter too when there is little room for each text. */
export const entriesFor = (most: number): number => (most >= 45 ? mostEntries : most >= 20 ? 4 : 3)

/** `path`: where the rest is, when what is around does not say it. */
export const cut = (text: string, most: number = mostWords, path?: string): string => {
  const whole = text.trim()
  if (wordsIn(whole) <= most) return whole
  const words = [...whole.matchAll(/\S+/g)]
  const last = words[most - 1]!
  return `${whole.slice(0, last.index + last[0].length)} …${path === undefined ? "" : ` The rest is in \`${path}\`.`}`
}

/** With its end, so that another sentence can follow. */
export const sentence = (text: string): string => {
  const whole = text.trim()
  return whole === "" || /[.!?…]["'»”)\]`*]*$/.test(whole) ? whole : `${whole}.`
}

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

export const code = (text: string): string => `\`${text}\``

/** The first ones, and how many more there are. */
export const listed = (all: ReadonlyArray<string>, most: number = mostEntries): ReadonlyArray<string> =>
  all.length <= most ? all : [...all.slice(0, most), `${all.length - most} more`]

/** `a, b and c`. */
export const inline = (all: ReadonlyArray<string>, most?: number): string => {
  const some = listed(all, most)
  return some.length < 2 ? some.join("") : `${some.slice(0, -1).join(", ")} and ${some.at(-1)}`
}

/** One line for each. */
export const bullets = (all: ReadonlyArray<string>, most?: number): string => listed(all, most).map((one) => `- ${one}`).join("\n")

const small = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
export const count = (many: number): string => small[many] ?? String(many)

export const shortCommit = (commit: string): string => commit.slice(0, 12)

/** The hour, with the day when it was not today. In UTC, as the store has it. */
export const since = (at: string, now: string): string => (at.slice(0, 10) === now.slice(0, 10) ? "" : `${at.slice(0, 10)} `) + at.slice(11, 16)
