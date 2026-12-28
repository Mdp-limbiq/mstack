import { Duration, Effect, Queue, Schedule } from "effect"
import { raiseFlag } from "../duties/state/raise-flag.ts"
import { Place } from "../program/place.ts"
import { keyFor, signedIn } from "../infrastructure/git-host.ts"
import { Files, Git, Processes } from "../services/platform.ts"
import { openBranch } from "./branch.ts"
import { pushLog, recordsBranch, recordsRef } from "./places.ts"
import { changesToPush, remoteOf } from "./push-changes.ts"
import { theStore } from "./stores.ts"

const refspec = `${recordsRef}:${recordsRef}`

/**
 * Sends the branch, and the commits of the open changes, to the project's remote, in the background. Nobody waits for it, and what fails is tried again.
 *
 * Who lives long, as the plugins of dsh, does it here. A command ends before: what it left to send goes on in a git that
 * outlives it, and if that one fails, whoever lives long or writes next sends it all.
 */
export const makePush = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  const files = yield* Files
  const processes = yield* Processes
  const { env } = yield* Place

  /** The remote that does not have the last commit, if the project sends its work to one. */
  const behind = Effect.gen(function*() {
    const remote = yield* remoteOf(project)
    if (remote === undefined) return undefined
    const theirs = yield* git.resolve(project, `refs/remotes/${remote}/${recordsBranch}`)
    return theirs === (yield* git.resolve(project, recordsRef)) ? undefined : remote
  })
  const push = Effect.flatMap(behind, (remote) => remote === undefined ? Effect.void : signedIn(project, remote, (env) => git.push(project, remote, refspec, env)))

  const branch = yield* openBranch(project)
  let isTold = false
  const tellOnce = (says: string) =>
    Effect.suspend(() => {
      if (isTold) return Effect.void
      isTold = true
      return Effect.logWarning(`the commits of the open changes are not all at the remote, so a clone would not have them. It is tried again, and not said again: ${says}`)
    })
  /** Apart from the records: a remote that takes no ref but its branches still gets them. */
  const pushChanges = Effect.gen(function*() {
    const { flags, push: its, unread } = yield* changesToPush(project, branch, { look: true })
    if (flags.length > 0) {
      const store = yield* theStore
      yield* Effect.forEach(flags, (flag) => raiseFlag(store, flag), { discard: true })
    }
    if (its !== undefined) yield* signedIn(project, its.remote, (env = {}) => git.run(project, its.args, { env, timeout: "5 minutes" }))
    if (unread.length > 0) yield* tellOnce(unread.join("; "))
  }).pipe(Effect.scoped)

  const pushApart = Effect.gen(function*() {
    const remote = yield* behind
    const changes = yield* changesToPush(project, branch, { look: false })
    const all = [
      ...remote === undefined ? [] : [{ remote, args: ["push", "--quiet", remote, refspec] }],
      ...changes.push === undefined ? [] : [changes.push]
    ]
    if (all.length === 0) return
    const log = pushLog(project)
    yield* files.makeFolder(log.slice(0, log.lastIndexOf("/")), 0o700)
    // The variables of git of who called could name another repository
    const kept = Object.entries(env).filter((entry): entry is [string, string] =>
      entry[1] !== undefined && (!entry[0].startsWith("GIT_") || /^GIT_(SSH|ASKPASS|CONFIG)/.test(entry[0])))
    yield* Effect.scoped(Effect.forEach(all, Effect.fnUntraced(function*({ args, remote }) {
      yield* processes.start("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd: project,
        cleanEnv: true,
        env: { ...Object.fromEntries(kept), ...yield* keyFor(project, remote), GIT_TERMINAL_PROMPT: "0" },
        logTo: log,
        outlives: true
      })
    }), { discard: true }))
  })

  const asked = yield* Queue.sliding<void>(1)
  let left = false
  yield* Effect.addFinalizer(() =>
    left ? Effect.catch(pushApart, (error) => Effect.logWarning(`the records were not pushed: ${error.message}`)) : Effect.void)

  const tryAgain = Schedule.exponential("10 seconds").pipe(
    Schedule.modifyDelay(({ duration }) => Effect.succeed(Duration.min(duration, Duration.minutes(10))))
  )
  yield* Queue.take(asked).pipe(
    // Several writes together are one push. And with none, it looks for what a command left
    Effect.timeoutOption("5 minutes"),
    Effect.andThen(Effect.sleep("1 second")),
    // Records that went apart in two computers are refused each time, and then the changes have to be looked at all the same
    Effect.andThen(Effect.retry(Effect.tapError(push, () => Effect.ignore(pushChanges)), tryAgain)),
    Effect.andThen(Effect.catch(pushChanges, ({ message }) => tellOnce(message))),
    Effect.andThen(Effect.sync(() => void (left = false))),
    Effect.catch((error) => Effect.logWarning(`the records were not pushed: ${error.message}`)),
    Effect.forever,
    Effect.forkScoped
  )
  return Effect.suspend(() => {
    left = true
    return Effect.asVoid(Queue.offer(asked, undefined))
  })
})
