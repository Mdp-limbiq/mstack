import { Effect } from "effect"
import { documentsNow, whyAgain } from "../documents/now.ts"
import { fact } from "./known.ts"
import type { Known } from "./known.ts"
import { nowOf } from "./now.ts"
import type { Slots } from "./template.ts"
import { bullets, code, cut, entriesFor, inline, sentence, shortCommit } from "./words.ts"

// The slots of who keeps the documents.

/** Each page and each change is a line, and a list of files is not read to the end. */
const mostPages = 12

export const documenterSlots = Effect.fnUntraced(function*(known: Known) {
  const { merges, pages } = yield* documentsNow(known.place.path)
  const why = yield* whyAgain
  const slots: Slots = {
    "project.name": known.slots["project.name"],
    "project.instructions": yield* known.instructions,
    changes: merges.length === 0 ? undefined : fact((most) =>
      bullets(merges.map(({ change, commit, files, goal }) =>
        `${code(change)}, merged with ${code(shortCommit(commit))}: ${sentence(cut(goal, Math.min(most, 40), known.recordAt(`changes/${change}.md`)))} It changed ${inline(files.map(code), entriesFor(most))}.`
      ), Math.max(entriesFor(most), 3)), "changes/"),
    pages: pages.length === 0 ? undefined : {
      ...fact(bullets(pages.map(({ changes, path }) => `${code(path)}: ${inline(changes.map(code))}`), mostPages) + (why === undefined ? "" : `\n\n${why}`), "the base"),
      isLast: true
    },
    now: yield* nowOf(known)
  }
  return { slots }
})
