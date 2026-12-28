import { Effect } from "effect"
import { Git } from "../services/platform.ts"
import { dangerOf } from "../schema/records/mstack-yaml.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import { exportsWhole, importOf, namesIn } from "./exports.ts"
import type { Hunk } from "./exports.ts"

// What a patch touches, for the questions of its reviewer. It asks one question more rather than one less.

/** They decide what passes in every project, whatever `mstack.yaml` says. */
const alwaysJudges = ["CLAUDE.md", "AGENTS.md", "mstack.yaml"]

/** The paths of `mstack.yaml`: a file, a folder that ends in `/`, or a pattern with `*`. */
export const isUnder = (file: string, path: string): boolean => {
  if (path.includes("*")) {
    const pattern = path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("**", "\0").replaceAll("*", "[^/]*").replaceAll("\0", ".*")
    return new RegExp(`^${pattern}$`).test(file)
  }
  return file === path || file.startsWith(path.endsWith("/") ? path : `${path}/`)
}

/** Not what is written for people, nor the names and hashes of the packages that are installed. */
const isCode = (file: string): boolean =>
  !/\.(md|mdx|rst|adoc)$/i.test(file) && !/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|[\w-]+\.lock|go\.sum|Package\.resolved)$/.test(file)

const isJudge = (file: string, { judges = [] }: MstackYaml) =>
  alwaysJudges.includes(file.split("/").at(-1)!) || judges.some((path) => isUnder(file, path))

const seen = /\.(css|scss|sass|less|styl|html?|vue|svelte|astro|tsx|jsx|storyboard|xib|png|jpe?g|gif|svg|webp|avif|ico)$/i

/** What the names of the files say, before anybody reads the patch. */
export const factsOfFiles = (files: ReadonlyArray<string>, project: MstackYaml) => ({
  files,
  pictures: files.filter((file) => seen.test(file)),
  judges: files.filter((file) => isJudge(file, project)),
  danger: files.filter((file) => dangerOf(project).some((path) => isUnder(file, path)))
})

interface FilePatch {
  readonly file: string
  readonly hunks: ReadonlyArray<Hunk>
}

/** Each line that enters or goes, with no mark. */
const filePatches = (patch: string): ReadonlyArray<FilePatch> =>
  patch.split(/^diff --git /m).slice(1).map((one) => {
    const [head = "", ...hunks] = one.split(/^(?=@@ )/m)
    const lines = head.split("\n")
    const name = (mark: string) => lines.find((line) => line.startsWith(mark))?.slice(mark.length).replace(/\t$/, "")
    return {
      file: name("+++ b/") ?? name("--- a/") ?? /^a\/(.*) b\/\1$/.exec(lines[0]!)?.[1] ?? lines[0]!,
      hunks: hunks.map((hunk) => {
        const [first = "", ...changed] = hunk.split("\n")
        return { place: /^@@ .*? @@ (.*)$/.exec(first)?.[1], lines: changed.filter((line) => /^[+-]/.test(line)).map((line) => line.slice(1)) }
      })
    }
  })

/** The names that a patch changes for others, and the files that others name to use what has no name. */
export const changedForOthers = (patch: string): { readonly names: ReadonlyArray<string>; readonly modules: ReadonlyArray<string> } => {
  const patches = filePatches(patch).filter(({ file }) => isCode(file))
  return {
    names: [...new Set(patches.flatMap(({ file, hunks }) => hunks.flatMap((hunk) => namesIn(file, hunk))))],
    modules: patches.filter(({ file, hunks }) => hunks.some((hunk) => exportsWhole(file, hunk))).map(({ file }) => file)
  }
}

/** How many are looked for at once. */
const mostNames = 200

const filesWith = Effect.fnUntraced(function*(repo: string, commit: string, how: ReadonlyArray<string>, what: ReadonlyArray<string>) {
  if (what.length === 0) return []
  const git = yield* Git
  const found = yield* git.run(repo, ["grep", "-z", "-l", "-I", ...how, ...what.slice(0, mostNames).flatMap((one) => ["-e", one]), commit]).pipe(
    // With 1 it says that there is none
    Effect.catchTag("GitRefused", (refused) => refused.exitCode === 1 ? Effect.succeed("") : Effect.fail(refused))
  )
  return found.split("\0").filter((one) => one !== "").map((one) => one.slice(commit.length + 1))
})

/** Files outside of the patch that use what it changes. */
const callersOf = Effect.fnUntraced(function*(repo: string, commit: string, patch: string, files: ReadonlyArray<string>) {
  const { modules, names } = changedForOthers(patch)
  const own = new Set(files)
  const found = [
    ...yield* filesWith(repo, commit, ["-w", "-F"], names),
    ...yield* filesWith(repo, commit, ["-E"], modules.map(importOf))
  ]
  return [...new Set(found)].filter((file) => !own.has(file) && isCode(file)).toSorted()
})

/** All that the patch between two commits of the project says. */
export const factsOfPatch = Effect.fnUntraced(function*(
  repo: string,
  { commit, from }: { readonly from: string; readonly commit: string },
  project: MstackYaml
) {
  const git = yield* Git
  const files = (yield* git.changedFiles(repo, from, commit)).flatMap(({ from: before, path }) => before === undefined ? [path] : [path, before])
  const patch = yield* git.diff(repo, from, commit, { context: 0 })
  return {
    ...factsOfFiles(files, project),
    callers: yield* callersOf(repo, commit, patch, files)
  }
})
