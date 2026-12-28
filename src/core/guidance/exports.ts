import { posix } from "node:path"

// The names of a file that others may use, line by line and with no compiler: 14-capabilities.md takes `git grep` too.

interface Language {
  readonly files: RegExp
  /** How it says that a name is for others. The first group is the name. */
  readonly forms: ReadonlyArray<RegExp>
}

const name = "([\\p{ID_Start}_$][\\p{ID_Continue}$]*)"
const modifiers = "(?:(?:public|protected|internal|open|abstract|final|sealed|static|override|virtual|async|data|partial|readonly|inline|suspend|const|lateinit|mutating|required|convenience)\\s+)*"

const javascript: Language = {
  files: /\.([cm]?[jt]sx?|vue|svelte|astro)$/,
  forms: [
    new RegExp(`\\bexport\\s+(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:const|let|var|function\\*?|class|interface|type|enum|namespace)\\s+${name}`, "u"),
    new RegExp(`\\bexport\\s+default\\s+(?!(?:async|function|class|abstract|new|await|interface)\\b)${name}\\s*;?\\s*$`, "u"),
    new RegExp(`\\bexport\\s*\\*\\s*as\\s+${name}`, "u"),
    new RegExp(`(?:^|[^.\\p{ID_Continue}])(?:module\\.)?exports\\.${name}\\s*=(?!=)`, "u"),
    new RegExp(`\\bmodule\\.exports\\s*=\\s*(?!(?:function|class|async|new|require)\\b)${name}\\s*;?\\s*$`, "u")
  ]
}

const languages: ReadonlyArray<Language> = [
  javascript,
  { files: /\.pyi?$/, forms: [/^(?:async\s+)?(?:def|class)\s+(\p{ID_Start}\p{ID_Continue}*)/u, /^(\p{Lu}[\p{Lu}\p{N}_]*)\s*(?::[^=]+)?=(?!=)/u] },
  { files: /\.go$/, forms: [/^(?:func(?:\s+\([^)]*\))?|type|var|const)\s+(\p{Lu}\p{ID_Continue}*)/u] },
  { files: /\.rs$/, forms: [/^\s*pub(?:\([^)]+\))?\s+(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*(?:fn|struct|enum|union|trait|type|const|static|mod)\s+(?:mut\s+)?([\p{ID_Start}_]\p{ID_Continue}*)/u] },
  { files: /\.swift$/, forms: [/^\s*(?:@\p{ID_Continue}+\s+)*(?:public|open)\s+(?:(?:static|class|final|override|mutating|nonisolated|private\(set\))\s+)*(?:func|class|struct|enum|protocol|actor|let|var|typealias)\s+([\p{ID_Start}_]\p{ID_Continue}*)/u] },
  {
    // What is not `private` is for others
    files: /\.kts?$/,
    forms: [new RegExp(`^\\s*${modifiers}(?:fun|val|var|class|interface|object|typealias|enum\\s+class|annotation\\s+class)\\s+(?:<[^>]*>\\s*)?(?:[\\p{ID_Continue}<>?]+\\.)?${name}`, "u")]
  },
  {
    files: /\.php$/,
    forms: [
      new RegExp(`^\\s*${modifiers}(?:function\\s+&?|class\\s+|interface\\s+|trait\\s+|enum\\s+|const\\s+)${name}`, "u"),
      /^\s*public\s+(?:static\s+|readonly\s+)*(?:[?\p{ID_Continue}|\\]+\s+)?\$(\p{ID_Continue}+)/u
    ]
  },
  { files: /\.rb$/, forms: [/^\s*(?:def\s+(?:self\.)?|class\s+|module\s+)([\p{ID_Start}_]\p{ID_Continue}*)/u] },
  {
    files: /\.(java|cs|scala|groovy)$/,
    forms: [
      new RegExp(`^\\s*${modifiers}(?:class|@?interface|enum|record|struct|trait|object)\\s+${name}`, "u"),
      // The type, and then the name: `public int total()`, `public static final int MOST = 3`, `public int Total { get; }`
      new RegExp(`^\\s*(?:public|protected|internal)\\s+(?!.*\\b(?:class|interface|enum|record|struct)\\s)(?:[\\p{ID_Continue}<>\\[\\],.?@]+\\s+)*?${name}\\s*(?:<[^>]*>\\s*)?(?:\\(|=|;|\\{\\s*(?:get|set|init)\\b|=>|$)`, "u"),
      new RegExp(`^\\s*${modifiers}def\\s+${name}`, "u")
    ]
  }
]
const every: ReadonlyArray<RegExp> = languages.flatMap(({ forms }) => forms)

