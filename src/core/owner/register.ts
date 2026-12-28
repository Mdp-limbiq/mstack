import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { isAbsolute, join, resolve, sep } from "node:path"
import type { ChatTool } from "../program/caller.ts"
import { Place } from "../program/place.ts"
import type { ControllerFile } from "../program/place.ts"
import { editYaml, encodeWith, printYaml } from "../schema/codec.ts"
import { Misused, Unavailable } from "../schema/errors.ts"
import { Controller, Projects } from "../schema/machine/machine.ts"
import type { Chat, ProjectEntry } from "../schema/machine/machine.ts"
import { Files } from "../services/platform.ts"
import { nowTime, refuse } from "./check-text.ts"
import { alone, freeName, readController, readProjects, sameFolder } from "./controller-files.ts"

// `controller here`: which chat speaks for the owner, and what it needs to work from its folder.

export interface Missing {
  readonly what: string
  readonly fix: string
}

/** A project on the computer where its team runs. */
interface Side {
  readonly path: string
  readonly host: string | null
}

const chatVariables: Readonly<Record<ChatTool, string>> = { claude: "CLAUDE_CODE_SESSION_ID", codex: "CODEX_THREAD_ID" }
/** The file of instructions that each application reads. */
const instructions: Readonly<Record<ChatTool, string>> = { claude: "CLAUDE.md", codex: "AGENTS.md" }

const isInside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)

// ---------------------------------------------------------------- what this chat is for

/** A name of `projects.yaml`, or a path. Nothing here can look at the path of a server, so only the way to write it is made one. */
const sideOf = Effect.fnUntraced(function*(given: string, host: string | undefined) {
  const place = yield* Place
  const files = yield* Files
  const known = (yield* place.projects).find((one) => one.name === given && (host === undefined || one.host === host))
  if (known !== undefined && known.host !== null) return { path: resolve(known.path), host: known.host }
  if (host !== undefined) {
    if (isAbsolute(given)) return { path: resolve(given), host }
    return yield* refuse("no-project", `\`${given}\` is not the whole path of a folder of ${host}`, "Give the whole path that the project has on the server: `--project /srv/<project>`")
  }
  const path = known?.path ?? (isAbsolute(given) ? given : join(place.folder, given))
  // With its links followed: a link to a folder is not a folder
  const at = yield* files.real(path).pipe(Effect.catchTag("FileFailed", () => Effect.succeed(path)))
  if ((yield* files.info(at))?.kind !== "folder") {
    return yield* refuse("no-project", `There is no folder ${path}`, "Give the folder of the project: `--project <path>`")
  }
  return { path: at, host: null }
})

const realSide = Effect.fnUntraced(function*({ host, path }: Side) {
  const side: Side = { path: host === null ? yield* (yield* Files).real(path) : resolve(path), host }
  return side
})

/** Each project once, whatever ways and names it was given with. */
const once = (sides: ReadonlyArray<Side>) =>
  sides.filter((one, at) => sides.findIndex(({ host, path }) => path === one.path && host === one.host) === at)

/** What was given, or what its folder already has. */
const wanted = Effect.fnUntraced(function*(given: ReadonlyArray<string>, host: string | undefined) {
  const place = yield* Place
  const files = yield* Files
  const before = yield* place.controller
  const folder = yield* files.real(before?.folder ?? place.folder)
  if (given.length > 0) {
    const sides = once(yield* Effect.forEach(given, (one) => sideOf(one, host)))
    return { folder, sides, isPortfolio: sides.length > 1 }
  }
  if (host !== undefined) return yield* new Misused({ says: "`--host` says where a project is. Give it too: `--project <path>`" })
  if (before !== undefined && before.projects.length > 0) {
    const sides = once(yield* Effect.forEach(before.projects, realSide))
    return { folder, sides, isPortfolio: before.isPortfolio }
  }
  // Without a controller's folder, a project that is found is the one where this chat is
  const around = yield* place.project.pipe(Effect.catchTag("Misused", () => Effect.succeed(undefined)))
  if (around === undefined) {
    return yield* refuse("no-project", "This folder has no project and none was given", "Give the folder of the project: `--project <path>`")
  }
  return { folder, sides: [yield* realSide(around)], isPortfolio: false }
})

