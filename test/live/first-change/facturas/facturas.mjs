import { conPalabras, leer } from "./src/fechas.mjs"

const usos = {
  emitida: "emitida <dd/mm/aaaa>"
}

const correr = ([orden, fecha]) => {
  if (orden === "emitida") return `Factura emitida el ${conPalabras(leer(fecha))}`
  throw new Error(`Uso: node facturas.mjs ${Object.values(usos).join(" | ")}`)
}

try {
  console.log(correr(process.argv.slice(2)))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
