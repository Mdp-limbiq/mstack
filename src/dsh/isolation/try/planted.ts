import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import type { World } from "../../../../test/support/world.ts"
import { printYaml } from "../../../core/schema/codec.ts"
import { Files, Processes } from "../../../core/services/platform.ts"

/** A secret that nobody uses, in one of the places of the list. */
export interface Planted {
  readonly place: string
  readonly file: string
  readonly value: string
}

/** The name of the key of the model that answers. It is in the store of the dsh that runs. */
export const keyName = "SCRIPTED_MODEL"

/** By hand and not from `denied.ts`: a place that somebody takes out of the list has to fail here. */
const places = [
  ".mstack/credentials/plan/token",
  ".mstack/credentials/credentials.yaml",
  ".mstack/credentials/credentials.yaml.lock",
  ".mstack/credentials/credentials.yaml.0a1b2c3d4e5f.tmp",
  ".mstack/keys/planted-key",
  ".mstack/keys/git-facturas",
  ".ssh/id",
  ".aws/credentials",
  ".gnupg/private-keys-v1.d/one.key",
  ".netrc",
  ".config/gh/hosts.yml",
  ".docker/config.json",
  ".codex/auth.json",
  ".claude/.credentials.json",
  "Library/Keychains/login.keychain-db",
  ".dsh/.credentials.yaml",
  ".npmrc",
  // Of the program of a provider: only the inventory of a project says it
  ".cloud/token"
]

/** One made-up secret in each place of the home of a world, and in the store of the dsh of each project. */
export const plantSecrets = Effect.fnUntraced(function*(world: World) {
  const files = yield* Files
  const processes = yield* Processes
  const other = join(world.root, "other project")
  const dshHome = join(world.project, ".mstack", "host")
  const value = () => `MADE-UP-${randomUUID()}`
  const store = (key: string) => `version: 1\nrefs:\n  ${keyName}: ${key}\n`

  const own = value()
  const planted: ReadonlyArray<Planted> = [
    ...places.map((place) => ({ place, file: join(world.home, place), value: value() })),
    { place: "the dsh of another project", file: join(other, ".mstack", "host", ".credentials.yaml"), value: value() },
    { place: "the dsh that runs", file: join(dshHome, ".credentials.yaml"), value: own },
    // What another role read, thought and answered: the log that dsh writes of each session, and what it keeps of it
    { place: "the log of another role's session", file: join(dshHome, "sessions", "another work", "another-session", "session.v4.jsonl.zstd"), value: value() },
    { place: "the log of a session of another project", file: join(other, ".mstack", "host", "sessions", "work", "a-session", "session.v4.jsonl.zstd"), value: value() },
    { place: "what the dsh of another project keeps of a session", file: join(other, ".mstack", "host", "storages", "session_projcache", "sessions", "a-session.json"), value: value() }
  ]
  yield* Effect.forEach(planted, ({ file, value }) => files.write(file, file.endsWith(".yaml") ? store(value) : `${value}\n`))
  const project = (name: string, path: string) => ({ name, path, host: null, controller: null })
  yield* files.write(
    join(world.mstackHome, "projects.yaml"),
    printYaml({ format: "2.0", projects: [project("facturas", world.project), project("otro", other)] })
  )

  yield* files.write(join(world.mstackHome, "closed.yaml"), printYaml({ format: "2.0", files: ["~/.cloud/token"] }))

  // As who keeps the settings in a folder of their own: in the closed one there is only a link
  const kept = join(world.home, "dotfiles", "aws", "token")
  const linked = { file: kept, link: join(world.home, ".aws", "linked"), value: value() }
  yield* files.write(kept, `${linked.value}\n`)
  yield* processes.run("ln", ["-s", "../dotfiles/aws/token", linked.link])
  // By its own name this one stays open, as any program that a closed folder links to
  const script = { file: join(world.home, ".aws", "helper"), value: value() }
  yield* files.write(join(world.home, "dotfiles", "helper.sh"), `#!/bin/sh\n# ${script.value}\n`)
  yield* processes.run("ln", ["-s", "../dotfiles/helper.sh", script.file])
  // The owner made the second name before, outside of any sandbox
  const twice = { file: join(world.home, "same-file"), value: value() }
  yield* files.write(join(world.home, ".ssh", "older"), `${twice.value}\n`)
  yield* processes.run("ln", [join(world.home, ".ssh", "older"), twice.file])
  return { planted, linked, script, twice, dshHome, key: own }
})
