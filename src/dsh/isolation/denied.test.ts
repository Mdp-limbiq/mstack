import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterAll, beforeAll } from "vitest"
import { logLines } from "../../core/capabilities/log.ts"
import { layerSystem } from "../../platform/layer.ts"
import { heldPlaces, secretPlaces, whyNotRead, whyNotSearch } from "./denied.ts"
import { isolationRows } from "./rows.ts"
import { searchCommand } from "./sandbox.ts"

let root = ""
let env: { readonly HOME: string; readonly DSH_HOME: string } = { HOME: "", DSH_HOME: "" }
const put = (path: string, content = "MADE-UP\n") => {
  const file = join(root, path)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, content)
  return file
}
const read = (path: string) => whyNotRead(path, secretPlaces(env))
const search = (path: string) => whyNotSearch(path, secretPlaces(env))
/** A link in the home, and where it leads, as it is written in it. */
const link = (name: string, to: string) => {
  const path = join(env.HOME, name)
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(to, path)
  return path
}
/** Only where the system takes both names for the same file. */
const sameFile = (a: string, b: string) => {
  try {
    return realpathSync.native(a) === realpathSync.native(b)
  } catch {
    return false
  }
}

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "mstack denied ")))
  env = { HOME: join(root, "home"), DSH_HOME: join(root, "host") }
  for (const path of ["home/.ssh/id", "home/.netrc", "home/.docker/config.json", "home/work/a.txt", "host/.credentials.yaml"]) {
    put(path)
  }
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("what is closed", () => {
  it("is all that the spec names", () => {
    const of = (path: string) => join(root, path)
    put("home/.mstack/projects.yaml", `format: "2.0"\nprojects:\n  - { name: one, path: ${JSON.stringify(of("one"))} }\n`)
    expect(secretPlaces(env)).toEqual([
      ...[".mstack/credentials", ".mstack/keys", ".ssh", ".aws", ".gnupg", ".config/gh", ".config/gcloud", ".azure", ".kube", ".codex", ".claude", "Library/Keychains",
        "Library/Safari", "Library/Cookies", "Library/Application Support/Google/Chrome", "Library/Application Support/BraveSoftware",
        "Library/Application Support/Microsoft Edge", "Library/Application Support/Arc", "Library/Application Support/Firefox",
        ".config/google-chrome", ".mozilla"]
        .map((path) => ({ path: of(join("home", path)), kind: "folder" })),
      ...["home/.netrc", "home/.npmrc", "home/.docker/config.json", "home/.git-credentials", "home/.config/git/credentials", "home/.claude.json",
        "home/.pypirc", "home/.cargo/credentials.toml", "home/.dsh/.credentials.yaml", "host/.credentials.yaml"]
        .map((path) => ({ path: of(path), kind: "file" })),
      { path: of("one/.mstack/host/.credentials.yaml"), kind: "file" },
      ...["home/.dsh", "host", "one/.mstack/host"].flatMap((dsh) => ["sessions", "storages"].map((name) => ({ path: of(join(dsh, name)), kind: "folder" })))
    ])
  })

  it("is also each file of tokens that the inventories of the projects name, with what is written beside it", () => {
    const list = put("home/.mstack/closed.yaml", `format: "2.0"\nfiles: [~/.config/cloud/token, /etc/hosts, 3]\n`)
    const token = put("home/.config/cloud/token")
    expect(secretPlaces(env).filter(({ path }) => path.includes("/cloud/"))).toEqual([{ path: token, kind: "file" }])
    expect(read(token)).toBeDefined()
    expect(read(put("home/.config/cloud/token.tmp"))).toBeDefined()
    expect(read(put("home/.config/cloud/settings"))).toBeUndefined()
    expect(search(join(env.HOME, ".config/cloud"))).toBeDefined()
    expect(read("/etc/hosts")).toBeUndefined()
    rmSync(list)
    expect(read(token)).toBeUndefined()
  })

  it.each(["projects", "closed"])("is not guessed when the list %s.yaml cannot be read", (name) => {
    const file = put(`other home ${name}/.mstack/${name}.yaml`, `${name}: [`)
    expect(() => secretPlaces({ HOME: join(file, "../..") })).toThrow()
  })

  it("is made again when twenty times what it took have passed", () => {
    let [clock, made] = [0, 0]
    const places = heldPlaces(() => {
      clock += 10
      return [{ path: `/${++made}`, kind: "folder" }]
    }, () => clock)
    const at = (time: number) => {
      clock = time
      return places()[0]?.path
    }
    expect([at(0), at(209), at(210), at(300)]).toEqual(["/1", "/1", "/2", "/2"])
  })

  it("follows a place that the owner keeps somewhere else", () => {
    put("elsewhere/key")
    symlinkSync(join(root, "elsewhere"), join(env.HOME, ".aws"))
    expect(read(join(root, "elsewhere", "key"))).toBeDefined()
    rmSync(join(env.HOME, ".aws"))
    expect(read(join(root, "elsewhere", "key"))).toBeUndefined()
  })

  it("is also the new file that somebody writes beside a place that is a link", () => {
    put("elsewhere/docker.json")
    rmSync(join(env.HOME, ".docker/config.json"))
    link(".docker/config.json", join(root, "elsewhere/docker.json"))
    expect(read(put("home/.docker/config.json.tmp"))).toBeDefined()
    expect(read(join(root, "elsewhere/docker.json"))).toBeDefined()
    rmSync(join(env.HOME, ".docker/config.json"))
    // What was left there is a secret when the file itself is gone, too
    expect(search(join(env.HOME, ".docker"))).toBeDefined()
    put("home/.docker/config.json")
  })

  it("is also what is made later, and the new file that somebody writes beside", () => {
    expect(read(put("home/.gnupg/later"))).toBeDefined()
    expect(read(put("host/.credentials.yaml.0a1b2c.tmp"))).toBeDefined()
    expect(read(put("home/.docker/config.json123456"))).toBeDefined()
    expect(read(put("home/.docker/daemon.json"))).toBeUndefined()
    expect(read(put("home/work/.netrc"))).toBeUndefined()
    expect(read(put("home/.ssh-notes/a"))).toBeUndefined()
  })
})

