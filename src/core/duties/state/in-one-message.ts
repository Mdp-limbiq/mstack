import { Effect } from "effect"
import { longestBody } from "../../schema/messages.ts"
import type { ProjectStore } from "../../services/store.ts"

/** Two names of a long list say what it is about. */
export const firstOf = (names: ReadonlyArray<string>, most: number, between = ", "): string =>
  names.length <= most ? names.join(between) : `${names.slice(0, most).join(between)}${between}and ${names.length - most} more`

/**
 * A text as the board takes it. One that is too long would be refused each time that it is sent, and who owes it would
 * never know. It is cut at the end of a line, and it says where all of it is. `lengthOf`: of a message with that text.
 */
export const inOneMessage = Effect.fnUntraced(function*(
  store: Pick<ProjectStore, "keepText">,
  text: string,
  lengthOf: (text: string) => number = ({ length }) => length
) {
  if (lengthOf(text) <= longestBody) return text
  const { path } = yield* store.keepText(text)
  const last = `\n\n… It does not fit in a message, and it is cut here. All of it is in the file .mstack/state/${path} of the project.`
  const cutAt = (most: number) => {
    const start = text.slice(0, most)
    const end = start.lastIndexOf("\n")
    // A text of one line has no better place
    return `${end > most / 2 ? start.slice(0, end) : start}${last}`
  }
  let most = longestBody - last.length
  while (lengthOf(cutAt(most)) > longestBody) most = Math.floor(most * 0.9)
  return cutAt(most)
})
