import { Layer } from "effect"
import type { Place } from "../core/program/place.ts"
import type { Unavailable } from "../core/schema/errors.ts"
import { layer as files } from "../platform/files.ts"
import { layer as processes } from "../platform/process.ts"
import { layerLocks } from "../platform/sqlite.ts"
import type { Ask } from "./ask.ts"
import { machineStore } from "./machine-store.ts"

// What each program of this folder needs. How the other programs are asked is given, because a trial has its own.

type HowToAsk = Layer.Layer<Ask, never, Place>

/** What it takes to remember what a chat was told. */
export const chatFiles = Layer.merge(files, layerLocks)

export const store = Layer.provideMerge(machineStore, chatFiles)

export const notifierLayer = (ask: HowToAsk) => Layer.mergeAll(ask, store, processes)

/** The hooks do their part also when the store of this computer does not open. */
const storeIfThere: Layer.Layer<never, Unavailable, Layer.Services<typeof machineStore>> = Layer.catchCause(machineStore, () => Layer.empty)

export const hookLayer = (ask: HowToAsk) =>
  Layer.mergeAll(ask, Layer.provideMerge(storeIfThere, chatFiles))
