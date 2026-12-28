import { Effect } from "effect"
import { execFileSync, spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import type { AddressInfo } from "node:net"
import { userInfo } from "node:os"
import { join } from "node:path"

// A host of repositories by SSH: the `sshd` of this computer as a process of this user, on 127.0.0.1, with settings and keys
// that are only of the test. It never touches the one of the system.

const program = "/usr/sbin/sshd"
export const hasSshd = existsSync(program)

const freePort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as AddressInfo
    server.close(() => resume(Effect.succeed(port)))
  })
})

const makePair = (path: string) => execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "made up", "-f", path])

export const startHost = Effect.fnUntraced(function*(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const port = yield* freePort
  const at = (name: string) => join(folder, name)
  makePair(at("host_key"))
  makePair(at("another_host_key"))
  const allow = (...keys: ReadonlyArray<string>) => writeFileSync(at("authorized_keys"), `${keys.join("\n")}\n`, { mode: 0o600 })
  allow()
  const repositories = at("repositories")
  mkdirSync(join(repositories, "home"), { recursive: true })
  // With a home of its own: what this user has in the real one is of nobody here
  writeFileSync(at("command"), `#!/bin/sh
export HOME='${join(repositories, "home")}' GIT_CONFIG_NOSYSTEM=1
case "$SSH_ORIGINAL_COMMAND" in
  *git-receive-pack*) if [ -e '${at("read-only")}' ]; then echo "ERROR: The key you are authenticating with has been marked as read only." >&2; exit 1; fi ;;
esac
exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"
`)
  chmodSync(at("command"), 0o755)
  writeFileSync(at("sshd_config"), `
Port ${port}
ListenAddress 127.0.0.1
HostKey "${at("host_key")}"
PidFile none
AuthorizedKeysFile "${at("authorized_keys")}"
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
LogLevel VERBOSE
PerSourcePenalties no
ForceCommand "${at("command")}"
`)
  const log: Array<string> = []
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => spawn(program, ["-D", "-e", "-f", at("sshd_config")], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } })),
    (child) =>
      Effect.callback<void>((resume) => {
        if (child.exitCode !== null || child.signalCode !== null) return resume(Effect.void)
        child.once("exit", () => resume(Effect.void))
        child.kill()
      })
  )
  yield* Effect.callback<void, Error>((resume) => {
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      log.push(text)
      if (log.join("").includes("Server listening")) resume(Effect.void)
    })
    child.once("error", (error) => resume(Effect.fail(error)))
    child.once("exit", (code) => resume(Effect.fail(new Error(`sshd ended with ${code}: ${log.join("")}`))))
  })

  const user = userInfo().username
  const hostKey = readFileSync(at("host_key.pub"), "utf8").trim().split(" ").slice(0, 2).join(" ")
  const fingerprintOf = (path: string) => /SHA256:\S+/.exec(execFileSync("/usr/bin/ssh-keygen", ["-lf", path], { encoding: "utf8" }))![0]
  return {
    port,
    user,
    folder,
    log: () => log.join(""),
    allow,
    fingerprint: fingerprintOf(at("host_key")),
    fingerprintOf: (publicKey: string) => {
      writeFileSync(at("asked.pub"), `${publicKey}\n`)
      return fingerprintOf(at("asked.pub"))
    },
    knownAs: `[127.0.0.1]:${port} ${hostKey}`,
    knownWrong: `[127.0.0.1]:${port} ${readFileSync(at("another_host_key.pub"), "utf8").trim().split(" ").slice(0, 2).join(" ")}`,
    readOnly: (yes: boolean) => yes ? writeFileSync(at("read-only"), "") : execFileSync("/bin/rm", ["-f", at("read-only")]),
    /** An empty repository there, and its address. */
    repository: (name: string) => {
      const path = join(repositories, name)
      execFileSync("git", ["init", "--quiet", "--bare", path], { env: { PATH: process.env["PATH"], HOME: join(repositories, "home"), GIT_CONFIG_NOSYSTEM: "1" } })
      return { path, address: `ssh://${user}@127.0.0.1:${port}${encodeURI(path)}` }
    }
  }
})

/** The git of the user of the computer, that writes down each time that somebody signs in with it. git takes it from the process that runs it. */
export const gitOfUser = Effect.fnUntraced(function*({ home, root }: { readonly home: string; readonly root: string }) {
  const used = join(root, "used")
  const program = join(root, "of-the-user")
  writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> '${used}'\nexit 1\n`)
  chmodSync(program, 0o755)
  const settings = join(home, ".gitconfig")
  writeFileSync(settings, `[user]\n\tname = Owner\n\temail = owner@example.com\n[core]\n\tsshCommand = '${program}'\n[credential]\n\thelper = "!'${program}'"\n`)
  const names = { HOME: home, GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: "1" }
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const before = { ...process.env }
      Object.assign(process.env, names)
      return before
    }),
    (before) => Effect.sync(() => {
      for (const name of Object.keys(names)) {
        if (before[name] === undefined) delete process.env[name]
        else process.env[name] = before[name]
      }
    })
  )
  return { used: () => existsSync(used) ? readFileSync(used, "utf8") : "" }
})
