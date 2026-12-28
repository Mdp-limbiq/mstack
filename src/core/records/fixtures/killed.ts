import { Effect } from "effect"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"

// A program that is killed with SIGKILL when it calls git, once for each thing that it changes with it.

export type Moment = "before" | "after"

/** A `git` that goes before the real one. It counts what changes something, and at the one that was asked it kills who called it. */
const shim = `#!/bin/sh
here=$(dirname "$0")
PATH=\${PATH#"$here":}
case " $* " in
  *" update-ref "*|*" commit-tree "*|*" worktree add "*|*" update-index --add "*|*" merge "*|*" read-tree -m "*) ;;
  *) exec git "$@" ;;
esac
echo "$*" >> "$here/calls"
[ "$(wc -l < "$here/calls")" -eq "$KILLED_AT" ] || exec git "$@"
[ "$KILLED" = after ] && git "$@"
kill -9 $PPID
`

/**
 * Runs `once` for each of those calls of a program: with the environment in which it is killed there, and with which one
 * it is. `once` says if it was killed; the first time that it was not, there is no other call. Gives how many there were.
 */
export const killedAtEach = Effect.fnUntraced(function*<E, R>(
  folder: string,
  env: Readonly<Record<string, string>>,
  moment: Moment,
  once: (env: Readonly<Record<string, string>>, at: number) => Effect.Effect<boolean, E, R>
) {
  for (let at = 1;; at++) {
    const bin = join(folder, `git-${moment}-${at}`)
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, "git"), shim)
    chmodSync(join(bin, "git"), 0o755)
    const isKilled = yield* once({ ...env, PATH: `${bin}${delimiter}${env["PATH"]}`, KILLED: moment, KILLED_AT: `${at}` }, at)
    if (!isKilled) return at - 1
    if (!existsSync(join(bin, "calls")) || readFileSync(join(bin, "calls"), "utf8").trim().split("\n").length !== at) {
      return yield* Effect.die(new Error("it was killed somewhere else"))
    }
  }
})
