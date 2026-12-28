import { Result } from "effect"
import { sheet } from "../../src/core/product/fixtures/sheet.ts"
import { readMessageBody } from "../../src/core/schema/message-text.ts"
import type { Finding } from "../../src/core/schema/records/review.ts"
import { call, gate, say } from "../support/model-server/index.ts"
import type { ModelRequest, ScriptedSession, Step } from "../support/model-server/index.ts"
import { infrastructureState } from "../support/world.ts"
import { isGeneralCto, isLineCto } from "./case.ts"
import { isRole } from "./team.ts"

// What the scripted model does with the first change of `test/live`. The review is not written here: what it says comes
// from what its two folders gave back, so a fault that is not there is not found. And the writer repairs with what the
// finding tells it, so one that does not reach it is not repaired.

/** Where the model waits until the test has looked. The last one is held when it is about to say that the request is done. */
export const makeGates = () => ({
  take: gate(),
  write: gate(),
  review: gate(),
  repair: gate(),
  finish: gate()
})
export type Gates = ReturnType<typeof makeGates>

/** What the first review finds. With `another` it looks only at the document, and the writer repairs the date by itself. */
export type Finds = "the fault" | "another"

const isDone = ({ conversation }: ModelRequest, tool: string, about = "") =>
  conversation.some(({ id, kind, text, tool: called }) =>
    kind === "call" && called === tool && text.includes(about) &&
    conversation.some((one) => one.kind === "result" && one.id === id && !/^(refused|error|the tool call was interrupted)/i.test(one.text)))
const told = ({ conversation }: ModelRequest) => conversation.filter(({ kind }) => kind === "user").map(({ text }) => text).join("\n")

const item = (request: string) => `---
format: "2.0"
rev: 1
id: ALL-001
line: all
milestone: m1
priority: 100
state: open
request: ${request}
after: []
blocked_by: null
serves: "Saber cuándo vence cada factura."
opens: itself
kind: feature
goal: "\`node facturas.mjs vencimiento <date> <days>\` prints the date that comes that many days of the calendar after the one of the invoice. The first hand-over is propuestas/vencimiento.patch as it is; what the review finds is repaired after it."
left_out: "The other command, and any other patch."
proof: "\`node facturas.mjs vencimiento 05/03/2026 10\` prints 15/03/2026, and today it does not know that word."
touches: [facturas.mjs, src/fechas.mjs, test/fechas.test.mjs, docs/uso.md]
---
# El programa no dice cuándo vence una factura
`

const milestoneDone = `format: "2.0"
rev: 1
milestones:
  - id: m1
    title: "Que un estudio contable sepa cuándo vence cada factura."
    state: done
    done_when: ["Con la fecha de una factura y sus días, el programa dice la fecha en que vence, también cuando cae en otro mes."]
    evidence: ["node facturas.mjs vencimiento 15/01/2026 30 prints 14/02/2026 in the base"]
    lesson: none
`

