import { Effect, Layer } from "effect"
import { get } from "node:http"
import { connect } from "node:net"
import { networkInterfaces } from "node:os"
import { Ports, tenFrom } from "../../core/serve/ports.ts"

/** To an address of this computer: it answers at once or nobody is there. */
const longest = 1000

const listens = (host: string, port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host, port, timeout: longest })
    const say = (it: boolean) => {
      socket.destroy()
      resume(Effect.succeed(it))
    }
    socket.once("connect", () => say(true)).once("timeout", () => say(false)).once("error", () => say(false))
    return Effect.sync(() => void socket.destroy())
  })

/** One that is only of a cable, `fe80:`, needs its name to be opened, and what listens there listens on the others too. */
const others = () =>
  Object.values(networkInterfaces()).flatMap((all) => all ?? [])
    .filter(({ address, internal }) => !internal && !address.startsWith("fe80:"))
    .map(({ address }) => address)

const firstThatListens = (hosts: ReadonlyArray<string>, base: number) =>
  Effect.map(
    Effect.forEach(
      hosts.flatMap((host) => tenFrom(base).map((port) => ({ host, port }))),
      ({ host, port }) => Effect.map(listens(host, port), (it) => it ? [host] : []),
      { concurrency: 10 }
    ),
    (found) => found.flat()[0]
  )

const answers = (port: number, path: string) =>
  Effect.callback<boolean>((resume) => {
    // `get` does not follow a redirection, and one is an answer
    const asked = get({ host: "127.0.0.1", port, path, agent: false }, ({ statusCode = 0 }) => {
      asked.destroy()
      resume(Effect.succeed(statusCode >= 200 && statusCode < 400))
    })
    asked.on("error", () => resume(Effect.succeed(false)))
    return Effect.sync(() => void asked.destroy())
  })

export const layerPorts = Layer.succeed(Ports, {
  areFree: (base) => Effect.map(firstThatListens(["127.0.0.1", "::1", ...others()], base), (host) => host === undefined),
  answers,
  openAt: (base) => firstThatListens(others(), base)
})
