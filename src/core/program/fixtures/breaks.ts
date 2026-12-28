import { Effect, Layer, Schema } from "effect"
import { EventEmitter } from "node:events"
import { Unavailable } from "../../schema/errors.ts"
import { everybody } from "../caller.ts"
import { contract, form, program } from "../contract.ts"
import { argument } from "../fields.ts"

// A program that breaks in several places, always with a text that nobody may keep.

export const planted = "sk-planted-7731 of /Users/somebody/facturas"

const breakHere = Effect.sync((): string => {
  throw new TypeError(planted)
})

/** Where this is called from: the line of a stack, with a place that the source map of the bundle knows. */
const placeHere = () => new Error().stack!.split("\n").slice(2, 3).join("")

/** Its message says a place of mstack. */
const disguise = () => new RangeError(`${planted}\n${placeHere()}`)

const again = () => {
  throw new TypeError(planted)
}

const ways = {
  /** Where nothing waits for it, and more than once. */
  "in-timer": Effect.callback<string>(() => void setInterval(again, 1)),
  "in-event": Effect.callback<string>(() => void setImmediate(() => new EventEmitter().emit("error", new RangeError(planted)))),
  "in-rejection": Effect.callback<string>(() => void Promise.reject(new SyntaxError(planted))),
  /** In a part that cannot be interrupted, and that never ends because of it. */
  "in-acquire": Effect.scoped(Effect.acquireRelease(Effect.callback<string>(() => void setTimeout(again, 1)), () => Effect.void)),
  /** With something to put away, that is told at once. */
  "in-use": Effect.scoped(Effect.andThen(
    Effect.acquireRelease(Effect.void, () => Effect.sync(() => void process.stdout.write("put away\n"))),
    Effect.callback<string>(() => void setTimeout(again, 1))
  )),
  /** Asked to stop, it takes its time to put away what it used. */
  "slow-to-stop": Effect.scoped(Effect.andThen(
    Effect.acquireRelease(
      Effect.sync(() => void process.stdout.write("ready\n")),
      () => Effect.andThen(Effect.sleep("50 millis"), Effect.sync(() => void process.stdout.write("put away\n")))
    ),
    Effect.never
  )),
  /** The same, when it was already asked to stop. */
  "when-stopped": Effect.uninterruptible(Effect.callback<string>(() => {
    process.once("SIGTERM", () => void setTimeout(again, 1))
    process.stdout.write("ready\n")
  })),
  /** What broke is not an error, or cannot be read. */
  "null": Effect.sync((): string => {
    throw null
  }),
  unreadable: Effect.sync((): string => {
    throw Object.defineProperty(new TypeError(planted), "stack", { get: again })
  }),
  "in-rejection-of-nothing": Effect.callback<string>(() => void setTimeout(() => void Promise.reject(), 1)),
  here: breakHere,
  /** The same place, when another step got there. */
  "here-later": Effect.andThen(Effect.sleep("1 millis"), breakHere),
  there: Effect.sync((): string => {
    throw new TypeError(planted)
  }),
  unavailable: Effect.suspend(() => Effect.fail(new Unavailable({ needs: planted, says: planted }))),
  disguised: Effect.sync((): string => {
    throw disguise()
  }),
  /** The same, and somebody read its stack and then changed its message, so the stack does not have the one of now. */
  edited: Effect.sync((): string => {
    const error = new RangeError(`${planted}\n${placeHere()}\nand no more`)
    error.message = `it broke, ${error.stack!.length} characters: ${error.message}`
    throw error
  }),
  /** Effect makes the error, in the same place for all, and keeps the one that was thrown as its cause. */
  "in-promise": Effect.tryPromise(async (): Promise<string> => {
    throw new TypeError(planted)
  }).pipe(Effect.orDie),
  "in-another-promise": Effect.tryPromise(async (): Promise<string> => {
    throw new TypeError(planted)
  }).pipe(Effect.orDie),
  /** An error with the name of somebody else's class. */
  foreign: Effect.sync((): string => {
    throw Object.assign(new Error(planted), { name: planted })
  })
}

const its = contract({
  name: "breaks",
  runsOn: "project",
  forms: {
    only: form({
      does: "Breaks",
      input: { how: argument.required(Schema.Literals(Object.keys(ways) as Array<keyof typeof ways>), "Where") },
      output: Schema.String,
      who: everybody
    })
  }
})

export default program(its, { only: { run: ({ how }): Effect.Effect<string, Unavailable> => ways[how] } }, Layer.empty)
