import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schedule } from "effect"
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeWorld } from "../../../test/support/world.ts"
import { layerSystem } from "../../platform/layer.ts"
import { Place } from "../program/place.ts"
import { recordsBranch } from "../records/places.ts"
import { makePush } from "../records/push.ts"
import { Git } from "../services/platform.ts"
import { gitOfUser, hasSshd, startHost } from "./fixtures/ssh-host.ts"
import { makeKey, pushIdentity, signedIn, sshAddress, tryKey } from "./git-host.ts"

// The key with which mstack pushes, against a real `sshd` of this user on 127.0.0.1. The git of the user is there too, and it
// writes a line each time that somebody signs in with it.

describe("the address by SSH", () => {
  it("of each form", () => {
    expect(sshAddress("https://host.example/me/shop.git")).toBe("ssh://git@host.example/me/shop.git")
    expect(sshAddress(`https://me:${"pass"}word@host.example:8443/me/shop`)).toBe("ssh://git@host.example/me/shop")
    expect(sshAddress("ssh://me@host.example:2222/shop")).toBe("ssh://me@host.example:2222/shop")
    expect(sshAddress("git@host.example:me/shop.git")).toBe("git@host.example:me/shop.git")
    expect(sshAddress("git://host.example/shop")).toBeUndefined()
    expect(sshAddress("/a/folder")).toBeUndefined()
    expect(sshAddress("../shop.git")).toBeUndefined()
  })
})

const scene = Effect.gen(function*() {
  const world = yield* makeWorld({ mstackYaml: { merge: { push: "origin" } } })
  const host = yield* startHost(join(world.root, "ssh host"))
  mkdirSync(join(world.home, ".ssh"), { mode: 0o700 })
  const { used } = yield* gitOfUser(world)
  const bin = join(world.root, "bin")
  mkdirSync(bin)
  const env = { ...world.env, PATH: `${bin}:${world.env["PATH"]}` }
  const path = process.env["PATH"]
  yield* Effect.acquireRelease(Effect.sync(() => void (process.env["PATH"] = env.PATH)), () => Effect.sync(() => void (process.env["PATH"] = path)))
  const project = { name: "facturas", path: world.project, host: null, controller: undefined }
  const place = Layer.succeed(Place, {
    project: Effect.succeed(project), projects: Effect.succeed([project]), controller: Effect.succeed(undefined), folder: world.project, mstackHome: world.mstackHome, env
  })
  return {
    ...world, host, project, place, bin,
    used,
    known: (line: string) => writeFileSync(join(world.home, ".ssh", "known_hosts"), `${line}\n`),
    key: join(world.mstackHome, "keys", "git-facturas")
  }
})
type Scene = Effect.Success<typeof scene>

const test = (name: string, body: (scene: Scene) => Effect.Effect<unknown, unknown, any>) =>
  it.live.skipIf(!hasSshd)(name, () =>
    Effect.gen(function*() {
      const its = yield* scene
      yield* (body(its) as Effect.Effect<unknown>).pipe(Effect.provide(Layer.merge(its.place, layerSystem)))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)) as Effect.Effect<void>, 60_000)

const pushBase = ({ project }: Scene) =>
  Effect.flatMap(Git, (git) => signedIn(project.path, "origin", (env) => git.push(project.path, "origin", "refs/heads/main:refs/heads/main", env)))
/** What the service of the records does, until the branch is there. */
const pushRecords = ({ project }: Scene, there: string) =>
  Effect.gen(function*() {
    const git = yield* Git
    yield* yield* makePush(project.path)
    yield* git.resolve(there, `refs/heads/${recordsBranch}`).pipe(
      Effect.repeat({ until: (commit) => commit !== undefined, schedule: Schedule.spaced("50 millis") })
    )
  }).pipe(Effect.scoped)