const isJavascript = (file: string) => javascript.files.test(file)

const opens = /(?:\bexport\s*(?:type\s*|(?:const|let|var)\s*)?|(\bmodule\.exports)\s*=\s*)\{([^}]*)(\})?/
/** `total`, `total as sum` and `type Total`, one or several. */
const isListed = /^\s*(?:[\p{ID_Continue}$]+(?:\s+[\p{ID_Continue}$]+)*(?:\s*:\s*[^,{}]+)?\s*(?:,\s*|$))+$/u

/** `export { one, two }`, on one line or on several, of which a patch may have only the middle. */
const inLists = (lines: ReadonlyArray<string>, before: string | undefined): ReadonlyArray<string> => {
  /** In an `export` the name for others goes last, and in `module.exports` it goes first. */
  const namesOf = (inside: string, isModule: boolean) =>
    inside.split(",").flatMap((one) => (isModule ? /^\s*([\p{ID_Continue}$]+)/u : /([\p{ID_Continue}$]+)\s*$/u).exec(one)?.[1] ?? [])
  const starting = (line: string) => {
    const [found, module, inside = "", closes] = opens.exec(line) ?? []
    return found === undefined ? undefined : { isModule: module !== undefined, inside, isOpen: closes === undefined }
  }
  const above = starting(before ?? "")
  let list = above?.isOpen === true ? above : undefined
  return lines.map((line) => line.replace(/\/\/.*|\/\*.*?\*\//g, "")).flatMap((line) => {
    const one = starting(line)
    if (one !== undefined) {
      list = one.isOpen ? one : undefined
      return namesOf(one.inside, one.isModule)
    }
    if (list === undefined) return []
    const { isModule } = list
    const [inside = ""] = line.split("}")
    const isOf = inside.trim() === "" || isListed.test(inside)
    // After its end, or a line of code that is under it and that git gives the same place
    if (line.includes("}") || !isOf) list = undefined
    return isOf ? namesOf(inside, isModule) : []
  })
}

export interface Hunk {
  /** The line that opens the function, the class or the list where it is, as git finds it. */
  readonly place: string | undefined
  readonly lines: ReadonlyArray<string>
}

/** The names that a part of a patch changes for others. */
export const namesIn = (file: string, { lines, place }: Hunk): ReadonlyArray<string> => {
  const forms = languages.find(({ files }) => files.test(file))?.forms ?? every
  return [
    ...[...lines, ...(place === undefined ? [] : [place])].flatMap((line) => forms.flatMap((form) => form.exec(line)?.[1] ?? [])),
    ...(isJavascript(file) ? inLists(lines, place) : [])
  ]
}

/** What it exports has no name of its own, so whoever uses it names the file. */
export const exportsWhole = (file: string, { lines, place = "" }: Hunk): boolean =>
  isJavascript(file) && [...lines, place].some((line) => /\bexport\s+default\b|\bexport\s*\*|\bas\s+default\b|\bmodule\.exports\s*=(?!=)/.test(line))

/** How an `import` or a `require` ends that brings this file. A regular expression of `git grep -E`. */
export const importOf = (file: string): string => {
  const { dir, name: base } = posix.parse(file)
  const safe = (text: string) => text.replace(/[.+*?^${}()|[\]\\]/g, "\\$&")
  const own = `${safe(base)}(\\.[a-z]+)?`
  // `./db` is also `db/index.ts`. The one of the root of a package is imported as `.` or by the name of the package
  const all = base === "index" && dir !== "" ? `(${safe(posix.basename(dir))}(/${own})?|\\.\\.?/${own}|\\.\\.?/?)` : own
  return `['"]([^'"]*/)?${all}['"]`
}
