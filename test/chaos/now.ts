import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseYaml } from "../../src/core/schema/codec.ts"
import type { Milestones } from "../../src/core/schema/records/milestones.ts"
import type { BacklogItem } from "../../src/core/schema/records/backlog.ts"
import type { Request } from "../../src/core/schema/records/request.ts"

// What the project has now, read by who only looks: the records of the branch, and the rows of the store.

export type Row = Readonly<Record<string, any>>
type Read<A> = A & { readonly text: string }

/** A blob never changes, so each one is read once. */
const blobs = new Map<string, string>()

const readBlobs = (project: string, ids: ReadonlyArray<string>) => {
  const missing = ids.filter((id) => !blobs.has(id))
  if (missing.length === 0) return
  const all = execFileSync("git", ["-C", project, "cat-file", "--batch"], { input: `${missing.join("\n")}\n`, maxBuffer: 100_000_000 })
  let at = 0
  for (const id of missing) {
    const end = all.indexOf(10, at)
    const size = Number(all.subarray(at, end).toString().split(" ")[2])
    blobs.set(id, all.subarray(end + 1, end + 1 + size).toString())
    at = end + 1 + size + 1
  }
}

const headerOf = <A>(text: string): Read<A> => {
  const parts = text.startsWith("---\n") ? text.slice(4).split("\n---\n") : [text]
  const read = parseYaml(parts[0]!)
  if (read._tag === "Failure") throw new Error(`a record cannot be read: ${text}`)
  return { ...read.success as A, text }
}

export const readRecords = (project: string) => {
  const files = execFileSync("git", ["-C", project, "ls-tree", "-r", "mstack/records"], { encoding: "utf8" }).trim().split("\n").map((line) => {
    const [info, path] = line.split("\t")
    return { path: path!, id: info!.split(" ")[2]! }
  }).filter(({ path }) => /^(requests|backlog|changes)\/|^milestones\.yaml$/.test(path))
  readBlobs(project, files.map(({ id }) => id))
  const inside = <A>(folder: string) =>
    new Map(files.filter(({ path }) => path.startsWith(`${folder}/`)).map(({ id, path }) =>
      [path.slice(folder.length + 1).replace(/\.\w+$/, ""), headerOf<A>(blobs.get(id)!)] as const))
  return {
    requests: inside<typeof Request.Encoded>("requests"),
    items: inside<typeof BacklogItem.Encoded>("backlog"),
    changes: inside<Row>("changes"),
    milestones: headerOf<typeof Milestones.Encoded>(blobs.get(files.find(({ path }) => path === "milestones.yaml")!.id)!)
  }
}
export type RecordsNow = ReturnType<typeof readRecords>

/** The text of one record, or undefined when it is not there. */
export const recordNow = (project: string, path: string) => {
  if (execFileSync("git", ["-C", project, "ls-tree", "mstack/records", path], { encoding: "utf8" }) === "") return undefined
  return execFileSync("git", ["-C", project, "show", `mstack/records:${path}`], { encoding: "utf8" })
}

export const query = (project: string, sql: string, ...values: ReadonlyArray<string>): ReadonlyArray<Row> => {
  const db = new DatabaseSync(join(project, ".mstack", "state", "state.db"), { readOnly: true, timeout: 10_000 })
  try {
    return db.prepare(sql).all(...values)
  } finally {
    db.close()
  }
}