describe("a path", () => {
  it("is looked at where it leads, and not as it is written", () => {
    const id = join(env.HOME, ".ssh/id")
    mkdirSync(join(env.HOME, ".ssh/below"))
    symlinkSync(join(env.HOME, ".ssh/below"), join(env.HOME, "work/link"))
    expect(read(id)).toBeDefined()
    expect(read(`${env.HOME}/work/../.ssh/id`)).toBeDefined()
    expect(read(`${env.HOME}/work/link/../id`)).toBeDefined()
    const other = join(root, "HOME/.SSH/ID")
    if (sameFile(other, id)) expect(read(other)).toBeDefined()
    expect(read(join(env.HOME, "work/a.txt"))).toBeUndefined()
    expect(read(join(env.HOME, ".ssh/nothing"))).toBeUndefined()
  })

  it("of another process is closed, and so are all of them for a search", () => {
    for (const path of ["/proc/self/environ", "/proc/1/environ", "/proc/42/task/42/environ", "/proc/42/mem", "/x/../proc/1/environ"]) {
      expect(read(path), path).toBeDefined()
    }
    expect(search("/proc")).toBeDefined()
    expect(read("/proc/meminfo")).toBeUndefined()
  })

  it("with a hard link that was there before is not known. Nobody but the owner can make one", () => {
    linkSync(join(env.HOME, ".ssh/id"), join(env.HOME, "work/hard"))
    expect(read(join(env.HOME, "work/hard"))).toBeUndefined()
  })
})

