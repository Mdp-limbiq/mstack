import { Effect } from "effect"
import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { writeAnswer, writeRefusal } from "./events.ts"
import { readRequest } from "./request.ts"
import type { Form, ModelRequest } from "./request.ts"
import type { Answer, Gate, ScriptedSession, Step } from "./script.ts"

export interface ModelServerOptions {
  readonly sessions?: ReadonlyArray<ScriptedSession>
  /**
   * Answers what is not a step of a turn, and takes nothing from the script: dsh asks for the title of each new
   * conversation, and for a summary when it compacts one. Undefined leaves the request to the script.
   */
  readonly aside?: (request: ModelRequest) => Step | undefined
}

export interface ModelServer {
  /** With no path. The two forms are at `/v1/responses` and `/v1/messages`, and also without `/v1`. */
  readonly url: string
  /** Every request, as it arrived. */
  readonly requests: ReadonlyArray<ModelRequest>
  readonly requestsOf: (session: string) => ReadonlyArray<ModelRequest>
  /** Ends when that many requests like this have arrived, and gives the last of them. */
  readonly waitFor: (where: (request: ModelRequest) => boolean, count?: number) => Effect.Effect<ModelRequest>
  /** Adds a session, or more turns to one that is there. */
  readonly add: (session: ScriptedSession) => Effect.Effect<void>
  /** What nobody had an answer for. A test looks at it at its end, and it has to be empty. */
  readonly unexpected: ReadonlyArray<ModelRequest>
  /** How many steps of the script of a session nobody asked for. */
  readonly stepsLeft: (session: string) => number
}

interface Playing {
  readonly name: string
  readonly match: ScriptedSession["match"]
  readonly steps: Array<Step>
  readonly answer: ((request: ModelRequest) => Step) | undefined
}

const formOf = (path: string): Form | undefined =>
  path.endsWith("/responses") ? "responses" : path.endsWith("/messages") ? "messages" : undefined

const bodyOf = async (incoming: IncomingMessage) => {
  const parts: Array<Buffer> = []
  for await (const part of incoming) parts.push(part as Buffer)
  return Buffer.concat(parts)
}

const matches = ({ match }: Playing, request: ModelRequest) =>
  typeof match === "function"
    ? match(request)
    : request.system.includes(match) ||
      request.conversation.find((entry) => entry.kind === "user")?.text.includes(match) === true

const sendJson = (
  response: ServerResponse,
  status: number,
  value: unknown,
  headers: Readonly<Record<string, string>> = {}
) => {
  response.writeHead(status, { "content-type": "application/json", ...headers })
  response.end(JSON.stringify(value))
}

/** What is not a question to a model: programs ask for it when they start. */
const answerOther = (response: ServerResponse, path: string, size: number) => {
  if (path.endsWith("/count_tokens")) return sendJson(response, 200, { input_tokens: Math.ceil(size / 4) })
  if (path.endsWith("/models")) return sendJson(response, 200, { object: "list", data: [] })
  return sendJson(response, 404, { error: { type: "not_found_error", message: `There is nothing at ${path}` } })
}

type Pass = (gate: Gate | undefined) => Promise<boolean>

const sendAnswer = async (request: ModelRequest, answer: Answer, response: ServerResponse, pass: Pass) => {
  const { events, start, whole } = writeAnswer(request, answer)
  if (request.json["stream"] !== true) {
    request.outcome = "answered"
    return sendJson(response, 200, whole)
  }
  const text = (from: number, to?: number) =>
    events.slice(from, to).map(({ data, type }) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join("")
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  await new Promise<void>((done) => response.write(text(0, start), () => done()))
  if (!(await pass(answer.holdInside))) return
  if (answer.cut) {
    request.outcome = "cut"
    response.destroy()
    return
  }
  request.outcome = "answered"
  response.end(text(start))
}

/** A model that says what its script says, in both forms, and keeps every request. It goes when the scope closes. */
export const makeModelServer = Effect.fnUntraced(function*(options: ModelServerOptions = {}) {
  const requests: Array<ModelRequest> = []
  const unexpected: Array<ModelRequest> = []
  const looking = new Set<() => void>()
  const playing: Array<Playing> = []

  const add = ({ match, name, turns }: ScriptedSession) => {
    const known = playing.find((each) => each.name === name)
    if (typeof turns === "function") playing.push({ name, match, steps: [], answer: turns })
    else if (known === undefined) playing.push({ name, match, steps: turns.flat(), answer: undefined })
    else known.steps.push(...turns.flat())
  }
  options.sessions?.forEach(add)

  const stepFor = (request: ModelRequest): Step => {
    const aside = options.aside?.(request)
    if (aside !== undefined) return aside
    const session = playing.find((each) => matches(each, request))
    request.session = session?.name
    const step = session?.answer?.(request) ?? session?.steps.shift()
    if (step !== undefined) return step
    unexpected.push(request)
    const message = session === undefined
      ? "The script has no session for this request"
      : `The script of ${session.name} has no more steps`
    return { _tag: "Refusal", status: 400, code: "invalid_request_error", message }
  }

  const handle = async (incoming: IncomingMessage, response: ServerResponse) => {
    const path = (incoming.url ?? "/").split("?")[0]!
    const body = await bodyOf(incoming)
    const form = incoming.method === "POST" ? formOf(path) : undefined
    if (form === undefined) return answerOther(response, path, body.length)

    const headers = Object.fromEntries(Object.entries(incoming.headers).map(([name, value]) => [name, String(value)]))
    const request = readRequest(requests.length + 1, form, path, headers, body)
    const left = new Promise<false>((done) =>
      response.once("close", () => {
        if (request.outcome === "waiting") request.outcome = "the client left"
        done(false)
      })
    )
    /** False when the client went away while it waited. */
    const pass: Pass = async (gate) => gate === undefined || Promise.race([gate.pass().then(() => true), left])

    const step = stepFor(request)
    requests.push(request)
    for (const look of [...looking]) look()
    if (!(await pass(step.hold))) return
    if (step._tag === "Answer") return sendAnswer(request, step, response, pass)
    request.outcome = "refused"
    sendJson(response, step.status, writeRefusal(form, step), step.headers)
  }

  const server = yield* Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const made = createServer((incoming, response) => {
        handle(incoming, response).catch((error: unknown) => {
          if (response.headersSent) response.destroy()
          else sendJson(response, 400, { error: { type: "invalid_request_error", message: String(error) } })
        })
      })
      made.listen(0, "127.0.0.1", () => resume(Effect.succeed(made)))
    }),
    (made) =>
      Effect.callback<void>((resume) => {
        made.close(() => resume(Effect.void))
        made.closeAllConnections()
      })
  )

  const waitFor: ModelServer["waitFor"] = (where, count = 1) =>
    Effect.callback((resume) => {
      const look = () => {
        const found = requests.filter(where)[count - 1]
        if (found === undefined) return
        looking.delete(look)
        resume(Effect.succeed(found))
      }
      looking.add(look)
      look()
      return Effect.sync(() => looking.delete(look))
    })

  const model: ModelServer = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    requestsOf: (session) => requests.filter((request) => request.session === session),
    waitFor,
    add: (session) => Effect.sync(() => add(session)),
    unexpected,
    stepsLeft: (session) => playing.find((each) => each.name === session)?.steps.length ?? 0
  }
  return model
})
