import { Effect, Option } from "effect"
import { documenter, documentsNow, nothingIsFalse, whyAgain } from "../documents/now.ts"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { duty } from "../services/duties.ts"
import { firstOf } from "./state/in-one-message.ts"

/** What the documenter writes is of the project, and of no line. */
const subject = "documents"

/** Every program has its place, and a duty names only what all of them need. */
const now = Effect.gen(function*() {
  const place = Option.getOrUndefined(yield* Effect.serviceOption(Place))
  if (place === undefined) return yield* new Unavailable({ needs: "the project's folder", says: "nobody says where it is" })
  return yield* documentsNow((yield* place.project).path)
}).pipe(Effect.catchTag("Misused", ({ says }) => Effect.fail(new Unavailable({ needs: "the project's folder", says }))))

/** Whole, because the message is written once and each update has a new session: that one has only this and its prompt. */
const says = "the pages that speak of what was merged: read each one, correct what is false now, and hand it over. If nothing in them is false, " +
  `open the change all the same and tell the general CTO, with \`send\`, to abandon it with this reason and not a word more: «${nothingIsFalse}»`

export default duty({
  kind: "document",
  owes: Effect.map(now, ({ merges, pages }) =>
    pages.length === 0 ? [] : [{ address: documenter, subject, since: merges.at(-1)!.at, facts: { merges: merges.map(({ commit }) => commit) } }]),
  says: () => says,
  message: () =>
    Effect.map(Effect.all([now, whyAgain]), ([{ merges, pages }, why]) => ({
      kind: "duty",
      from: "supervisor",
      to: documenter,
      subject,
      body: {
        text: `You owe ${says}. Open a change of the kind \`document\` with \`open --self\`.\n\n` +
          `**What was merged**\n${merges.map(({ change, goal }) => `- ${change}: ${goal}`).join("\n")}\n\n` +
          `**The pages that speak of it**\n${pages.map(({ changes, path }) => `- ${path}: ${firstOf(changes, 5)}`).join("\n")}\n\n` +
          "With any other reason they are owed again." + (why === undefined ? "" : ` ${why}`)
      }
    }))
})
