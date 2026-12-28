import { Effect, Schema, Stream } from "effect"
import type { Layer } from "effect"
import type { Misused, Refused, TimedOut, Unavailable } from "../schema/errors.ts"
import type { Uuid } from "../schema/ids.ts"
import type { AlreadyKept, KeptCall } from "../services/call-log.ts"
import type { FileFailed, GitRefused, Locked } from "../services/platform.ts"
import type { Caller, Who } from "./caller.ts"
import { schemaOf } from "./fields.ts"
import type { Fields, InputOf, Plain } from "./fields.ts"
import type { Place } from "./place.ts"

// The frame of a program. Its contract is data: names, options, who may run it and what it refuses. The command line,
// the tools of the roles, the help and the tests of the prompts are all made from it.

/** Where it runs when the team is on a server: the owner's computer, the project's through SSH, or whichever it is on. */
export type RunsOn = "owner" | "project" | "both"

export interface Form<F extends Fields = Fields, O extends Plain = Plain, Many extends boolean = boolean> {
  readonly does: string
  readonly input: F
  /** One result, or each item of `many`. */
  readonly output: O
  /** It gives a list, or goes on giving: NDJSON with `--json`. */
  readonly many: Many
  readonly who: ReadonlyArray<Who>
  /**
   * It changes something, so it takes `--request-id`, and giving it twice with one id changes nothing. A function when
   * only some of its options write: `writesWith` answers for one call.
   */
  readonly writes: boolean | ((given: InputOf<F>) => boolean)
  /** It serves until it is asked to stop, so a signal ends it with 0. In any other form it ends with 3: it could not finish. */
  readonly endsWhenStopped: boolean | ((given: InputOf<F>) => boolean)
  /** For a project of a server: this call begins on this computer, that has something of it which the server does not know. */
  readonly startsHere?: ((given: InputOf<F>) => boolean) | undefined
  /** When what it can take on standard input goes only with some of its options. In any other call nobody waits for it. */
  readonly readsInput?: ((given: InputOf<F>) => boolean) | undefined
  /** The ids of the rules by which this form ends with 1, besides the ones of `everyProgram`. */
  readonly refusals: ReadonlyArray<string>
  /** Whether what was given makes sense together. A sentence is a wrong use, code 2. */
  readonly together?: ((given: InputOf<F>) => string | undefined) | undefined
}

export type Forms = Readonly<Record<string, Form<any, any, boolean>>>

export interface Contract<Name extends string = string, F extends Forms = Forms> {
  readonly name: Name
  readonly runsOn: RunsOn
  /** False: no row of its calls is kept. To keep one opens the stores, and brings them to the version of this release. */
  readonly keepsCalls?: false
  /** By the word that follows the name. A program with no such word has one, `only`. */
  readonly forms: F
}

/** What any program can answer with 1. */
export const everyProgram = {
  /** Whoever calls may not run it. */
  notYours: "not-yours",
  /** A role uses the tool of its session, and not the shell. */
  useTheTool: "use-the-tool",
  /** The same `--request-id` came before with another input. */
  sameId: "same-request-id"
} as const

export const form = <F extends Fields, O extends Plain, const Many extends boolean = false>(
  one: Omit<Form<F, O, Many>, "many" | "writes" | "endsWhenStopped" | "refusals"> & {
    readonly many?: Many
    readonly writes?: boolean | ((given: InputOf<F>) => boolean)
    readonly endsWhenStopped?: boolean | ((given: InputOf<F>) => boolean)
    readonly refusals?: ReadonlyArray<string>
  }
): Form<F, O, Many> => ({
  ...one,
  many: (one.many ?? false) as Many,
  writes: one.writes ?? false,
  endsWhenStopped: one.endsWhenStopped ?? false,
  refusals: one.refusals ?? []
})

/** Whether this call changes something. `given` may be what was typed, before the schema read it. */
export const writesWith = (its: Form<any, any, boolean>, given: Readonly<Record<string, unknown>>): boolean =>
  typeof its.writes === "function" ? its.writes(given) : its.writes

export const endsWhenStoppedWith = (its: Form<any, any, boolean>, given: Readonly<Record<string, unknown>>): boolean =>
  typeof its.endsWhenStopped === "function" ? its.endsWhenStopped(given) : its.endsWhenStopped

export const contract = <const Name extends string, F extends Forms>(one: Contract<Name, F>): Contract<Name, F> => one

/** `request` and `draft` is `request draft`; a program with one form is only its name. */
export const commandOf = (name: string, word: string): string => (word === "only" ? name : `${name} ${word}`)
/** A program with two words is a tool with a low line. */
export const toolNameOf = (name: string, word: string): string => commandOf(name, word).replaceAll(/[ -]/g, "_")

// ---------------------------------------------------------------- a program

/**
 * What a run may fail with. Git, the disk, a lock and anything unexpected are code 3 too. A program lets `AlreadyKept`
 * pass: the frame answers with the result of the call that came first.
 */
export type ProgramError = Refused | Misused | Unavailable | TimedOut | GitRefused | FileFailed | Locked | AlreadyKept