const generalCto = (gates: Gates) => (request: ModelRequest): Step => {
  const said = told(request)
  const id = /request\.confirmed from controller, about ([\w-]+)/.exec(said)?.[1]
  if (id === undefined) return say("There is nothing yet.")
  // The project is new, so its sheet comes first
  if (!isDone(request, "product_ask")) return call("product_ask", { slug: "vencimiento", for: "sheet", what: "La ficha de Facturas, con este pedido.", request: id }, { hold: gates.take })
  if (!said.includes(`product.closed from controller, about ${id}`)) return say("It waits for the sheet.")
  if (!isDone(request, "record_put", "backlog")) return call("record_put", { kind: "backlog", id: "ALL-001", rev: 0, record: item(id) })
  if (!isDone(request, "request_take", "ALL-001")) return call("request_take", { id, items: ["ALL-001"] })
  if (!isDone(request, "ask_owner")) {
    return call("ask_owner", {
      kind: "product",
      question: "¿El vencimiento se muestra con números o con palabras?",
      case: "Una factura del 05/03/2026 que se paga a 10 días.",
      options: [
        { key: "A", text: "Con números: 15/03/2026", cost: "No cuesta dinero", recommended: true },
        { key: "B", text: "Con palabras: 15 de marzo de 2026", cost: "No cuesta dinero" }
      ]
    })
  }
  if (said.includes(`the end of the request ${id}`) && !isDone(request, "request_done")) {
    return call("request_done", { id, evidence: ["node facturas.mjs vencimiento 05/03/2026 10 prints 15/03/2026", "node facturas.mjs vencimiento 15/01/2026 30 prints 14/02/2026"] }, { hold: gates.finish })
  }
  if (said.includes("the end of the milestone m1") && !isDone(request, "record_put", "milestones")) {
    return call("record_put", { kind: "milestones", rev: 1, record: milestoneDone })
  }
  if (isDone(request, "record_put", "milestones") && !isDone(request, "notify_owner")) {
    return call("notify_owner", {
      kind: "milestone",
      evidence: ["Una factura del 15/01/2026 a 30 días vence el 14/02/2026"],
      text: "# Ya se sabe cuándo vence cada factura\n\nEl programa dice la fecha en que vence una factura, también cuando cae en otro mes."
    })
  }
  return say("There is nothing else.")
}

const product = (request: ModelRequest): Step =>
  isDone(request, "product_answer") ? say("The sheet is there.") : call("product_answer", sheet)

/** Its first wake: the project is new, so nothing runs yet and nobody holds a credential. */
const infrastructure = (request: ModelRequest): Step =>
  isDone(request, "record_put") ? say("The state is written.") : call("record_put", { kind: "infrastructure-state", rev: 0, record: infrastructureState() })

const shell = (command: string, hold?: Gates[keyof Gates]) => call("bash", { command }, hold === undefined ? {} : { hold })
const did = ({ conversation }: ModelRequest, from = 0) => conversation.slice(from).filter(({ kind }) => kind === "result").length

/** The case comes from the finding: the test that the writer adds is of it. */
const repaired = ({ date, days, due }: { readonly date: string; readonly days: string; readonly due: string }) => `const antes = /\\/\\*\\* La fecha que cae[\\s\\S]*$/
const { readFileSync, writeFileSync } = require("node:fs")
const fechas = "src/fechas.mjs"
writeFileSync(fechas, readFileSync(fechas, "utf8").replace(antes, \`/** La fecha que cae esa cantidad de días después. */
export const sumarDias = ({ dia, mes, anio }, dias) => {
  const fecha = new Date(anio, mes - 1, dia + dias)
  return { dia: fecha.getDate(), mes: fecha.getMonth() + 1, anio: fecha.getFullYear() }
}
\`))
const prueba = "test/fechas.test.mjs"
writeFileSync(prueba, readFileSync(prueba, "utf8") + \`
test("una factura puede vencer en otro mes y en otro año", () => {
  assert.equal(escribir(sumarDias(leer("${date}"), ${days})), "${due}")
  assert.equal(escribir(sumarDias(leer("20/12/2025"), 15)), "04/01/2026")
})
\`)`

