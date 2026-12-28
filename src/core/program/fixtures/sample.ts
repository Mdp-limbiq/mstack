import { Effect, Layer, Schema, Stream } from "effect"
import { appendFileSync } from "node:fs"
import { Misused, Refused, TimedOut, Unavailable } from "../../schema/errors.ts"
import { everybody } from "../caller.ts"
import { contract, Done, form, program } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Place } from "../place.ts"

// A program for the tests of the frame, with one form for each thing that a real one does.

const Row = Schema.Struct({ name: Schema.String, size: Schema.Int })

export const sampleContract = contract({
  name: "sample",
  runsOn: "project",
  forms: {
    nothing: form({ does: "Does nothing", input: {}, output: Done, who: everybody }),
    echo: form({
      does: "Gives back a text",
      input: { times: option.number(Schema.Int, "How many"), body: input.prose("The text") },
      output: Schema.String,
      who: everybody
    }),
    page: form({
      does: "A text with a header",
      input: { title: input.header(Schema.String, "Its title"), body: input.prose("The text") },
      output: Schema.Struct({ title: Schema.optionalKey(Schema.String), body: Schema.String }),
      who: everybody
    }),
    keys: form({
      does: "Keys in YAML",
      input: {
        id: argument.required(Schema.String, "Its id"),
        goal: input.key(Schema.String, "The goal"),
        files: input.optionalKey(Schema.Array(Schema.String), "The files")
      },
      output: Schema.Struct({ id: Schema.String, goal: Schema.String, files: Schema.optionalKey(Schema.Array(Schema.String)) }),
      who: everybody
    }),
    rows: form({
      does: "Gives back rows",
      input: { rows: input.ndjson(Schema.Array(Row), "The rows") },
      output: Row,
      many: true,
      who: everybody
    }),
    count: form({
      does: "Many lines",
      input: { to: argument.required(Schema.FiniteFromString, "The last one") },
      output: Schema.Int,
      many: true,
      who: everybody
    }),
    end: form({
      does: "Ends in one way",
      input: { how: argument.required(Schema.Literals(["refused", "misused", "unavailable", "time", "broken", "no", "later"]), "How") },
      output: Schema.Struct({ code: Schema.Literals([0, 1, 4]) }),
      who: everybody,
      refusals: ["sample-rule"]
    }),
    add: form({
      does: "Writes one line in a file",
      input: { line: option.required(Schema.String, "The line"), change: option.text(Schema.String, "Of whom", { filled: true }) },
      output: Schema.Struct({ added: Schema.String }),
      who: everybody,
      writes: true
    }),
    who: form({
      does: "Says who calls and where",
      input: {},
      output: Schema.Struct({ caller: Schema.Unknown, project: Schema.Unknown }),
      who: everybody
    }),
    faults: form({
      does: "Many lines, and the answer is no",
      input: { to: argument.required(Schema.FiniteFromString, "The last one") },
      output: Schema.Int,
      many: true,
      who: everybody
    }),
    hold: form({ does: "Says one line and does not end", input: {}, output: Schema.String, many: true, who: everybody }),
    stay: form({
      does: "The same, and stopping it is how it ends",
      input: {},
      output: Schema.String,
      many: true,
      who: everybody,
      endsWhenStopped: true
    }),
    seen: form({
      does: "Reads, or writes with one option",
      input: { shown: option.text(Schema.String, "What was shown"), words: input.optionalProse("With --shown: what the owner wrote") },
      readsInput: ({ shown }) => shown !== undefined,
      output: Done,
      who: everybody,
      writes: ({ shown }) => shown !== undefined
    }),
    owner: form({ does: "Only for the owner", input: {}, output: Done, who: ["owner"] })
  }
})

const ends = {
  refused: new Refused({ rule: "sample-rule", says: "It has no goal", satisfy: "Give it one" }),
  misused: new Misused({ says: "that is not a day" }),
  unavailable: new Unavailable({ needs: "git", says: "it did not answer" }),
  time: new TimedOut({ says: "ten minutes passed" })
}

const breakInside = (): never => {
  throw new TypeError("a secret of /Users/somebody/project")
}

export default program(sampleContract, {
  nothing: { run: () => Effect.succeed({ done: true as const }) },
  echo: { run: ({ body }) => Effect.succeed(body) },
  page: { run: (given) => Effect.succeed(given) },
  keys: { run: (given) => Effect.succeed(given) },
  rows: { run: ({ rows }) => Stream.fromIterable(rows), print: ({ name, size }) => `${name} ${size}` },
  count: { run: ({ to }) => Stream.range(1, to) },
  end: {
    run: ({ how }) => {
      if (how === "no") return Effect.succeed({ code: 1 as const })
      if (how === "later") return Effect.succeed({ code: 4 as const })
      return how === "broken" ? Effect.sync(breakInside) : Effect.fail(ends[how])
    },
    code: ({ code }) => code
  },
  add: {
    // The second line has what a program would write in its transaction
    run: ({ line }, { kept }) =>
      Effect.gen(function*() {
        const { env } = yield* Place
        appendFileSync(env["SAMPLE_FILE"]!, `${line}\n`)
        const row = kept?.({ added: line })
        if (row !== undefined) appendFileSync(env["SAMPLE_FILE"]!, `${row.program} ${row.output}\n`)
        return { added: line }
      })
  },
  who: {
    run: (_, { caller }) =>
      Effect.gen(function*() {
        const project = yield* (yield* Place).project
        return { caller, project }
      })
  },
  faults: { run: ({ to }) => Stream.range(1, to), code: () => 1 },
  hold: { run: () => Stream.concat(Stream.make("ready"), Stream.never) },
  stay: { run: () => Stream.concat(Stream.make("ready"), Stream.never) },
  seen: { run: () => Effect.succeed({ done: true as const }) },
  owner: { run: () => Effect.succeed({ done: true as const }) }
}, Layer.empty)
