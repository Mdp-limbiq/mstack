import { Clock, Effect, Layer, Schema } from "effect"
import { connect } from "node:net"
import { Place } from "../core/program/place.ts"
import type { Project } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { ProjectName, Text } from "../core/schema/ids.ts"
import type { ForwardRow } from "../core/schema/tables/index.ts"
import { Processes } from "../core/services/platform.ts"
import type { Files } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { freePort } from "../dsh/supervisor/free-port.ts"
import { FarComputer, noConnection } from "../platform/ssh-hook.ts"
import { Forwards } from "./forwards-service.ts"
import type { Product } from "./forwards-service.ts"
import { askConnection } from "./ssh.ts"

// The product of a change that runs on a server, on this computer. Its first port comes over the connection
// that everything else uses, from 127.0.0.1 here to 127.0.0.1 there. A row of `forward` says which port it has here.

/** To an address of this computer: it answers at once or nobody is there. */
const listens = (host: string, port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host, port, timeout: 1000 })
    const say = (it: boolean) => {
      socket.destroy()
      resume(Effect.succeed(it))
    }
    socket.once("connect", () => say(true)).once("timeout", () => say(false)).once("error", () => say(false))
    return Effect.sync(() => void socket.destroy())
  })

const isFree = (port: number) =>
  Effect.map(Effect.all([listens("127.0.0.1", port), listens("::1", port)], { concurrency: 2 }), (all) => !all.includes(true))

/**
 * A line of the server that was on its way when the product began does not name it yet. The next one comes in 15 seconds, and
 * the clocks of the two computers may not agree, so only the one of here is looked at.
 */
const onItsWay = 14_000

const keyOf = ({ host, name }: Project) =>
  host === null || !Schema.is(ProjectName)(name)
    ? Effect.fail(new Unavailable({ needs: name, says: "it is not one of the projects of a server that this computer knows" }))
    : Effect.succeed({ host: Text.make(host), project: name })

const make = Effect.gen(function*() {
  const machine = yield* MachineStore
  const far = yield* FarComputer
  const { projects } = yield* Place
  const around = yield* Effect.context<Place | Files | Processes>()

  const forward = Effect.fnUntraced(function*(host: string, local: number, remote: number) {
    const first = yield* askConnection(host, "forward", local, remote)
    if (first.isDone) return first
    // There may be none open. The one that this opens stays for a while
    const opens = yield* far.start({ host, folder: "/", program: "true", args: [] })
    if ((yield* opens.exitCode) === noConnection) return yield* new Unavailable({ needs: host, says: "there is no connection with it" })
    return yield* askConnection(host, "forward", local, remote)
  }, Effect.scoped)

  const removeRow = ({ change, project, side }: Pick<ForwardRow, "change" | "project" | "side">) =>
    machine.transaction((tx) => tx.remove("forward", { project, change, side }))

  const takeAway = Effect.fnUntraced(function*(row: ForwardRow) {
    // With no connection there is nothing to take away
    yield* askConnection(row.host, "cancel", row.local_port, row.remote_port)
    yield* removeRow(row)
  })

  /** The same number if nobody has it, and another one if somebody does. The row is there before the port. */
  const openAt = Effect.fnUntraced(function*(row: Omit<ForwardRow, "at" | "local_port">) {
    const { change, host, project, remote_port, side } = row
    const taken = (yield* machine.rows("forward")).filter((one) => one.project !== project || one.change !== change || one.side !== side)
    const tries = [remote_port, yield* freePort, yield* freePort]
    let says = ""
    for (const local_port of tries) {
      if (taken.some((one) => one.local_port === local_port) || !(yield* isFree(local_port))) continue
      yield* machine.transaction((tx) => tx.put("forward", { ...row, local_port, at: tx.at }))
      const done = yield* forward(host, local_port, remote_port)
      if (done.isDone) return local_port
      says = done.says
    }
    yield* removeRow(row)
    return yield* new Unavailable({ needs: `the port ${remote_port} of ${host}`, says: `it could not be opened on this computer${says === "" ? "" : `: ${says}`}` })
  })

  /** A project that is no longer of this computer has nobody that follows it. */
  const withoutGone = Effect.fnUntraced(function*(project: string) {
    const known = (yield* projects).map(({ name }) => name)
    // The file may be being written, or be broken
    if (!known.includes(project)) return
    const gone = (yield* machine.rows("forward")).filter((one) => one.project !== project && !known.includes(one.project))
    yield* Effect.forEach(gone, takeAway, { discard: true })
  })

  const open = Effect.fnUntraced(function*(project: Project, { change, side }: Product, remote_port: number) {
    const { host, project: name } = yield* keyOf(project)
    yield* withoutGone(name)
    const before = yield* machine.row("forward", { project: name, change, side })
    if (before !== undefined) {
      if (before.host === host && before.remote_port === remote_port && (yield* forward(host, before.local_port, remote_port)).isDone) {
        // It counts from now: a line that is on its way may be from before it was started again
        yield* machine.transaction((tx) => tx.put("forward", { ...before, at: tx.at }))
        return before.local_port
      }
      yield* takeAway(before)
    }
    return yield* openAt({ host, project: name, change, side, remote_port })
  })

  const provided = <A, E>(work: Effect.Effect<A, E, Place | Files | Processes>) => Effect.provideContext(work, around)

  return Forwards.of({
    open: (project, product, port) => provided(open(project, product, port)),
    close: (project, { change, side }) =>
      provided(Effect.gen(function*() {
        const row = yield* machine.row("forward", { project: (yield* keyOf(project)).project, change, side })
        if (row !== undefined) yield* takeAway(row)
      })),
    follow: (project, serving) =>
      provided(Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        const { project: name } = yield* keyOf(project)
        yield* withoutGone(name)
        for (const row of yield* machine.rows("forward", { project: name })) {
          if (serving.includes(row.remote_port)) {
            if ((yield* forward(row.host, row.local_port, row.remote_port)).isDone) continue
            // Somebody took that port while there was no connection
            yield* openAt(row)
          } else if (now - Date.parse(row.at) > onItsWay) yield* takeAway(row)
        }
      }))
  })
})

export const layerForwards = Layer.effect(Forwards, make)
