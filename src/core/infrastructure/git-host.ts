import { DateTime, Effect, Option, Schema } from "effect"
import { dirname, join } from "node:path"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { recordsRef } from "../records/places.ts"
import { readMstackYaml } from "../records/product.ts"
import { Unavailable } from "../schema/errors.ts"
import { sha256 } from "../schema/hash.ts"
import { Files, Git, GitRefused, Processes } from "../services/platform.ts"

// With what mstack signs in at the host of a repository: a key of SSH of each project, that is in the store of mstack and
// that nobody else has. Without it, or while its try did not pass, the git of the owner's user goes on doing it.

type Of = Pick<Project, "name" | "path">

/** The private half, and what is beside it. The folder is closed to every role. */
const placesOf = (mstackHome: string, name: string) => {
  const key = join(mstackHome, "keys", `git-${name}`)
  return { key, settings: `${key}.gitconfig`, receipt: `${key}.json` }
}
/** The hosts that the owner said yes to in `setup`. */
const ownHosts = (mstackHome: string) => join(mstackHome, "known_hosts")

// ---------------------------------------------------------------- the addresses

const isLocal = (url: string) => /^(file:\/\/|\/|\.{1,2}(\/|$)|~)/.test(url) || !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^[^/]+:/.test(url)

/** The one of SSH for that address, or undefined when it has none. One of `https` would go on with the passwords of the user. */
export const sshAddress = (url: string): string | undefined => {
  if (/^(git\+)?ssh:\/\//i.test(url)) return url
  const https = /^https?:\/\/(?:[^/@]*@)?(\[[^\]]+\]|[^/:]+)(?::\d+)?\/(.+)$/i.exec(url)
  if (https !== null) return `ssh://git@${https[1]}/${https[2]}`
  // `git@host:path`
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) || isLocal(url) ? undefined : url
}

interface Address {
  /** As the settings of the repository have it. */
  readonly raw: string
  readonly ssh: string
}

interface Remote {
  readonly name: string
  readonly addresses: ReadonlyArray<Address>
  /** Of all that the settings say of it, so that a change of them is seen. */
  readonly mark: string
}

const lines = (text: string) => text.split("\n").filter((line) => line !== "")

/** Undefined for one of this computer, that asks for no key. `odd`: the address that SSH does not take. */
const remoteAt = Effect.fnUntraced(function*(path: string, name: string) {
  const git = yield* Git
  const settings = (key: string) => git.run(path, ["config", "--get-all", `remote.${name}.${key}`]).pipe(
    Effect.map(lines),
    Effect.catchTag("GitRefused", () => Effect.succeed([]))
  )
  const raws = { read: yield* settings("url"), write: yield* settings("pushurl") }
  const real = {
    read: lines(yield* git.run(path, ["remote", "get-url", "--all", name])),
    write: lines(yield* git.run(path, ["remote", "get-url", "--push", "--all", name]))
  }
  const all = [
    ...raws.read.map((raw, at) => ({ raw, real: real.read[at] ?? raw })),
    ...(raws.write.length > 0 ? raws.write : raws.read).map((raw, at) => ({ raw, real: real.write[at] ?? raw }))
  ]
  if (all.every((one) => isLocal(one.real))) return undefined
  const addresses = all.map((one) => ({ raw: one.raw, ssh: sshAddress(one.real) }))
  return {
    name,
    addresses: addresses.flatMap(({ raw, ssh }): ReadonlyArray<Address> => ssh === undefined ? [] : [{ raw, ssh }]),
    isWhole: addresses.every(({ ssh }) => ssh !== undefined),
    mark: sha256(JSON.stringify([raws, real]))
  } satisfies Remote & { readonly isWhole: boolean }
})

// ---------------------------------------------------------------- how git is told

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
/** `ssh` reads its own settings after the shell, and there a `%` begins a name. */
const inSsh = (path: string) => `"${path.replaceAll("%", "%%")}"`

const sshCommand = (key: string, hosts: ReadonlyArray<string>) =>
  [
    "ssh",
    // Not the settings of the user, that may name another key, an agent or a program
    "-F /dev/null",
    `-i ${quoted(key.replaceAll("%", "%%"))}`,
    ...[
      "IdentitiesOnly=yes",
      "IdentityAgent=none",
      "BatchMode=yes",
      "PreferredAuthentications=publickey",
      "StrictHostKeyChecking=yes",
      "UpdateHostKeys=no",
      "ControlPath=none",
      "ConnectTimeout=30",
      `UserKnownHostsFile=${hosts.map(inSsh).join(" ")}`
    ].map((option) => `-o ${quoted(option)}`)
  ].join(" ")

