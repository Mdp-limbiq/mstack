import assert from "node:assert/strict"
import { test } from "node:test"
import { conPalabras, leer } from "../src/fechas.mjs"

test("lee una fecha y la dice con palabras", () => {
  assert.equal(conPalabras(leer("05/03/2026")), "5 de marzo de 2026")
})

test("no acepta una fecha que no existe", () => {
  assert.throws(() => leer("30/02/2026"), /no existe/)
  assert.throws(() => leer("2026-03-05"), /dd\/mm\/aaaa/)
})