/** One call of a program. */
export interface Call {
  readonly caller: Caller
  /** Of whoever calls, or made for this call. It is the `request_id` of the table `call`. */
  readonly requestId: Uuid
  /**
   * The row for `keepCall`. Every program that writes in the store calls it in the transaction of its change, and lets its
   * `AlreadyKept` pass: that undoes the second of two calls that came at once, and a call that died right after its change
   * is found when it is repeated. It takes the output that `run` gives, or all of them. Undefined when nobody can repeat
   * this call: then nothing is kept.
   */
  readonly kept?: (...outputs: ReadonlyArray<unknown>) => KeptCall | undefined
}

type OutputOf<F extends Form> = F["output"]["Type"]

/** What a module gives for each form of its contract. */
export interface Handler<F extends Form, R = any> {
  readonly run: (
    given: InputOf<F["input"]>,
    call: Call
  ) => F["many"] extends true ? Stream.Stream<OutputOf<F>, ProgramError, R> : Effect.Effect<OutputOf<F>, ProgramError, R>
  /** Short lines for a person or an agent. Without it: a text as it is, and the rest as JSON. */
  readonly print?: (output: OutputOf<F>) => string
  /** For a table, that has to see all its rows. Only for what ends. */
  readonly printAll?: (outputs: ReadonlyArray<OutputOf<F>>) => string
  /** When the answer is no (1), or the time passed and the result comes later (4). */
  readonly code?: (output: OutputOf<F>) => 0 | 1 | 4
}

export type Handlers<F extends Forms> = { readonly [K in keyof F]: Handler<F[K]> }

export interface Program<Name extends string = string, F extends Forms = Forms, R = any> {
  readonly name: Name
  /** By form, like the three that follow. */
  readonly Input: { readonly [K in keyof F]: Plain }
  readonly Output: { readonly [K in keyof F]: F[K]["output"] }
  readonly roles: { readonly [K in keyof F]: ReadonlyArray<Who> }
  readonly runsOn: RunsOn
  /** For who calls from the code: the supervisor, a test. It checks nothing of who calls. */
  readonly run: <K extends keyof F & string>(
    word: K,
    given: InputOf<F[K]["input"]>,
    call: Call
  ) => ReturnType<Handler<F[K], R>["run"]>
  readonly contract: Contract<Name, F>
  readonly handlers: Handlers<F>
  /** What `run` needs, for a shell. Inside dsh the host provides its own. */
  readonly layer: Layer.Layer<Exclude<R, Place>, ProgramError, Place>
}

/** Whichever it is, for who finds it by its name. */
export interface AnyProgram extends Pick<Program, "name" | "Input" | "Output" | "roles" | "runsOn" | "contract"> {
  readonly run: (word: any, given: any, call: Call) => Effect.Effect<any, ProgramError, any> | Stream.Stream<any, ProgramError, any>
  readonly handlers: Readonly<Record<string, Handler<any>>>
  /** `never` is what every layer can stand for: what it gives is only known by its own program. */
  readonly layer: Layer.Layer<never, ProgramError, Place>
}

// TypeScript checks the layer once before it has seen the handlers. Then what they need is `any`, and is taken as nothing
type Known<R> = 0 extends 1 & R ? never : R

type NeedsOfOne<Result> = Result extends Effect.Effect<any, any, infer R> ? Known<R>
  : Result extends Stream.Stream<any, any, infer R> ? Known<R>
  : never

/** What all the forms of a program need, found from what each one runs. */
type NeedsOf<H> = {
  [K in keyof H]: H[K] extends { readonly run: (...args: any) => infer Result } ? NeedsOfOne<Result> : never
}[keyof H]

/** The handlers come before the layer, because what they need says which layer it has to be. */
export const program = <const Name extends string, F extends Forms, const H extends Handlers<F>>(
  its: Contract<Name, F>,
  handlers: H,
  layer: Layer.Layer<Exclude<NeedsOf<H>, Place>, ProgramError, Place>
): Program<Name, F, NeedsOf<H>> => {
  const each = <A>(of: (one: Form) => A) =>
    Object.fromEntries(Object.entries(its.forms).map(([word, one]) => [word, of(one)])) as { [K in keyof F]: A }
  return {
    name: its.name,
    Input: each((one) => schemaOf(one.input)),
    Output: each((one) => one.output) as Program<Name, F>["Output"],
    roles: each((one) => one.who),
    runsOn: its.runsOn,
    run: (word, given, call) => handlers[word]!.run(given, call) as never,
    contract: its,
    handlers,
    layer
  }
}

/** The result of any handler as a stream, so that whoever runs it has one way. */
export const outputsOf = (
  its: Form,
  handler: Handler<Form>,
  given: InputOf<Fields>,
  call: Call
): Stream.Stream<unknown, ProgramError, unknown> => {
  const result = handler.run(given, call) as Effect.Effect<unknown, ProgramError, unknown> | Stream.Stream<unknown, ProgramError, unknown>
  return its.many
    ? result as Stream.Stream<unknown, ProgramError, unknown>
    : Stream.fromEffect(result as Effect.Effect<unknown, ProgramError, unknown>)
}

/** Nothing to say but that it was done. */
export const Done = Schema.Struct({ done: Schema.Literal(true) })
