import { Schema } from "effect"

// The names of the stages of a change. Which one holds is computed in src/core/stages, and nobody sets it.

export const Stage = Schema.Literals([
  "merged",
  "abandoned",
  "queued",
  "writing",
  "checking",
  "reviewing",
  "approving"
])
export type Stage = typeof Stage.Type

export const endedStages = ["merged", "abandoned"] as const satisfies ReadonlyArray<Stage>

/** Who owes the next step. `null`: nobody, because it ended, or because a program is working. */
export const stageOwner = {
  merged: null,
  abandoned: null,
  queued: null,
  writing: "writer",
  checking: null,
  reviewing: "reviewer",
  approving: null
} as const satisfies Record<Stage, "cto" | "writer" | "reviewer" | null>