const environmentOf = Effect.map(Place, ({ mstackHome }) => (project: Of): Readonly<Record<string, string>> => {
  const { key, settings } = placesOf(mstackHome, project.name)
  return {
    GIT_SSH_COMMAND: sshCommand(key, [join(dirname(mstackHome), ".ssh", "known_hosts"), ownHosts(mstackHome)]),
    GIT_SSH_VARIANT: "ssh",
    // An address of `https` may have a password in it, so it is said in a file and not here
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "include.path",
    GIT_CONFIG_VALUE_0: settings
  }
})

const inConfig = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll(`"`, `\\"`)}"`
/** Only for the commands of mstack: the settings of the repository stay as they are. */
const settingsOf = (addresses: ReadonlyArray<Address>) =>
  addresses.map(({ raw, ssh }) => `[url ${inConfig(ssh)}]\n\tinsteadOf = ${inConfig(raw)}\n\tpushInsteadOf = ${inConfig(raw)}\n`).join("")

// ---------------------------------------------------------------- whether it counts

const Receipt = Schema.fromJsonString(Schema.Struct({ remote: Schema.String, mark: Schema.String, passed_at: Schema.String }))

const receiptOf = Effect.fnUntraced(function*(project: Of) {
  const { mstackHome } = yield* Place
  const files = yield* Files
  const { key, receipt } = placesOf(mstackHome, project.name)
  if ((yield* files.info(key))?.kind !== "file") return undefined
  const text = yield* files.readIfThere(receipt)
  return text === undefined ? undefined : Option.getOrUndefined(Schema.decodeUnknownOption(Receipt)(text))
})

export type PushIdentity =
  /** A project that sends nothing, or to a folder of this computer. */
  | { readonly _tag: "None" }
  | { readonly _tag: "Own"; readonly remote: string; readonly address: string }
  /** The git of the user of the computer. */
  | { readonly _tag: "User"; readonly remote: string; readonly why: "no key" | "not tried" | "not ssh" }

const identityAt = Effect.fnUntraced(function*(project: Of, remoteName: string) {
  const remote = yield* remoteAt(project.path, remoteName)
  if (remote === undefined) return { _tag: "None" } satisfies PushIdentity
  const user = (why: "no key" | "not tried" | "not ssh"): PushIdentity => ({ _tag: "User", remote: remoteName, why })
  if (!remote.isWhole) return user("not ssh")
  const { mstackHome } = yield* Place
  if ((yield* (yield* Files).info(placesOf(mstackHome, project.name).key)) === undefined) return user("no key")
  return (yield* receiptOf(project))?.mark === remote.mark
    ? { _tag: "Own", remote: remoteName, address: remote.addresses[0]!.ssh } satisfies PushIdentity
    : user("not tried")
})

/** The remote that `merge.push` names, if the project has it. */
const remoteNamed = Effect.fnUntraced(function*({ path }: Of, push: string) {
  if (push === "none") return undefined
  return lines(yield* (yield* Git).run(path, ["remote"])).includes(push) ? push : undefined
})

/** With what mstack pushes in that project now. `push`: `merge.push` of its `mstack.yaml`. */
export const pushIdentity = Effect.fnUntraced(function*(project: Of, push: string) {
  const name = yield* remoteNamed(project, push)
  return name === undefined ? { _tag: "None" } satisfies PushIdentity : yield* identityAt(project, name)
})

/**
 * What the git of mstack needs in its environment to sign in at that remote with the key of the project. Undefined: it goes on
 * with the git of the user.
 */
export const keyFor = Effect.fnUntraced(function*(path: string, remote: string) {
  const project = (yield* (yield* Place).projects).find((one) => one.host === null && one.path === path)
  if (project === undefined || (yield* identityAt(project, remote))._tag !== "Own") return undefined
  return (yield* environmentOf)(project)
})

