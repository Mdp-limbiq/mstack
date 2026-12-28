import { Effect } from "effect"
import { createServer } from "node:http"
import { connect, createServer as createDoor } from "node:net"
import type { Server } from "node:http"
import type { AddressInfo, Server as Door } from "node:net"
import type { Gate } from "../../../../test/support/model-server/index.ts"

// A made-up server of sign-ins. As the real one, it gives another token for renewing each time, and a second use of the
// same one ends the sign-in.

export interface TokenServer {
  readonly url: string
  /** Each one that was asked for, and if it was given. */
  readonly renewals: ReadonlyArray<{ readonly refresh: string; readonly given: boolean }>
  /** What the owner's browser does when it is sent to the page: it comes back with a code. */
  readonly browser: (page: string) => Promise<void>
  /** From now on each renewal waits here until it opens. */
  readonly hold: (gate: Gate) => void
  /** When who asked for each renewal that waits now is gone. A process that ended may still seem to be there for a moment. */
  readonly gone: () => Promise<void>
  readonly end: () => void
}

export interface TokenServerOptions {
  /** Of what it gives, in seconds. */
  readonly lasts?: number
  /** In the token. Without it the token says nobody. */
  readonly mail?: string
}

// The page of a sign-in comes back to a port that is always the same, so in the whole computer one test at a time has it.
// Whoever holds this door listens in it, and the others wait until their connection ends.
const door = 14_559
/** For a test that signs in many times. It has the door until its scope ends, and every other test that signs in waits. */
export const passDoor = Effect.acquireRelease(
  Effect.promise(async () => {
    while (true) {
      const mine = await new Promise<Door | undefined>((resolve) => {
        const held = new Set<{ destroy: () => unknown }>()
        const made = createDoor((socket) => {
          held.add(socket.on("error", () => undefined))
          socket.on("close", () => held.delete(socket))
        })
        made.once("error", () => resolve(undefined))
        made.once("leave", () => held.forEach((socket) => socket.destroy()))
        made.listen(door, "127.0.0.1", () => resolve(made))
      })
      if (mine !== undefined) return mine
      await new Promise<void>((resolve) => connect(door, "127.0.0.1").on("error", () => undefined).once("close", () => resolve()).resume())
    }
  }),
  (mine) => Effect.sync(() => {
    mine.close()
    mine.emit("leave")
  })
)

/** One sign-in, from before its page opens until it came back. What the test does after it needs no door. */
export const inTurn = <A, E, R>(signingIn: Effect.Effect<A, E, R>) => Effect.scoped(Effect.andThen(passDoor, signingIn))

const token = (number: number, mail: string | undefined) =>
  mail === undefined ? `access-${number}` : `head.${Buffer.from(JSON.stringify({ number, profile: { email: mail } })).toString("base64url")}.sign`

export const makeTokenServer = Effect.fnUntraced(function*({ lasts = 3600, mail }: TokenServerOptions = {}) {
  let number = 0
  let working: string | undefined
  let gate: Gate | undefined
  const waiting = new Set<Promise<void>>()
  const renewals: Array<{ readonly refresh: string; readonly given: boolean }> = []

  const give = () => {
    number += 1
    working = `refresh-${number}`
    return {
      access_token: token(number, mail),
      refresh_token: working,
      id_token: "an-id",
      expires_in: lasts,
      scope: "openid chatgpt.tokens.use.direct"
    }
  }

  const server = yield* Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const made = createServer(async (incoming, response) => {
        const parts: Array<Buffer> = []
        for await (const part of incoming) parts.push(part as Buffer)
        const asked = new URLSearchParams(Buffer.concat(parts).toString())
        const answer = (status: number, value: unknown) => {
          response.writeHead(status, { "content-type": "application/json" })
          response.end(JSON.stringify(value))
        }
        if (asked.get("grant_type") === "authorization_code") return answer(200, give())
        const refresh = asked.get("refresh_token") ?? ""
        if (gate !== undefined) {
          const { promise: gone, resolve } = Promise.withResolvers<void>()
          incoming.socket.once("close", () => resolve())
          waiting.add(gone)
          await gate.pass()
          waiting.delete(gone)
        }
        // Who asked was killed meanwhile, and what nobody receives is not given
        if (incoming.socket.destroyed) return
        const given = refresh === working
        renewals.push({ refresh, given })
        if (given) return answer(200, give())
        working = undefined
        return answer(400, { error: "invalid_grant", sent: refresh })
      })
      made.listen(0, "127.0.0.1", () => resume(Effect.succeed(made)))
    }),
    (made) => Effect.sync(() => {
      made.close()
      made.closeAllConnections()
    })
  )

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    renewals,
    browser: async (page) => {
      const { searchParams: asked } = new URL(page)
      const back = new URL(asked.get("redirect_uri")!)
      back.search = new URLSearchParams({ code: "a-code", state: asked.get("state")!, client_id: "a-client" }).toString()
      await fetch(back)
    },
    hold: (next) => void (gate = next),
    gone: async () => void await Promise.all(waiting),
    end: () => void (working = undefined)
  } satisfies TokenServer
})
