import { DateTime, Effect } from "effect"
import { Unavailable } from "../schema/errors.ts"
import { sha256 } from "../schema/hash.ts"
import { Time } from "../schema/ids.ts"
import { Sandbox } from "../services/tree.ts"
import { connect } from "./client.ts"
import { keyOf } from "./kept.ts"
import type { KeptServer } from "./kept.ts"
import { openTo, probeRoom } from "./room.ts"
import type { ToolServer } from "./servers.ts"

/** The first time, `npx` may have to take the package from the network. */
const longest = "3 minutes"

/** How the browsers of others open a page: the packages of Playwright and of Chrome. */
const opens = { browser_navigate: { url: "about:blank" }, navigate_page: { type: "url", url: "about:blank" } } as const

/** Starts it as a session does, in the same sandbox, and uses it. */
const tryIt = Effect.fnUntraced(function*(server: ToolServer) {
  const room = yield* probeRoom(server)
  const confined = yield* (yield* Sandbox).confine([...server.command], [room.writes])
  const [program, ...args] = openTo([confined.program, ...confined.args], room)
  const its = yield* connect(server.name, { program, args }, { cwd: room.folder, env: { ...room.env, MSTACK_PROBE: "1" } })
  const tools = yield* its.tools
  if (tools.length === 0) return yield* new Unavailable({ needs: server.name, says: "it has no tool to give" })
  const open = server.need === "browser" ? tools.find((name) => name in opens) as keyof typeof opens | undefined : undefined
  if (open !== undefined) yield* its.call(open, opens[open])
  return { drives: its.drives, version: its.version, tools }
}, Effect.scoped)

const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim().slice(0, 600)

const now = Effect.map(DateTime.now, (one) => Time.make(DateTime.formatIso(one)))

/** Of one that is never started. */
export const refuseServer = Effect.fnUntraced(function*({ name, need, wrong, written }: ToolServer) {
  const what = need === "mcp" ? `the service ${JSON.stringify(name)}` : `\`${written}\``
  return { key: sha256(name), there: false, says: `${what} is not used: ${wrong}`, asked_at: yield* now } satisfies KeptServer
})

/** What it answered, or why it is not there. That a tool does not work is an answer, and not a failure of who asks. */
export const askServer = Effect.fnUntraced(function*(server: ToolServer) {
  const tried = yield* tryIt(server).pipe(
    Effect.timeoutOrElse({
      duration: longest,
      orElse: () => new Unavailable({ needs: server.name, says: `it did not answer in ${longest}` })
    }),
    Effect.match({
      onSuccess: ({ drives, tools, version }) => ({
        there: true,
        version,
        drives,
        says: `\`${server.written}\` was started in the sandbox, and gives ${tools.join(", ")}`
      }),
      onFailure: (error) => ({
        there: false,
        version: undefined,
        drives: undefined,
        says: `\`${server.written}\` does not work in the sandbox: ${oneLine("says" in error ? error.says : error.message)}`
      })
    })
  )
  const { drives, version, ...its } = tried
  return {
    ...its,
    asked_at: yield* now,
    key: yield* keyOf(server, drives),
    ...(version === undefined ? {} : { version }),
    ...(drives === undefined ? {} : { drives })
  } satisfies KeptServer
})