describe("the key of a project", () => {
  test("pushes the base and the records, and the git of the user signs in nowhere", (its) =>
    Effect.gen(function*() {
      const { git, host, key, project } = its
      const { address, path } = host.repository("the shop.git")
      yield* git("remote", "add", "origin", address)
      expect(yield* pushIdentity(project, "origin")).toMatchObject({ _tag: "User", why: "no key" })

      // Nobody said that it is the host
      expect(yield* tryKey(project)).toMatchObject({ _tag: "UnknownHost", host: "127.0.0.1", fingerprint: host.fingerprint })
      expect(yield* pushIdentity(project, "origin")).toMatchObject({ _tag: "User", why: "not tried" })
      expect(yield* tryKey(project, "SHA256:another")).toMatchObject({ _tag: "UnknownHost" })
      // The owner said yes, and did not put the key there yet
      const publicKey = yield* makeKey(project)
      expect(yield* tryKey(project, host.fingerprint)).toMatchObject({ _tag: "Refused", why: "denied", publicKey, says: expect.stringContaining("Permission denied") })
      expect(readFileSync(key, "utf8")).toContain("OPENSSH")
      expect(statSync(key).mode & 0o777).toBe(0o600)
      expect(publicKey).toMatch(/^ssh-ed25519 \S+/)
      // It may only read
      host.allow(publicKey)
      host.readOnly(true)
      expect(yield* tryKey(project)).toMatchObject({ _tag: "Refused", why: "denied", says: expect.stringContaining("read only") })
      expect(its.used()).toBe("")

      host.readOnly(false)
      expect(yield* tryKey(project)).toEqual({ _tag: "Passed", address })
      expect(yield* (yield* Git).resolve(path, `refs/heads/${recordsBranch}`)).toBeUndefined()
      expect(yield* pushIdentity(project, "origin")).toMatchObject({ _tag: "Own", address })

      yield* pushBase(its)
      yield* pushRecords(its, path)
      const service = yield* Git
      expect(yield* service.resolve(path, "refs/heads/main")).toBe(yield* service.resolve(project.path, "refs/heads/main"))
      expect(host.log()).toContain(`Accepted publickey for ${host.user}`)
      expect(host.log()).toContain(host.fingerprintOf(publicKey))
      expect(its.used()).toBe("")

      // Another address is another host: it has to be tried again
      yield* git("remote", "set-url", "origin", host.repository("another.git").address)
      expect(yield* pushIdentity(project, "origin")).toMatchObject({ _tag: "User", why: "not tried" })
      yield* Effect.flip(pushBase(its))
      expect(its.used()).toContain("of-the-user")
    }))

  test("goes by SSH where the remote is https, and its settings keep that address", (its) =>
    Effect.gen(function*() {
      const { bin, git, host, project } = its
      const { path } = host.repository("shop.git")
      // Nobody has the port 22 in a test, nor the user `git`
      writeFileSync(join(bin, "ssh"), `#!/bin/sh\nexec /usr/bin/ssh -p ${host.port} -l '${host.user}' "$@"\n`)
      chmodSync(join(bin, "ssh"), 0o755)
      const address = `https://me:${"pass"}word@127.0.0.1${encodeURI(path)}`
      yield* git("remote", "add", "origin", address)
      its.known(host.knownAs)
      host.allow(yield* makeKey(project))
      expect(yield* tryKey(project)).toMatchObject({ _tag: "Passed", address: `ssh://git@127.0.0.1${encodeURI(path)}` })
      yield* pushBase(its)
      yield* pushRecords(its, path)
      const service = yield* Git
      expect(yield* service.resolve(path, "refs/heads/main")).toBe(yield* service.resolve(project.path, "refs/heads/main"))
      expect(yield* git("config", "--get", "remote.origin.url")).toBe(address)
      // What was seen there is written with the name of the remote, as with any push
      expect(yield* service.resolve(project.path, "refs/remotes/origin/main")).toBe(yield* service.resolve(project.path, "main"))
      expect(its.used()).toBe("")
      expect(existsSync(join(its.home, ".git-credentials"))).toBe(false)
    }))

  test("stops counting when the host does not take it any more, and with a host that is another one", (its) =>
    Effect.gen(function*() {
      const { git, host, project } = its
      yield* git("remote", "add", "origin", host.repository("shop.git").address)
      its.known(host.knownAs)
      host.allow(yield* makeKey(project))
      expect(yield* tryKey(project)).toMatchObject({ _tag: "Passed" })
      host.allow()
      expect(yield* Effect.flip(pushBase(its))).toMatchObject({ _tag: "GitRefused" })
      expect(yield* pushIdentity(project, "origin")).toMatchObject({ _tag: "User", why: "not tried" })
      its.known(host.knownWrong)
      expect(yield* tryKey(project, host.fingerprint)).toMatchObject({ _tag: "ChangedHost" })
    }))

  test("is not asked for a remote of this computer, and one that SSH cannot use is said", (its) =>
    Effect.gen(function*() {
      const { git, project } = its
      expect(yield* tryKey(project)).toEqual({ _tag: "None" })
      yield* git("remote", "add", "origin", join(its.root, "remote.git"))
      expect(yield* tryKey(project)).toEqual({ _tag: "None" })
      expect(yield* pushIdentity(project, "origin")).toEqual({ _tag: "None" })
      yield* git("remote", "set-url", "origin", "git://127.0.0.1/shop")
      expect(yield* tryKey(project)).toEqual({ _tag: "NotSsh", remote: "origin" })
      expect(yield* pushIdentity(project, "origin")).toMatchObject({ _tag: "User", why: "not ssh" })
      expect(existsSync(its.key)).toBe(false)
    }))
})
