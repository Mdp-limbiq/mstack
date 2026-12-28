import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { findPlace } from "../../core/program/find-place.ts"
import { printYaml } from "../../core/schema/codec.ts"

export interface Registered {
  readonly tool: "claude" | "codex"
  readonly id: string
}

const at = "2026-12-23T09:00:00.000Z"

/** The computer of an owner: a home, projects, and the folder of a controller for each one. Its path has a space. */
export const makeOwner = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mstack owner ")))
  const home = join(root, "home")
  const projects: Array<{ name: string; path: string; host: string | null; controller: string | null }> = []
  const write = (path: string, content: string) => {
    mkdirSync(join(path, ".."), { recursive: true })
    // Who reads at that moment sees the old one or the new one, as with the programs
    writeFileSync(`${path}.new`, content)
    renameSync(`${path}.new`, path)
  }
  const saveProjects = () => write(join(home, ".mstack", "projects.yaml"), printYaml({ format: "2.0", projects }))
  const register = (folder: string, chat: Registered | null, what: object) =>
    write(join(folder, "controller.yaml"), printYaml({ format: "2.0", ...what, chat: chat === null ? null : { ...chat, registered_at: at } }))

  return {
    root,
    home,
    remove: () => rmSync(root, { recursive: true, force: true }),
    /** A project and its controller, whose folder it gives. */
    project: (name: string, chat: Registered | null, host: string | null = null) => {
      const path = join(root, name)
      const controller = join(root, `${name} controller`)
      if (host === null) write(join(path, ".mstack", "records", "project.yaml"), printYaml({ owner_language: "es" }))
      projects.push({ name, path, host, controller })
      saveProjects()
      register(controller, chat, { project: path, host })
      return controller
    },
    /** Several projects in one chat. */
    portfolio: (names: ReadonlyArray<string>, chat: Registered) => {
      const controller = join(root, "portfolio")
      for (const name of names) projects.push({ name, path: join(root, name), host: null, controller })
      saveProjects()
      register(controller, chat, { projects: names })
      return controller
    },
    /** A project of a portfolio gets a controller of its own. */
    giveTo: (name: string, controller: string) => {
      projects.find((one) => one.name === name)!.controller = controller
      saveProjects()
    },
    /** Another chat takes the place of the one that was there. */
    register: (controller: string, chat: Registered) => {
      const { host, path } = projects.find((one) => one.controller === controller)!
      register(controller, chat, { project: path, host })
    },
    forget: (name: string) => {
      projects.splice(projects.findIndex((one) => one.name === name), 1)
      saveProjects()
    },
    write,
    /** `project` is what `--project` says. */
    place: (folder: string, project?: string) => Effect.runSync(findPlace({ folder, project, env: { HOME: home } }))
  }
}
export type Owner = ReturnType<typeof makeOwner>