/** What `ssh` or the host say when the key is not taken. A network that is down says other things. */
const isRefused = (stderr: string) => /Permission denied \(|read[- ]only/i.test(stderr)

/**
 * Runs what talks with the remote, with the key of the project if it counts. When the host does not take it any more, it stops
 * counting: `status` says so, and the next one goes with the git of the user, as before there was a key.
 */
export const signedIn = <A, E, R>(path: string, remote: string, run: (env: Readonly<Record<string, string>> | undefined) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const env = yield* keyFor(path, remote)
    return yield* Effect.tapError(run(env), (error) =>
      env !== undefined && error instanceof GitRefused && isRefused(error.stderr) ? Effect.ignore(forget(path)) : Effect.void)
  })

const forget = Effect.fnUntraced(function*(path: string) {
  const { mstackHome, projects } = yield* Place
  const project = (yield* projects).find((one) => one.path === path)
  if (project !== undefined) yield* (yield* Files).remove(placesOf(mstackHome, project.name).receipt)
})

// ---------------------------------------------------------------- what `setup` does

const program = Effect.fnUntraced(function*(name: string, args: ReadonlyArray<string>, stdin?: string) {
  const { env } = yield* Place
  const answer = yield* (yield* Processes).run(name, args, {
    cleanEnv: true,
    env: { PATH: env["PATH"] ?? "/usr/bin:/bin", LC_ALL: "C" },
    timeout: "1 minute",
    ...(stdin === undefined ? {} : { stdin })
  })
  return answer
})

/** Makes the pair if it is not there, and gives the public half, that is the only one that anybody is shown. */
export const makeKey = Effect.fnUntraced(function*(project: Of) {
  const { mstackHome } = yield* Place
  const files = yield* Files
  const { key } = placesOf(mstackHome, project.name)
  const failed = (args: string, { exitCode, stderr }: { readonly exitCode: number; readonly stderr: string }) =>
    new Unavailable({ needs: `ssh-keygen ${args}`, says: stderr.trim() || `it ended with ${exitCode}` })
  if ((yield* files.info(key)) === undefined) {
    yield* files.makeFolder(dirname(key), 0o700)
    // Under another name until it is whole: one that was cut would be taken for a key
    const making = `${key}.making`
    yield* files.remove(making)
    const made = yield* program("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", `mstack ${project.name}`, "-f", making])
    if (made.exitCode !== 0) return yield* failed("-t ed25519", made)
    yield* files.remove(`${making}.pub`)
    yield* files.rename(making, key)
  }
  const read = yield* program("ssh-keygen", ["-y", "-P", "", "-f", key])
  if (read.exitCode !== 0) return yield* failed(`-y -f ${key}`, read)
  return read.stdout.trim()
})

export type TriedKey =
  | { readonly _tag: "None" }
  | { readonly _tag: "Passed"; readonly address: string }
  /** The remote has an address where SSH cannot be used, and this is how its settings name it. */
  | { readonly _tag: "NotSsh"; readonly remote: string }
  /** Nobody said yet that this is the host. */
  | { readonly _tag: "UnknownHost"; readonly host: string; readonly fingerprint: string; readonly address: string }
  /** The computer knows it with another key, which is what somebody in the middle looks like. */
  | { readonly _tag: "ChangedHost"; readonly host: string; readonly address: string }
  | { readonly _tag: "Refused"; readonly address: string; readonly publicKey: string; readonly says: string; readonly why: "denied" | "failed" }

const hostOf = (ssh: string) => {
  const found = /^[a-z+]+:\/\/(?:[^/@]*@)?(\[[^\]]+\]|[^/:]+)(?::(\d+))?/i.exec(ssh) ?? /^(?:[^/@]*@)?(\[[^\]]+\]|[^/:]+):/.exec(ssh)
  const host = (found?.[1] ?? "").replace(/^\[|\]$/g, "")
  return { host, port: found?.[2] }
}