// ---------------------------------------------------------------- the sandbox of Codex

/** Whether a program of this chat can write there. The folder stays: another chat may be using it already. */
const canWrite = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  const probe = join(folder, `.probe-${randomUUID()}`)
  return yield* files.makeFolder(folder, 0o700).pipe(
    Effect.andThen(files.create(probe, "")),
    Effect.andThen(files.remove(probe)),
    Effect.as(true),
    Effect.catchIf((error) => error.reason === "NoPermission", () => Effect.succeed(false))
  )
})

/** The store writes beside its file, even to read, so a chat in a sandbox needs these folders. A server needs the network. */
const refuseClosedSandbox = Effect.fnUntraced(function*(folder: string, sides: ReadonlyArray<Side>) {
  const { env, mstackHome } = yield* Place
  const roots = [...sides.filter(({ host }) => host === null).map(({ path }) => join(path, ".mstack")), mstackHome]
  const closed = yield* Effect.filter(roots, (one) => Effect.map(canWrite(one), (can) => !can))
  const servers = sides.flatMap(({ host }) => (host === null ? [] : [host]))
  // Codex says it to what it runs
  const isCut = servers.length > 0 && (env["CODEX_SANDBOX_NETWORK_DISABLED"] ?? "") !== ""
  if (closed.length === 0 && !isCut) return
  const why = [
    ...(closed.length === 0 ? [] : [`write in ${closed.join(" and in ")}`]),
    ...(isCut ? [`reach ${servers[0]}`] : [])
  ]
  return yield* refuse(
    "sandbox-cannot-write",
    `The sandbox of this chat does not let mstack ${why.join(", nor ")}`,
    `Put this in ${join(folder, ".codex", "config.toml")}, and open the chat again. The owner approves it once:\n\n[sandbox_workspace_write]\nwritable_roots = [${
      roots.map((one) => JSON.stringify(one)).join(", ")
    }]\n${servers.length === 0 ? "" : "network_access = true\n"}`
  )
})

// ---------------------------------------------------------------- the three files

/** The chat of the folder that a project has as its controller, when it is another one. */
const holderOf = Effect.fnUntraced(function*(known: ProjectEntry, folder: string) {
  if (known.controller === null || (yield* sameFolder(known.controller, folder))) return undefined
  const other = yield* readController(known.controller)
  const chat = other?.file.chat
  return other === undefined || chat == null ? undefined : { ...other, name: known.name, folder: known.controller, chat, isPortfolio: other.file.projects !== undefined }
})
type Holder = Effect.Success<ReturnType<typeof holderOf>> & {}

/**
 * The row of a project. Somebody may have written two for the same one: then it is the one that has this folder, or one
 * that has another, so that nobody loses its name and no chat stays registered beside this one.
 */
const rowOf = Effect.fnUntraced(function*(same: ReadonlyArray<ProjectEntry>, folder: string) {
  const [its] = yield* Effect.filter(same, ({ controller }) => (controller === null ? Effect.succeed(false) : sameFolder(controller, folder)))
  return its ?? same.find(({ controller }) => controller !== null) ?? same[0]
})

/** The chat of another folder stops being the one of its project, or nothing else is written. */
const release = Effect.fnUntraced(function*({ chat, path, text }: Holder) {
  const without = yield* Effect.fromResult(editYaml(text, { chat: null }))
  yield* (yield* Files).write(path, without).pipe(
    Effect.mapError(({ why }) =>
      new Unavailable({
        needs: path,
        says: `the chat ${chat.id} is registered there, and this one cannot take its place: ${why}. Write \`chat: null\` in that file, and repeat this`
      })
    )
  )
})

