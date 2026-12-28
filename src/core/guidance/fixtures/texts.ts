import { readFileSync } from "node:fs"

const guidance = new URL("../../../../guidance/", import.meta.url)
export const read = (path: string): string => readFileSync(new URL(path, guidance), "utf8")
export const bodyOf = (id: string) => read(`work/${id}.md`).split("---\n").slice(2).join("---\n").trim()
