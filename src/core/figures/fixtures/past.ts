import { Effect, Layer } from "effect"
import { startingRecords } from "../../../../test/support/world.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { Place } from "../../program/place.ts"
import { recordsRef } from "../../records/places.ts"
import { Files, Git } from "../../services/platform.ts"

// A project whose branch of records was written at the hours that a test says, in a real repository.

export interface PastWrite {
  /** ISO 8601. */
  readonly at: string
  /** By path. `null` takes one out. */
  readonly files: Readonly<Record<string, string | null>>
}

const commitOf = ({ at, files }: PastWrite) => {
  const changes = Object.entries(files).map(([path, text]) =>
    text === null ? `D ${path}\n` : `M 100644 inline ${path}\ndata ${new TextEncoder().encode(text).length}\n${text}\n`)
  return `commit ${recordsRef}\ncommitter test <test@example.com> ${Date.parse(at) / 1000} +0000\ndata 5\nwrite\n${changes.join("")}\n`
}

/** The first records are there since before anything. Goes over a layer that has a `Place`. */
export const layerPast = (...writes: ReadonlyArray<PastWrite>) =>
  Layer.effect(Place, Effect.gen(function*() {
    const git = yield* Git
    const place = yield* Place
    const project = yield* (yield* Files).temporaryFolder("mstack past ")
    yield* git.run(project, ["init", "--quiet"])
    const all = [{ at: "2026-12-01T00:00:00.000Z", files: startingRecords() }, ...writes]
    yield* git.run(project, ["fast-import", "--quiet"], { stdin: all.map(commitOf).join("") })
    return Place.of({ ...place, project: Effect.map(place.project, (one) => ({ ...one, path: project })) })
  })).pipe(Layer.provideMerge(layerSystem))
