import { Effect } from "effect"
import type { ModelRequest } from "./request.ts"

// What the scripted model answers. A step is the answer to one request, and a turn is the steps until it stops.

/** Holds an answer until the test says. So a test waits for an event, and never for a time. */
export interface Gate {
  /** Ends when a request is waiting here. */
  readonly arrived: Effect.Effect<void>
  readonly open: Effect.Effect<void>
  /** For the server: it says that a request is here, and waits. */
  readonly pass: () => Promise<void>
}

export const gate = (): Gate => {
  const arrived = Promise.withResolvers<void>()
  const opened = Promise.withResolvers<void>()
  return {
    arrived: Effect.promise(() => arrived.promise),
    open: Effect.sync(() => opened.resolve()),
    pass: () => {
      arrived.resolve()
      return opened.promise
    }
  }
}

/** In tokens. `input` is all of it, with what was read from the cache and what was written in it. */
export interface Usage {
  readonly input: number
  readonly cached: number
  readonly written: number
  readonly output: number
}

export interface Call {
  readonly tool: string
  readonly args: unknown
}

export interface Answer {
  readonly _tag: "Answer"
  readonly think?: string
  readonly say?: string
  readonly calls?: ReadonlyArray<Call>
  /** What nobody says is counted from the bytes of the request, four for each token. */
  readonly usage?: Partial<Usage>
  /** Before the first byte of the answer. */
  readonly hold?: Gate
  /** After the first piece of the answer. */
  readonly holdInside?: Gate
  /** The connection breaks after the first piece. */
  readonly cut?: boolean
}

export interface Refusal {
  readonly _tag: "Refusal"
  readonly status: number
  readonly code: string
  readonly message: string
  readonly headers?: Readonly<Record<string, string>>
  readonly hold?: Gate
}

export type Step = Answer | Refusal
export type Turn = ReadonlyArray<Step>

type Rest = Omit<Answer, "_tag" | "say" | "calls">

export const say = (text: string, rest: Rest = {}): Answer => ({ _tag: "Answer", say: text, ...rest })
export const calls = (all: ReadonlyArray<Call>, rest: Rest & { readonly say?: string } = {}): Answer => ({
  _tag: "Answer",
  calls: all,
  ...rest
})
export const call = (tool: string, args: unknown, rest: Rest & { readonly say?: string } = {}): Answer =>
  calls([{ tool, args }], rest)

type Refused = Partial<Omit<Refusal, "_tag">>

/** The account has nothing left. `code` is one that dsh knows, or one of `spent` in `providers.yaml`. */
export const quotaEnded = (more: Refused = {}): Refusal => ({
  _tag: "Refusal",
  status: 429,
  code: "insufficient_quota",
  message: "You exceeded your current quota, please check your plan and billing details.",
  ...more
})

/** Too many requests at once. It passes by itself. */
export const slowDown = (more: Refused & { readonly afterSeconds?: number } = {}): Refusal => {
  const { afterSeconds = 0, ...rest } = more
  return {
    _tag: "Refusal",
    status: 429,
    code: "rate_limit_error",
    message: "Rate limit reached. Please try again later.",
    headers: { "retry-after": String(afterSeconds) },
    ...rest
  }
}

export const badSignIn = (more: Refused = {}): Refusal => ({
  _tag: "Refusal",
  status: 401,
  code: "authentication_error",
  message: "The credentials are not valid.",
  ...more
})

export const serverFailed = (more: Refused = {}): Refusal => ({
  _tag: "Refusal",
  status: 500,
  code: "server_error",
  message: "The server had an error.",
  ...more
})

export interface ScriptedSession {
  readonly name: string
  /**
   * Whose request it is. A text is looked for in the system prompt and in the first message of the user, so the address
   * of a role is enough: each prompt has its own.
   */
  readonly match: string | ((request: ModelRequest) => boolean)
  /**
   * Its answers in order, one for each request. Or a function of the request, for a test that kills programs: a session
   * that came back asks again, and only its conversation says how far it got.
   */
  readonly turns: ReadonlyArray<Turn> | ((request: ModelRequest) => Step)
}