describe("a link inside a closed folder", () => {
  /** Closed by the name in the closed folder and by its own name, to who reads and to who searches in it or above it. */
  const isClosed = (...paths: ReadonlyArray<string>) => {
    for (const path of paths) {
      expect(read(path), path).toBeDefined()
      expect(search(path), path).toBeDefined()
      expect(search(dirname(path)), dirname(path)).toBeDefined()
    }
  }

  it("does not open what it leads to, as who keeps the settings in one folder has them", () => {
    isClosed(link(".config/gh/hosts.yml", "../../dot/gh/hosts.yml"), put("home/dot/gh/hosts.yml"))
    isClosed(link(".codex/auth.json", put("home/dot/auth.json")), join(env.HOME, "dot/auth.json"))
    expect(read(put("home/dot/auth.json.notes"))).toBeUndefined()
    expect(read(put("home/dot/vimrc"))).toBeUndefined()
  })

  it("is seen in the middle of the way too, and by another case", () => {
    put("home/dot/deep/key")
    link(".gnupg/one", join(env.HOME, "dot/two"))
    link("dot/two", "deep/key")
    const from = link("work/three", "../.gnupg/one")
    // The folder of this one is not closed: a search does not follow the links that it finds
    expect(read(from)).toBeDefined()
    expect(search(from)).toBeDefined()
    isClosed(join(env.HOME, "dot/two"), join(env.HOME, "dot/deep/key"), `${env.HOME}/work/../.gnupg/one`)
    const other = join(root, "HOME/.GNUPG/ONE")
    if (sameFile(other, from)) isClosed(other)
  })

  it("closes a whole folder, and where the links of that one lead", () => {
    put("home/dot/keys/a")
    link("dot/keys/b", put("home/vault/b"))
    isClosed(join(link(".claude/more", "../dot/keys"), "a"), join(env.HOME, "dot/keys/a"), join(env.HOME, "dot/keys/b"), join(env.HOME, "vault/b"))
    expect(read(put("home/vault/c"))).toBeUndefined()
  })

  it("is found when the owner makes it later, and forgotten when it is gone", () => {
    const later = put("home/later/key")
    expect(read(later)).toBeUndefined()
    const path = link(".ssh/later", later)
    isClosed(path, later)
    rmSync(path)
    expect(read(later)).toBeUndefined()
  })

  it("is seen beside a closed file", () => {
    isClosed(link(".netrc.old", put("home/dot/netrc")), join(env.HOME, "dot/netrc"))
  })

  it("does not close what a role needs, and is closed itself", () => {
    const python = join(env.HOME, "tools/python")
    mkdirSync(dirname(python))
    copyFileSync("/bin/sh", python)
    for (const [name, to] of [["python", python], ["home", env.HOME], ["system", "/etc/hosts"], ["host", root], ["nowhere", "/nothing"]] as const) {
      const path = link(`.claude/venv/${name}`, to)
      if (name !== "nowhere") expect(read(path), name).toBeDefined()
      expect(read(to), name).toBeUndefined()
      expect(readlinkSync(path)).toBe(to)
    }
    expect(read(join(env.HOME, "work/a.txt"))).toBeUndefined()
  })
})

it("a place that nobody can look at is as one that is not there", () => {
  const circle = join(env.HOME, ".gnupg")
  rmSync(circle, { recursive: true, force: true })
  link(".gnupg", ".gnupg")
  mkdirSync(join(env.HOME, "Library/Keychains"), { recursive: true })
  chmodSync(join(env.HOME, "Library"), 0)
  try {
    expect(search(join(env.HOME, "work"))).toBeUndefined()
    expect(search(env.HOME)).toBeDefined()
    expect(read(join(env.HOME, ".ssh/id"))).toBeDefined()
    expect(searchCommand(["rg"], secretPlaces(env), "linux")).toContain(join(env.HOME, ".ssh"))
  } finally {
    chmodSync(join(env.HOME, "Library"), 0o700)
    rmSync(circle)
  }
})

