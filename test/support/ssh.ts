import { Effect } from "effect"
import { execFileSync, spawn } from "node:child_process"
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, connect } from "node:net"
import type { AddressInfo, Server, Socket } from "node:net"
import { userInfo } from "node:os"
import { join } from "node:path"

// A server for a test, in this computer: the `sshd` that it has, run by this user for this test alone, with its own
// configuration, its own key and its own home. Between it and the owner's computer there is a link that the test cuts.
// Nothing of ~/.ssh or of the system is read or changed.

/** A port of this computer that passes everything to another one, until it is cut. */
const makeLink = (to: number) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const pairs = new Set<readonly [Socket, Socket]>()
      let isSilent = false
      /** Which of the two ends of a pair is not listened to. */
      let unheard: ReadonlyArray<0 | 1> = []
      let server: Server
      const join2 = (one: Socket) => {
        const other = connect({ host: "127.0.0.1", port: to })
        const pair = [one, other] as const
        pairs.add(pair)
        for (const [from, into] of [[one, other], [other, one]] as const) {
          from.on("data", (bytes) => void (into.write(bytes) || from.pause()))
          into.on("drain", () => unheard.includes(pair[0] === from ? 0 : 1) || from.resume())
          from.on("error", () => {})
          // While it is silent neither side knows that the other one went away
          from.on("close", () => {
            if (isSilent) return
            pairs.delete(pair)
            into.destroySoon()
          })
          if (unheard.includes(from === one ? 0 : 1)) from.pause()
        }
      }
      const listen = (port: number) =>
        new Promise<void>((done, failed) => {
          server = createServer(join2).once("error", failed).listen(port, "127.0.0.1", done)
        })
      await listen(0)
      const { port } = server!.address() as AddressInfo
      return {
        port,
        /** Nobody answers there, and the connections that were open break at once. */
        close: async () => {
          const closed = new Promise((done) => server.close(done))
          for (const pair of pairs) for (const one of pair) one.destroy()
          pairs.clear()
          await closed
        },
        /**
         * The connections stay open, and nothing passes. `answers`: what goes to the server gets there, and nothing comes
         * back.
         */
        silence: (what: "everything" | "answers" = "everything") => {
          isSilent = true
          unheard = what === "answers" ? [1] : [0, 1]
          for (const pair of pairs) for (const end of unheard) pair[end].pause()
        },
        /** As it was. What was waiting to pass while it was silent passes. */
        mend: async () => {
          isSilent = false
          unheard = []
          for (const pair of pairs) {
            if (pair.some((one) => one.destroyed)) {
              for (const one of pair) one.destroy()
              pairs.delete(pair)
            } else for (const one of pair) one.resume()
          }
          if (!server.listening) await listen(port)
        },
        /** How many connections go through it now. */
        open: () => pairs.size
      }
    }),
    (link) => Effect.promise(() => link.close().catch(() => {}))
  )

export interface ServerOptions {
  /** Where the files of the test go. It may have a space. */
  readonly folder: string
  /** The one of the server's user. */
  readonly home: string
  /** What every program that is run there has, `PATH` included. */
  readonly env: Readonly<Record<string, string>>
}

/** Its name for whoever connects. */
export const host = "casa"

const quoted = (text: string) => `"${text}"`

export const makeSshServer = Effect.fnUntraced(function*({ env, folder, home }: ServerOptions) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const at = (name: string) => join(folder, name)
  for (const name of ["host-key", "key"]) execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", at(name)])
  writeFileSync(at("authorized"), readFileSync(at("key.pub")))

  const port = yield* Effect.promise(() =>
    new Promise<number>((done) => {
      const server = createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo
        server.close(() => done(port))
      })
    }))
  writeFileSync(at("sshd_config"), [
    `Port ${port}`,
    "ListenAddress 127.0.0.1",
    `HostKey ${quoted(at("host-key"))}`,
    `AuthorizedKeysFile ${quoted(at("authorized"))}`,
    "PidFile none",
    // The folder of a test is not as strict as a home
    "StrictModes no",
    "UsePAM no",
    "PasswordAuthentication no",
    "KbdInteractiveAuthentication no",
    `SetEnv ${Object.entries({ ...env, HOME: home }).map(([name, value]) => quoted(`${name}=${value}`)).join(" ")}`,
    ""
  ].join("\n"))
  yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof spawn>>((resume) => {
      // It asks for its whole path, because it runs itself again for each connection
      const sshd = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", at("sshd_config")], { stdio: ["ignore", "ignore", "pipe"], env: {} })
      let said = ""
      sshd.stderr!.setEncoding("utf8").on("data", (part: string) => {
        said += part
        if (said.includes("Server listening on")) resume(Effect.succeed(sshd))
      })
      sshd.once("exit", () => resume(Effect.die(new Error(`sshd did not start: ${said}`))))
    }),
    (sshd) => Effect.sync(() => void sshd.kill("SIGKILL"))
  )
  const link = yield* makeLink(port)

  writeFileSync(at("known"), `[127.0.0.1]:${link.port} ${readFileSync(at("host-key.pub"), "utf8").split(" ").slice(0, 2).join(" ")}\n`)
  writeFileSync(at("ssh_config"), [
    `Host ${host}`,
    "HostName 127.0.0.1",
    `Port ${link.port}`,
    `User ${userInfo().username}`,
    `IdentityFile ${quoted(at("key"))}`,
    "IdentitiesOnly yes",
    "IdentityAgent none",
    `UserKnownHostsFile ${quoted(at("known"))}`,
    "GlobalKnownHostsFile /dev/null",
    "StrictHostKeyChecking yes",
    ""
  ].join("\n"))
  const bin = at("bin")
  mkdirSync(bin)
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nexec /usr/bin/ssh -F '${at("ssh_config")}' "$@"\n`)
  chmodSync(join(bin, "ssh"), 0o755)
  return { link, /** For the `PATH` of the owner's computer: its `ssh` is the one of the system, with the settings of the test. */ bin }
})
export type SshServer = Effect.Success<ReturnType<typeof makeSshServer>>

/** Ends the connections that the programs of an owner's computer left open. They stay for a while on their own. */
export const endConnections = (mstackHome: string, bin: string) =>
  Effect.sync(() => {
    const folder = join(mstackHome, "ssh")
    let names: ReadonlyArray<string> = []
    try {
      names = readdirSync(folder)
    } catch {
      return
    }
    for (const name of names) {
      try {
        execFileSync(join(bin, "ssh"), ["-O", "exit", "-o", `ControlPath=${name}`, host], { cwd: folder, stdio: "ignore", timeout: 5000 })
      } catch {
        // It had ended
      }
    }
  })
