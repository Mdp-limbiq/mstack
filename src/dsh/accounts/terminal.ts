import { Context, Effect, Layer } from "effect"
import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"
import { Processes } from "../../core/services/platform.ts"
import { Unavailable } from "../../core/schema/errors.ts"

/** The owner at the keyboard. What is asked goes to the error output: the other one is of the answer of the program. */
export class Terminal extends Context.Service<Terminal, {
  readonly say: (text: string) => Effect.Effect<void>
  readonly ask: (question: string) => Effect.Effect<string, Unavailable>
  /** What is typed is not seen. */
  readonly secret: (question: string) => Effect.Effect<string, Unavailable>
  /** In the browser of the owner. Its address is said too, for when nothing opens. */
  readonly openPage: (address: string) => Effect.Effect<void>
}>()("mstack/Terminal") {}

const askFor = (question: string, isSecret: boolean) =>
  Effect.tryPromise({
    try: async (signal) => {
      const output = isSecret ? new Writable({ write: (_piece, _encoding, done) => done() }) : process.stderr
      const lines = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY })
      // Only now: from here on the terminal does not show what is typed
      if (isSecret) process.stderr.write(question)
      // Without it, control and C in a question only stops the reading
      lines.on("SIGINT", () => process.kill(process.pid, "SIGINT"))
      const ended = new Promise<never>((_, fail) => lines.once("close", () => fail(new Error("the input ended"))))
      try {
        return (await Promise.race([lines.question(isSecret ? "" : question, { signal }), ended])).trim()
      } finally {
        ended.catch(() => undefined)
        lines.close()
        if (isSecret) process.stderr.write("\n")
      }
    },
    catch: (error) => new Unavailable({ needs: "an answer in the terminal", says: error instanceof Error ? error.message : String(error) })
  })

const say = (text: string) => Effect.sync(() => void process.stderr.write(`${text}\n`))

export const layerTerminal = Layer.effect(Terminal, Effect.map(Processes, (processes) =>
  Terminal.of({
    say,
    ask: (question) => askFor(question, false),
    secret: (question) => askFor(question, true),
    openPage: (address) =>
      Effect.andThen(
        say(address),
        Effect.ignore(processes.run(process.platform === "darwin" ? "open" : "xdg-open", [address]))
      )
  })))