interface Wanted {
  readonly folder: string
  readonly sides: ReadonlyArray<Side>
  readonly isPortfolio: boolean
}

/** A folder keeps being of the project that it has. It may get others, and a portfolio is given all that it has. */
const refuseOther = Effect.fnUntraced(function*(folder: string, own: typeof ControllerFile.Type | undefined, sides: ReadonlyArray<Side>, isPortfolio: boolean) {
  if (own?.projects !== undefined && !isPortfolio) {
    return yield* new Misused({
      says: `${folder} is the folder of the controller of ${own.projects.join(", ")}. Give each project that it has to have, or none to register this chat for the ones that it has`
    })
  }
  const its = own?.projects === undefined ? own?.project : undefined
  if (its == null) return
  const isThere = yield* Effect.filter(sides, ({ host, path }) =>
    host !== (own?.host ?? null) ? Effect.succeed(false) : host === null ? sameFolder(its, path) : Effect.succeed(resolve(its) === path))
  if (isThere.length > 0) return
  return yield* new Misused({
    says: `${folder} is the folder of the controller of ${its}. Open the chat of another project in a folder of its own, or give both to have the two in this one`
  })
})

/**
 * The files, in an order that holds wherever it dies: only the folder that the row of a project names can have its chat.
 * So the other chat goes out first, then the rows change, and this chat goes in last.
 *
 * A project of a portfolio that gets a controller of its own leaves only its row: the portfolio goes on with the others,
 * and reads this one. And a portfolio takes no project from a chat that has only that one.
 */
const writeRegistration = Effect.fnUntraced(function*({ folder, isPortfolio, sides }: Wanted, given: Pick<Chat, "tool" | "id">) {
  const { mstackHome } = yield* Place
  const files = yield* Files
  yield* alone
  const own = yield* readController(folder)
  yield* refuseOther(folder, own?.file, sides, isPortfolio)

  const projectsFile = join(mstackHome, "projects.yaml")
  const before = yield* readProjects(projectsFile)
  let rows = before.projects
  const names: Array<ProjectEntry["name"]> = []
  const others: Array<Holder> = []
  const onlyRead: Array<Missing> = []
  for (const side of sides) {
    const same = yield* Effect.filter(rows, (one) =>
      one.host !== side.host ? Effect.succeed(false) : side.host === null ? sameFolder(one.path, side.path) : Effect.succeed(resolve(one.path) === side.path))
    const holders = (yield* Effect.forEach(same, (one) => holderOf(one, folder))).filter((one) => one !== undefined)
    const itsOwn = isPortfolio ? holders.find((one) => !one.isPortfolio) : undefined
    if (itsOwn !== undefined) {
      names.push(itsOwn.name)
      onlyRead.push({
        what: `${itsOwn.name} has a controller of its own in ${itsOwn.folder}, so this chat only reads it`,
        fix: `nothing, if that is how it has to be. If not, write \`chat: null\` in ${itsOwn.path}, and repeat this`
      })
      continue
    }
    others.push(...holders)
    const known = yield* rowOf(same, folder)
    const name = known?.name ?? freeName(side.path, rows)
    names.push(name)
    // The two files say its path with the same letters: a program that starts in this folder finds the first row by them
    const row: ProjectEntry = { ...known, name, ...side, controller: folder }
    const rest = same.filter((one) => one !== known).map((one) => ({ ...one, controller: null }))
    rows = known === undefined ? [...rows, row] : rows.flatMap((one) => (one === same[0] ? [row, ...rest] : same.includes(one) ? [] : [one]))
  }
  // One that this folder does not have any more has no controller
  const left = yield* Effect.filter(rows, ({ controller, name }) =>
    controller === null || names.includes(name) ? Effect.succeed(false) : sameFolder(controller, folder))
  rows = rows.map((one) => (left.includes(one) ? { ...one, controller: null } : one))

  yield* Effect.forEach(others.filter((one) => !one.isPortfolio), release)
  if (JSON.stringify(rows) !== JSON.stringify(before.projects)) {
    yield* files.write(projectsFile, printYaml(yield* Effect.fromResult(encodeWith(Projects, "projects-yaml")({ ...before, projects: rows }))))
  }

  const was = own?.file.chat
  const [{ host, path }] = sides as readonly [Side]
  const isSame = was?.id === given.id && was.tool === given.tool &&
    (isPortfolio ? own?.file.projects?.join() === names.join() : own?.file.project === path)
  if (!isSame) {
    const chat: Chat = { ...given, registered_at: yield* nowTime }
    const [first, ...rest] = names
    const its = isPortfolio ? { projects: [first!, ...rest] as const } : { project: path, host }
    const keepsItsText = own !== undefined && (own.file.projects !== undefined) === isPortfolio
    yield* files.write(
      join(folder, "controller.yaml"),
      keepsItsText
        ? yield* Effect.fromResult(editYaml(own.text, { ...its, chat }))
        : printYaml(yield* Effect.fromResult(encodeWith(Controller, "controller-yaml")({ format: "2.0", ...its, chat })))
    )
  }
  const replaced = [was?.id, ...others.map(({ chat }) => chat.id)].find((id) => id !== undefined && id !== given.id) ?? null
  return { names, replaced, onlyRead }
})

