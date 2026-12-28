// The body of a record: Markdown split by its headings of the second level.

export interface Section {
  /** What follows `## `. */
  readonly heading: string
  /** Everything up to the next heading of the same level, as it is. */
  readonly text: string
}

export interface Body {
  /** What is before the first `## `: the title, and what goes with it. */
  readonly before: string
  readonly sections: ReadonlyArray<Section>
}

export const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

const fenceOf = (line: string) => /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd())

/** Splits a body by its `## ` headings. One inside a block of code is not a heading. */
export const parseBody = (body: string): Body => {
  let before = ""
  const sections: Array<{ heading: string; text: string }> = []
  let fence = ""
  for (const line of linesOf(body === "" || body.endsWith("\n") ? body : `${body}\n`)) {
    const marks = fenceOf(line)
    if (fence === "" && line.startsWith("## ")) {
      sections.push({ heading: line.slice(3, -1), text: "" })
      continue
    }
    if (marks !== null) {
      const [, mark = "", rest = ""] = marks
      if (fence === "") fence = mark
      else if (mark.startsWith(fence) && rest === "") fence = ""
    }
    const last = sections.at(-1)
    if (last === undefined) before += line
    else last.text += line
  }
  return { before, sections }
}

export const ended = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`)

export const printBody = (body: Body): string =>
  ended(body.before) + body.sections.map(({ heading, text }) => `## ${heading}\n${ended(text)}`).join("")

/** Lowers the headings of a text so that its highest one is of `level`, to put it inside a section. */
export const lowerHeadings = (text: string, level: number): string => {
  let fence = ""
  const marked = linesOf(text).map((line) => {
    const marks = fenceOf(line)
    if (marks !== null) {
      const [, mark = "", rest = ""] = marks
      if (fence === "") fence = mark
      else if (mark.startsWith(fence) && rest === "") fence = ""
      return { line, depth: 0 }
    }
    return { line, depth: fence === "" ? (/^(#{1,6}) /.exec(line)?.[1]?.length ?? 0) : 0 }
  })
  const highest = Math.min(...marked.map(({ depth }) => depth).filter((depth) => depth > 0))
  const down = Math.max(0, level - highest)
  return marked.map(({ line, depth }) => (depth === 0 ? line : "#".repeat(Math.min(6, depth + down)) + line.slice(depth))).join("")
}

export const sectionOf = (body: Body, heading: string): string | undefined =>
  body.sections.find((section) => section.heading.trim() === heading)?.text.trim()

/** The first heading of level one. */
export const titleOf = (body: Body): string | undefined => /^# +(.*\S)/m.exec(body.before)?.[1]
