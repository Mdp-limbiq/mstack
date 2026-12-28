import { Effect } from "effect"
import type { InboxItem } from "../../src/core/program/contracts/inbox.ts"
import type { Computer } from "../live/first-change/computer.ts"
import { readRecords } from "./now.ts"
import type { Wanted } from "./team.ts"

// The chat of the owner. Its programs are killed too, and then it does what a person would: it looks at what is there, and
// calls again when it is not done.

type Item = typeof InboxItem.Type
/** 128 and the number of SIGKILL: what a shell says of a program that was killed. */
const killed = 137

/** Until it ends by itself. One that was refused says why. */
const untilItEnds = (its: Computer, args: ReadonlyArray<string>, stdin?: string) =>
  Effect.gen(function*() {
    while (true) {
      const said = yield* its.say(args, stdin)
      if (said.code !== killed) return said
    }
  })

export const textOf = (all: ReadonlyArray<Wanted>) => `Quiero estos archivos en el producto, y que cada uno diga ok: ${all.map(({ file }) => file).join(", ")}.\n`

export const anIdea = "Quisiera pensar en otra cosa"

export const makeOwner = (computer: Computer, problem: (text: string) => void) => {
  const found = (all: ReadonlyArray<Wanted>) =>
    Effect.sync(() => [...readRecords(computer.project).requests].find(([, { text }]) => text.includes(all[0]!.file)))
  const inbox = Effect.gen(function*() {
    const said = yield* untilItEnds(computer, ["inbox", "--json"])
    if (said.code !== 0) return []
    return said.out.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Item)
  })
  const attempt = Effect.fnUntraced(function*(args: ReadonlyArray<string>, stdin?: string) {
    const said = yield* computer.say(args, stdin)
    // After a kill the records say whether it was done
    if (said.code !== 0 && said.code !== killed) problem(`\`mstack ${args.join(" ")}\` ended with ${said.code}: ${said.err}`)
  })

  const ideas = () => [...readRecords(computer.project).requests].filter(([, { state, text }]) => state === "draft" && text.includes(anIdea))
  let isThinking = false
  /** What each answer to the team was refused with. Once is of a call that a kill cut: it was done already. */
  const refused = new Map<string, number>()

  return {
    /** The owner says something and takes it back, at any moment and with nobody waiting for it. */
    think: Effect.suspend(() => {
      if (isThinking) return Effect.void
      isThinking = true
      const [one] = ideas()
      const args = one === undefined ? ["request", "draft"] : ["request", "withdraw", one[0]]
      return Effect.ensuring(attempt(args, one === undefined ? `${anIdea}.\n` : undefined), Effect.sync(() => void (isThinking = false)))
    }),
    /** Takes back what is left of that. */
    forget: Effect.gen(function*() {
      for (const [id] of ideas()) yield* attempt(["request", "withdraw", id])
    }),
    /** From nothing to a request that the team can take. Gives its id. */
    ask: Effect.fnUntraced(function*(all: ReadonlyArray<Wanted>) {
      while (true) {
        const now = yield* found(all)
        if (now === undefined) {
          yield* attempt(["request", "draft"], textOf(all))
          continue
        }
        const [id, { state }] = now
        if (state !== "draft") return id
        const item = (yield* inbox).find(({ mark }) => mark.startsWith(`request/${id}@`))
        if (item === undefined) continue
        yield* untilItEnds(computer, ["inbox", "--shown", item.mark])
        yield* attempt(item.next.split(" ").slice(1))
      }
    }),
    /** What passed up to the owner because nobody of the team did it: a session that fell, or a CTO that did not answer. */
    help: Effect.gen(function*() {
      for (const { class: its, mark, next } of yield* inbox) {
        if (its !== "team") continue
        yield* untilItEnds(computer, ["inbox", "--shown", mark])
        const args = next.split(" ").slice(1)
        const said = yield* untilItEnds(computer, args, args[0] === "send" ? "Sigue con esto, por favor.\n" : undefined)
        if (said.code === 0) continue
        const times = (refused.get(next) ?? 0) + 1
        refused.set(next, times)
        if (times === 3) problem(`the inbox says \`${next}\`, and three times it ended with ${said.code}: ${said.err}`)
      }
    }),
    /** Whether the team said that it is done, and the owner said that it holds. */
    accept: Effect.fnUntraced(function*(all: ReadonlyArray<Wanted>) {
      const now = yield* found(all)
      if (now === undefined || now[1].state !== "done") return now?.[1].state === "accepted"
      const [id] = now
      const item = (yield* inbox).find(({ mark }) => mark.startsWith(`request/${id}@`))
      if (item !== undefined) yield* untilItEnds(computer, ["inbox", "--shown", item.mark])
      yield* attempt(["request", "accept", id], `cat of each one says ok: ${all.map(({ file }) => file).join(", ")}`)
      return (yield* found(all))?.[1].state === "accepted"
    })
  }
}