// ---------------------------------------------------------------- what is missing

/** What a project needs so that a team can work. What a server has is said by its own programs. */
const missingInProject = Effect.fnUntraced(function*(name: string, { host, path: project }: Side, isOne: boolean) {
  if (host !== null) return []
  const files = yield* Files
  if ((yield* files.info(join(project, "mstack.yaml"))) !== undefined) return []
  const [which, option] = isOne ? ["the project", ""] : [name, ` --project ${name}`]
  return [{ what: `${which} has no mstack.yaml`, fix: `mstack init${option}, with \`project.yaml\` on standard input` }]
})

/** What this folder needs so that the chat knows its part. */
const missingInFolder = Effect.fnUntraced(function*(folder: string, tool: ChatTool) {
  const file = join(folder, instructions[tool])
  if ((yield* (yield* Files).readIfThere(file))?.includes("mstack brief controller") === true) return []
  return [{
    what: `the line of the controller in ${file}`,
    fix: "write in it: At the start of this chat and after a compaction, run `mstack brief controller` and follow it."
  }]
})

export const registerChat = Effect.fnUntraced(function*(given: {
  readonly tool: ChatTool
  readonly projects: ReadonlyArray<string>
  readonly host: string | undefined
}) {
  const { tool } = given
  const { env } = yield* Place
  const id = env[chatVariables[tool]] ?? ""
  if (id === "") {
    return yield* refuse(
      "no-chat-id",
      `\`${chatVariables[tool]}\` is not in the environment, so this chat cannot be told from another one`,
      `Run it from the chat of ${tool === "claude" ? "Claude Code" : "Codex"} that the owner talks to, or name the tool of this one`
    )
  }
  const its = yield* wanted(given.projects, given.host)
  const { folder, sides } = its
  const around = sides.find(({ host, path }) => host === null && (isInside(folder, path) || isInside(path, folder)))
  if (around !== undefined) {
    return yield* refuse(
      "folder-in-project",
      isInside(folder, around.path) ? `${folder} is inside the project` : `The project is inside ${folder}`,
      "Open the chat in an empty folder of its own, outside of the project, and give `--project <path>`"
    )
  }
  if (tool === "codex") yield* refuseClosedSandbox(folder, sides)

  const { names, onlyRead, replaced } = yield* Effect.scoped(writeRegistration(its, { tool, id }))
  const missing: ReadonlyArray<Missing> = [
    ...yield* missingInFolder(folder, tool),
    ...(yield* Effect.forEach(sides, (side, at) => missingInProject(names[at]!, side, sides.length === 1))).flat(),
    ...onlyRead
  ]
  return { projects: names as ReadonlyArray<string>, chat: id, replaced, missing }
})
