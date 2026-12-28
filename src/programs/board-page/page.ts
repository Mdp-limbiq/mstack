import { localDay, localHour } from "../../core/owner/local-time.ts"
import type { BoardFacts } from "./ask.ts"
import { Html, html } from "./html.ts"
import { sectionsOf } from "./sections.ts"
import type { Group, Reader, Row, Section } from "./sections.ts"

// One file that opens alone: it asks for nothing from outside, and the browser lets it do nothing.

const style = new Html(`
:root { color-scheme: light dark; --back: #f7f7f5; --card: #ffffff; --text: #1d1d1b; --soft: #5c5c57; --line: #deded9; --you: #8a4b00; --stop: #a12a1e; }
@media (prefers-color-scheme: dark) {
  :root { --back: #161615; --card: #20201f; --text: #ececea; --soft: #a8a8a2; --line: #383836; --you: #f0b265; --stop: #ff9d8f; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--back); color: var(--text); font: 16px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
main { max-width: 46rem; margin: 0 auto; padding: 1.25rem 1rem 3rem; }
h1 { margin: 0; font-size: 1.4rem; line-height: 1.25; }
h2 { margin: 2rem 0 .5rem; font-size: 1.1rem; }
h3 { margin: 1rem 0 .4rem; color: var(--soft); font-size: .9rem; font-weight: 600; }
p { margin: .25rem 0; }
.soft, .none { color: var(--soft); }
.progress { margin-top: .75rem; }
ul { margin: 0; padding: 0; list-style: none; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
li { padding: .7rem .85rem; }
li + li { border-top: 1px solid var(--line); }
.title { font-weight: 600; }
.says { color: var(--soft); }
.detail { margin-top: .5rem; white-space: pre-wrap; }
.waits h2 { color: var(--you); }
.stopped h2 { color: var(--stop); }
details { margin-top: .5rem; }
summary { padding: .4rem 0; color: var(--soft); cursor: pointer; }
`)

/** The rest is there, closed. */
const mostRows = 8

const rowOf = ({ detail, of, says, title }: Row): Html =>
  html`<li${of === undefined ? undefined : html` data-line="${of}"`}><p class="title">${title}</p>${
    says === "" ? undefined : html`<p class="says">${says}</p>`
  }${detail === undefined || detail === "" ? undefined : html`<p class="detail">${detail}</p>`}</li>
`

const groupOf = ({ rows, title }: Group, { text }: Reader): Html => {
  if (rows.length === 0) return html``
  const rest = rows.slice(mostRows)
  return html`${title === undefined ? undefined : html`<h3>${title}</h3>`}<ul>
${rows.slice(0, mostRows).map(rowOf)}</ul>
${rest.length === 0 ? undefined : html`<details><summary>${text.others(rest.length)}</summary><ul>
${rest.map(rowOf)}</ul></details>
`}`
}

const sectionOf = ({ groups, name }: Section, reader: Reader, after?: string): Html => {
  const { none, title } = reader.text.sections[name]
  const isEmpty = groups.every(({ rows }) => rows.length === 0)
  if (isEmpty && none === "") return html``
  return html`<section class="${name}"><h2>${title}</h2>
${isEmpty ? html`<p class="none">${none}</p>` : groups.map((group) => groupOf(group, reader))}${
    after === undefined ? undefined : html`<p class="soft">${after}</p>`
  }</section>
`
}

export const pageOf = (facts: BoardFacts, reader: Reader, language: string): string => {
  const { now, progress, text, zone } = reader
  const { more, sections } = sectionsOf(facts, reader)
  const title = text.title(facts.project)
  return html`<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta http-equiv="refresh" content="60">
<title>${title}</title>
<style>${style}</style>
</head>
<body>
<main>
<header>
<h1>${title}</h1>
<p class="soft">${text.written(progress.hour(localHour(now, zone), localDay(now, zone)))} ${text.readOnly}</p>
<p class="progress">${facts.progress}</p>
</header>
${sections.map((one) => sectionOf(one, reader, one.name === "waits" && more > 0 ? `${text.moreDecisions(more)}.` : undefined))}</main>
</body>
</html>
`.text
}