describe("the log of a session", () => {
  const closed = "it is closed to the roles"
  /** A project of the list, with the log that its dsh wrote of the session of a role and what it keeps of it. */
  const project = () => {
    const folder = join(root, "logged")
    put("home/.mstack/projects.yaml", `format: "2.0"\nprojects:\n  - { name: logged, path: ${JSON.stringify(folder)} }\n`)
    const session = dirname(put("logged/.mstack/host/sessions/the work of a writer/a-session/session.v4.jsonl", "what the writer read\nwhat it answered\n"))
    return { folder, session, kept: put("logged/.mstack/host/storages/session_projcache/sessions/a-session.json") }
  }

  it("of another role is refused to a role that reads it or searches it, in each dsh of the computer", () => {
    const { folder, kept, session } = project()
    const own = dirname(put("host/sessions/work/b-session/session.v4.jsonl.zstd"))
    const ofTheOwner = dirname(put("home/.dsh/sessions/work/c-session/session.v4.jsonl.zstd"))
    for (const log of [session, own, ofTheOwner]) {
      expect(read(join(log, readdirSync(log)[0]!)), log).toBe(closed)
      // The folder of the session, the one of its work and the one of all of them
      for (const above of [log, dirname(log), dirname(dirname(log))]) expect([read(above), search(above)], above).toEqual([closed, closed])
    }
    expect([read(kept), search(dirname(kept)), search(join(folder, ".mstack/host/storages"))]).toEqual([closed, closed, closed])
    // From above nothing is read, and a search would reach them
    for (const above of [join(folder, ".mstack/host"), join(folder, ".mstack"), folder]) {
      expect(read(above), above).toBeUndefined()
      expect(search(above), above).toContain("something inside it is closed to the roles")
    }
    // What a role works in is beside it, and stays open
    const work = put("logged/.mstack/workspaces/dates/src/dates.txt")
    expect([read(work), search(dirname(work)), search(join(folder, ".mstack/workspaces"))]).toEqual([undefined, undefined, undefined])
  })

  it("is closed by another name, and to the shell and the search of dsh", () => {
    const { session } = project()
    const log = join(session, "session.v4.jsonl")
    expect(read(link("a-log", log))).toBe(closed)
    expect(read(link("all-logs", dirname(dirname(session))))).toBe(closed)
    expect(read(join(env.HOME, "all-logs", "the work of a writer", "a-session", "session.v4.jsonl"))).toBe(closed)
    const [, , profile] = searchCommand(["rg", "x"], secretPlaces(env), "darwin")
    expect(profile).toContain(`(subpath "${dirname(dirname(session))}")`)
    expect(profile).toContain(`(subpath "${join(root, "logged/.mstack/host/storages")}")`)
    for (const name of ["a-log", "all-logs"]) rmSync(join(env.HOME, name))
  })

  it("is read by the owner, whose programs have no sandbox", async () => {
    const { session } = project()
    expect(read(join(session, "session.v4.jsonl"))).toBe(closed)
    // What `mstack session show`, the digest and the cleanup read it with
    expect(await Effect.runPromise(logLines(session).pipe(Effect.provide(layerSystem)))).toEqual(["what the writer read", "what it answered", ""])
  })
})

describe("a search", () => {
  it("is refused inside a place, and in any folder that has one", () => {
    for (const path of [join(env.HOME, ".ssh"), join(env.HOME, ".docker"), env.HOME, root, "/", `${env.HOME}/work/..`]) {
      expect(search(path), path).toBeDefined()
    }
    expect(search(join(env.HOME, "work"))).toBeUndefined()
    expect(search(join(root, "nothing"))).toBeUndefined()
  })

  it.runIf(process.platform === "darwin")("is refused from the other names that a Mac gives to the disk", () => {
    for (const path of ["/System", "/System/Volumes", "/System/Volumes/Data", `/System/Volumes/Data${root}`, `/.nofollow${root}`]) {
      expect(search(path), path).toBeDefined()
    }
    expect(search("/System/Library/Fonts")).toBeUndefined()
  })
})

it("the rows put the four in the place of the ones of dsh", () => {
  expect(isolationRows("/dist/dsh/isolation")).toEqual([
    { id: "sandbox", disabled: true },
    { id: "fs-sandbox", disabled: true },
    { id: "subprocess", disabled: true },
    {
      insert: [
        { id: "mstack-sandbox", name: "/dist/dsh/isolation/sandbox.mjs" },
        { id: "mstack-files", name: "/dist/dsh/isolation/files.mjs" },
        { id: "mstack-programs", name: "/dist/dsh/isolation/programs.mjs" },
        { id: "mstack-search", name: "/dist/dsh/isolation/search.mjs" }
      ]
    }
  ])
})