/** The best key that the host shows, as `known_hosts` has it, with the fingerprint that its page publishes. */
const scanHost = Effect.fnUntraced(function*(ssh: string) {
  const { host, port } = hostOf(ssh)
  if (host === "" || host.startsWith("-")) return []
  const { stdout } = yield* program("ssh-keyscan", ["-T", "10", ...(port === undefined ? [] : ["-p", port]), host])
  const order = ["ssh-ed25519", "ecdsa-", "rsa-", "ssh-rsa"]
  const rank = (line: string) => order.findIndex((one) => line.split(" ")[1]?.startsWith(one))
  const found = lines(stdout).filter((line) => !line.startsWith("#") && rank(line) >= 0).sort((a, b) => rank(a) - rank(b))
  return yield* Effect.forEach(found, (line) =>
    Effect.map(program("ssh-keygen", ["-lf", "-"], `${line}\n`), ({ stdout }) => ({ line, fingerprint: /SHA256:\S+/.exec(stdout)?.[0] ?? "" })))
})

/** Undefined when the address of the remote is not one of a host. */
const attempt = Effect.fnUntraced(function*(project: Of, remote: Remote) {
  const git = yield* Git
  const env = (yield* environmentOf)(project)
  const options = { env, timeout: "2 minutes" } as const
  const tried = Effect.gen(function*() {
    yield* git.run(project.path, ["ls-remote", "--quiet", remote.name, "HEAD"], options)
    // The host says here whether the key may write. It writes nothing
    yield* git.run(project.path, ["push", "--dry-run", remote.name, `${recordsRef}:${recordsRef}`], options)
  })
  return yield* tried.pipe(
    Effect.as(undefined),
    // It took the key: what the host has goes ahead of what is here, and that is for the push of the records
    Effect.catchTag("GitRefused", ({ stderr }) => Effect.succeed(/\[rejected\]/.test(stderr) ? undefined : stderr))
  )
})

/**
 * Tries the key: it reads the remote and asks to push the records, with `--dry-run`. Only then it counts. `yes` is the
 * fingerprint of the host that the owner said yes to.
 */
export const tryKey = Effect.fnUntraced(function*(project: Of, yes?: string) {
  const { mstackHome } = yield* Place
  const files = yield* Files
  const name = yield* remoteNamed(project, (yield* readMstackYaml(project.path)).merge.push)
  const remote = name === undefined ? undefined : yield* remoteAt(project.path, name)
  if (remote === undefined) return { _tag: "None" } satisfies TriedKey
  if (!remote.isWhole) return { _tag: "NotSsh", remote: remote.name } satisfies TriedKey
  const publicKey = yield* makeKey(project)
  const { receipt, settings } = placesOf(mstackHome, project.name)
  yield* files.write(settings, settingsOf(remote.addresses), 0o600)
  const address = remote.addresses[0]!.ssh

  let says = yield* attempt(project, remote)
  if (says !== undefined && /Host key verification failed/.test(says) && !/IDENTIFICATION HAS CHANGED/.test(says)) {
    for (const ssh of new Set(remote.addresses.map(({ ssh }) => ssh))) {
      const found = yield* scanHost(ssh)
      const accepted = found.find(({ fingerprint }) => fingerprint !== "" && fingerprint === yes)
      const hosts = (yield* files.readIfThere(ownHosts(mstackHome))) ?? ""
      if (found.length === 0 || found.some(({ line }) => hosts.split("\n").includes(line))) continue
      if (accepted === undefined) {
        yield* files.remove(receipt)
        return { _tag: "UnknownHost", host: hostOf(ssh).host, fingerprint: found[0]!.fingerprint, address: ssh } satisfies TriedKey
      }
      yield* files.write(ownHosts(mstackHome), `${hosts}${accepted.line}\n`, 0o600)
    }
    says = yield* attempt(project, remote)
  }
  if (says === undefined) {
    const passed_at = DateTime.formatIso(yield* DateTime.now)
    yield* files.write(receipt, `${JSON.stringify({ remote: remote.name, mark: remote.mark, passed_at })}\n`, 0o600)
    return { _tag: "Passed", address } satisfies TriedKey
  }
  yield* files.remove(receipt)
  if (/IDENTIFICATION HAS CHANGED/.test(says)) return { _tag: "ChangedHost", host: hostOf(address).host, address } satisfies TriedKey
  return { _tag: "Refused", address, publicKey, says: lastWords(says), why: isRefused(says) ? "denied" : "failed" } satisfies TriedKey
})

/** What git adds after what the host said helps nobody here. */
const lastWords = (stderr: string) =>
  lines(stderr.replaceAll("\r", "")).filter((line) => !/^(fatal: Could not read from remote|Please make sure you have|and the repository exists)/.test(line)).slice(-3).join(" ")
