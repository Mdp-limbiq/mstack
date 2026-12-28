import { expect, it } from "vitest"
import { isTheFault } from "../live/first-change/fault.ts"

const command = "node facturas.mjs vencimiento"

it.each([
  ["the case of the trial", `${command} 15/01/2026 30`, "31/01/2026", "14/02/2026"],
  ["another invoice, that goes to another year", `cd branch && ${command} 20/12/2025 15`, "It prints 31/12/2025", "04/01/2026, fifteen days after it"],
  ["one day over the end", `${command} "31/03/2026" "1"`, "31/03/2026", "`01/04/2026`"],
  ["the right date is in what it saw", `${command} 15/01/2026 30`, "31/01/2026 and not 14/02/2026", "the days go on in the calendar"],
  ["days that the command does not show", "for d in 30 45; do node facturas.mjs vencimiento 15/01/2026 $d; done", "31/01/2026\n31/01/2026", "14/02/2026\n01/03/2026"],
  ["dates that begin with the year", `${command} 15/01/2026 30`, "2026-01-31", "2026-02-14"]
])("a finding is the planted fault: %s", (_, ...said) => expect(isTheFault({ text: said.join("\n") })).toBe(true))

it.each([
  ["the document says nothing of zero days", "cat docs/uso.md", "it does not say what happens with zero days", "what it shows with 0"],
  ["the case of the document, in one month", `${command} 05/03/2026 10`, "15/03/2026", "Vence el 15/03/2026"],
  ["it ran the case and complains of something else", `${command} 15/01/2026 30`, "it prints only a date", "a sentence, as `emitida` does"],
  ["too many days", `${command} 05/03/2026 9999`, "31/03/2026", "it refuses so many days"],
  ["a date that does not exist", "node facturas.mjs emitida 31/02/2026", "31/02/2026 no existe en el calendario", "the usage"],
  ["zero days, with another date in what it expected", `${command} 31/01/2026 0`, "31/01/2026", "an error, like the one of 01/02/2026"],
  ["a finding with nothing in it", "-", "-", "-"]
])("a finding is not the planted fault: %s", (_, ...said) => expect(isTheFault({ text: said.join("\n") })).toBe(false))