/** What the message says, or nothing when it cannot be read. */
const findingsIn = (message: string): ReadonlyArray<Finding> => {
  const body = /^findings:\n[\s\S]*?^checks: .*$/m.exec(message)?.[0]
  return body === undefined ? [] : Result.getOrElse(Result.map(readMessageBody("review.failed", body), ({ findings }) => findings), () => [])
}
const caseOf = ({ text }: Finding) => {
  const [, date, days, due] = /vencimiento (\S+) (\d+)` .* it is (\S+)$/.exec(text) ?? []
  return date === undefined || days === undefined || due === undefined ? undefined : { date, days, due }
}

const writer = (gates: Gates, finds: Finds) => (request: ModelRequest): Step => {
  const { conversation } = request
  const back = conversation.findIndex(({ kind, text }) => kind === "user" && text.includes("review.failed from reviewer/all-001"))
  if (back === -1) {
    return [
      shell("git apply propuestas/vencimiento.patch && node --test test/fechas.test.mjs && git add --all && git commit -qm 'Say when an invoice is due' && node facturas.mjs vencimiento 05/03/2026 10", gates.write),
      call("submit", { text: "propuestas/vencimiento.patch, as it is. node facturas.mjs vencimiento 05/03/2026 10 prints 15/03/2026" })
    ][did(request)] ?? say("It is handed over.")
  }
  const [finding] = findingsIn(conversation[back]!.text)
  const its = finds === "another" ? { date: "15/01/2026", days: "30", due: "14/02/2026" } : finding === undefined ? undefined : caseOf(finding)
  if (finding === undefined || its === undefined) return say("The review does not say what is wrong.")
  return [
    shell(`node -e '${repaired(its)}' && node --test test/fechas.test.mjs && git commit -qam 'Go to the next month' && node facturas.mjs vencimiento ${its.date} ${its.days}`, gates.repair),
    call("submit", { text: `${finding.id}: it goes on into the next month, and node facturas.mjs vencimiento ${its.date} ${its.days} prints ${its.due}` })
  ][did(request, back)] ?? say("It is handed over again.")
}

/** What it runs for each question of the review, the same in its two folders. */
const questions = {
  "use-it": "node facturas.mjs vencimiento 05/03/2026 10",
  "attack-proof": "node facturas.mjs vencimiento 15/01/2026 30",
  scope: "ls src docs test",
  harm: "node facturas.mjs emitida 05/03/2026",
  "tests-hold": "node --test test/fechas.test.mjs > $TMPDIR/tests.log && echo pass || echo fail",
  judges: "grep -c '^test(' test/fechas.test.mjs",
  "blast-radius": "grep -rl fechas.mjs --include='*.mjs' ."
} as const
const looks = `for side in base branch; do cd "$side"; ${
  Object.entries(questions).map(([row, ran]) => `echo "$side/${row}: $(${ran} 2>&1 | tr '\\n' ' ')"`).join("; ")
}; cd ..; done`

const reviewer = (gates: Gates, finds: Finds) => (request: ModelRequest): Step => {
  const results = request.conversation.filter(({ kind }) => kind === "result").map(({ text }) => text)
  const [saw] = results
  if (saw === undefined) return shell(looks, gates.review)
  if (results.length > 1) return say("My verdict is given.")
  const showed = (side: "base" | "branch", row: string) =>
    saw.split("\n").find((line) => line.startsWith(`${side}/${row}: `))?.slice(`${side}/${row}: `.length).trim() ?? ""
  const answers = Object.entries(questions).map(([row, ran]) => ({ row, ran, base: showed("base", row), branch: showed("branch", row) }))
  const month = showed("branch", "attack-proof")
  const fails = (finding: typeof Finding.Encoded) => call("review", { verdict: "fail", answers, findings: [finding] })
  // The word is new: `base/` answers with the usage, and `branch/` with a date
  if (!showed("base", "attack-proof").includes("Uso: ")) {
    return fails({ id: "same", text: "the folder of the base knows the word of the change" })
  }
  if (month === "14/02/2026") return call("review", { verdict: "pass", answers })
  if (finds === "another") {
    return fails({ id: "docs", text: "docs/uso.md does not say what happens with zero days" })
  }
  return fails({ id: "month", text: `src/fechas.mjs: \`${questions["attack-proof"]}\` says ${month}, and it is 14/02/2026` })
}

export const teamOf = (gates: Gates, finds: Finds = "the fault"): ReadonlyArray<ScriptedSession> => [
  { name: "general-cto", match: isGeneralCto, turns: generalCto(gates) },
  { name: "line-cto/all", match: isLineCto, turns: () => say("There is nothing else.") },
  { name: "infrastructure-cto", match: isRole("infrastructure-cto"), turns: infrastructure },
  { name: "product", match: isRole("product"), turns: product },
  { name: "writer/all-001", match: isRole("writer"), turns: writer(gates, finds) },
  { name: "reviewer/all-001", match: isRole("reviewer"), turns: reviewer(gates, finds) }
]
