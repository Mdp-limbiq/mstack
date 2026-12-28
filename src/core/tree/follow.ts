import { Effect } from "effect"
import { Records } from "../services/records.ts"
import type { Where } from "./folder.ts"

interface Elsewhere {
  readonly remote: string
  readonly ref: string
  /** Where this repository keeps what it saw there. */
  readonly seen: string
}

/** The branch that the base follows, as git has it. Without one, the remote of `merge.push`. */
export const elsewhereOf = Effect.fnUntraced(function*({ git, project }: Where) {
  const { base, merge } = yield* (yield* Records).mstackYaml()
  const format = "%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)"
  const [remote = "", ref = "", seen = ""] = (yield* git.run(project, ["for-each-ref", `--format=${format}`, `refs/heads/${base}`])).trim().split("\0")
  // `.` is a branch of this same repository
  if (remote !== "" && remote !== "." && ref !== "") return { remote, ref, seen: seen === "" ? `refs/remotes/${remote}/${base}` : seen } satisfies Elsewhere
  return merge.push === "none" ? undefined : { remote: merge.push, ref: `refs/heads/${base}`, seen: `refs/remotes/${merge.push}/${base}` } satisfies Elsewhere
})
