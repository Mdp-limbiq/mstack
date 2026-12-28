import { Clock, Effect, Layer } from "effect"
import { join } from "node:path"
import { program } from "../core/program/contract.ts"
import { board } from "../core/program/contracts/board.ts"
import { Place } from "../core/program/place.ts"
import type { Project } from "../core/program/place.ts"
import { sha256 } from "../core/schema/hash.ts"
import type { Time } from "../core/schema/ids.ts"
import { OwnerText } from "../core/services/owner-text.ts"
import { Files, Platform } from "../core/services/platform.ts"
import { layerAsk } from "../notifier/ask.ts"
import { ownerText } from "../owner-text/index.ts"
import { layerPlatform, layerSystem } from "../platform/layer.ts"
import { ownerLanguage, readFacts } from "./board-page/ask.ts"
import { pageOf } from "./board-page/page.ts"

/** Only the names of `projects.yaml` are each of one project, and any name may be of a folder that is not there. */
const fileOf = Effect.fnUntraced(function*({ host, name, path }: Project) {
  const { mstackHome, projects } = yield* Place
  const isKnown = (yield* projects).some((one) => one.name === name && one.path === path && one.host === host)
  const plain = name.replaceAll(/[^\p{L}\p{N}_-]+/gu, "-")
  const only = isKnown && plain === name ? "" : `-${sha256(`${host ?? ""}:${path}`).slice(0, 8)}`
  return join(mstackHome, "board", `${plain}${only}.html`)
})

const write = Effect.gen(function*() {
  const project = yield* (yield* Place).project
  const language = yield* ownerLanguage(project)
  const { progress, text } = yield* Effect.gen(function*() {
    const texts = yield* OwnerText
    return { text: yield* texts.group("board"), progress: yield* texts.group("progress") }
  }).pipe(Effect.provide(ownerText(language)))
  const facts = yield* readFacts(project)
  const now = new Date(yield* Clock.currentTimeMillis).toISOString() as Time
  const path = yield* fileOf(project)
  // It has what the team does and what the owner was asked, so only the owner reads it
  yield* (yield* Files).write(path, pageOf(facts, { text, progress, zone: yield* (yield* Platform).timeZone, now }, language), 0o600)
  return { path }
})

export default program(board, {
  only: {
    run: () => write,
    print: ({ path }) => path
  }
}, Layer.mergeAll(layerAsk, layerPlatform).pipe(Layer.provideMerge(layerSystem)))
