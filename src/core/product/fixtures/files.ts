import { printYaml } from "../../schema/codec.ts"
import { asked, answered } from "../../schema/records/product-ask.ts"

// The records of the product role, as a test writes them: the sheet that the owner closed, what was asked and the rounds.

type Header = Readonly<Record<string, unknown>>
type Files = Readonly<Record<string, string>>

const base = "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d"
const page = (header: Header, sections: ReadonlyArray<readonly [heading: string, text: string]>) =>
  `---\n${printYaml({ format: "2.0", rev: 1, ...header })}---\n\n${sections.map(([heading, text]) => `## ${heading}\n\n${text}\n`).join("\n")}`

const users = [{ who: "Ana", kind: "person", owner: true, job: "saber qué cocinar cada noche y qué comprar, sin pensarlo cada día" }]

export const sheetFile = (header: Header = {}): Files => ({
  "product.md": page({
    state: "closed",
    ask: "2026-12-20-cenas",
    round: 1,
    closed: { at: "2026-12-20T15:00:00.000Z", words: "Sí, así", round: 1 },
    doubts: [],
    users,
    appetite: "Una etapa hasta que Ana pruebe el prototipo",
    places: [{ place: "Menú", area: null, does: "Ver qué cocina cada noche para 6 personas", needs: "Recetas con ingredientes y cantidades", from: "source-looked" }],
    risks: ["feasibility", "usability", "value", "viability"],
    ideas: [],
    start: "data",
    areas: [],
    ...header
  }, [["El mapa", "El menú lleva a la lista de compras. Las cantidades vienen de cada receta."], ["Hacia dónde va", "Ninguna."]])
})

export const askFile = (id: string, what: string, header: Header = {}, answer = ""): Files => ({
  [`product/asks/${id}.md`]: page({
    for: "question",
    state: "asked",
    asked_by: "general-cto",
    commit: base,
    requests: [],
    milestone: null,
    closed: null,
    ...header
  }, [[asked, what], [answered, answer]])
})

export const roundFile = (number: number, words: string, header: Header = {}, changes = ""): Files => ({
  [`product/rounds/${number}.md`]: page({
    ask: "2026-12-23-cenas",
    by: "owner",
    request: null,
    at: "2026-12-23T10:00:00.000Z",
    state: "sent",
    understood: null,
    start: null,
    ...header
  }, [["Palabras", words], ["Cambios", changes]])
})
