import { Effect, Layer, Stream } from "effect"
import { closedElsewhere, closesIn, followInbox, inboxItems, markShown, progressLine } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { inbox } from "../core/program/contracts/inbox.ts"
import type { InboxItem } from "../core/program/contracts/inbox.ts"
import { Place } from "../core/program/place.ts"
import { layerAsk } from "../notifier/ask.ts"
import { printedIn } from "../notifier/chat-file.ts"
import { chatFiles } from "../notifier/layers.ts"
import { isRefusedMark, refusedItems, showRefused } from "../notifier/refused.ts"
import { orFail, waitingIn } from "../notifier/several.ts"
import { readInbox } from "../notifier/wakes.ts"
import { ownerSideHere } from "./owner-side/layer.ts"
import { projectsOf } from "./owner-side/projects.ts"

type Item = typeof InboxItem.Type
type Output = (typeof inbox.forms.only.output)["Type"]

const isItem = (one: Output): one is Item => "class" in one

const itemText = ({ mark, more = 0, next, text }: Item): string =>
  [
    `[${mark}]${more === 0 ? "" : ` ${more} more ${more === 1 ? "decision waits" : "decisions wait"} after this one`}`,
    text,
    `-> ${next}`
  ].join("\n\n")

export default program(inbox, {
  only: {
    run: ({ after = 0, all, follow, shown }, call) =>
      Stream.unwrap(Effect.gen(function*() {
        if (follow === true) {
          yield* (yield* Place).project
          return followInbox(after) satisfies Stream.Stream<Output, unknown, unknown>
        }
        const projects = yield* projectsOf(all === true)
        const [first, ...others] = projects
        if (shown !== undefined) {
          const said = yield* isRefusedMark(shown)
            ? Effect.map(showRefused(shown, call.caller), (progress) => ({ progress }))
            : markShown(shown, call, (item) => Effect.map(progressLine(item), (progress) => ({ progress })))
          yield* printedIn(call.caller, [{ project: first!.name, mark: shown }])
          return Stream.make<[Output]>(said)
        }
        const read = Effect.gen(function*() {
          if (others.length === 0 && first!.host === null) {
            // `waitingIn` asks this as a service, and adds them itself
            const items = [...yield* inboxItems, ...(call.caller._tag === "Service" ? [] : yield* refusedItems(first!))]
            const closes = (yield* closesIn(call.caller))(first!)
            return { items: closes ? items : items.map((one) => ({ ...one, next: closedElsewhere(first!) })), unread: [] }
          }
          const found = yield* waitingIn(projects, call)
          return yield* orFail(found, found.items.length === 0)
        })
        const { items } = yield* readInbox(call.caller, projects.map(({ name }) => name), read)
        return Stream.fromIterable<Output>(items)
      })),
    printAll: (outputs) =>
      outputs.length === 0
        ? "Nothing waits for the owner."
        : outputs.map((one) => (isItem(one) ? itemText(one) : "progress" in one ? "Recorded as shown." : JSON.stringify(one))).join("\n\n\n")
  }
}, Layer.mergeAll(ownerSideHere, layerAsk, chatFiles))
