/** Lo que dice el código que sale, tal como está. Vacío: se va el archivo entero. */
export interface LostShown {
  readonly thing: "data" | "access"
  readonly file: string
  readonly line: string
}

const lostTitles = { data: "Borra datos, o puede borrarlos", access: "Cambia quién puede entrar o hacer algo" } as const

/** Las líneas de cada archivo, juntas y sin tocar. */
const lostShown = (lost: ReadonlyArray<LostShown>): string =>
  (["data", "access"] as const).flatMap((thing) => {
    const its = lost.filter((one) => one.thing === thing)
    if (its.length === 0) return []
    const files = [...new Set(its.map(({ file }) => file))].map((file) => {
      const lines = its.filter((one) => one.file === file && one.line !== "").map(({ line }) => line.replaceAll(/^/gm, "    "))
      return `\`${file}\`${lines.length === 0 ? " (se quita el archivo entero)" : `\n\n${lines.join("\n")}`}`
    })
    return [`${lostTitles[thing]}:\n\n${files.join("\n\n")}`]
  }).join("\n\n")

const list = (lines: ReadonlyArray<string>, most: number): string =>
  [
    ...lines.slice(0, most).map((one) => `- ${one}`),
    ...(lines.length > most ? [`- Y ${lines.length - most} más.`] : [])
  ].join("\n")

export interface ReleaseShown {
  readonly environment: string
  /** Los títulos de lo que entró. Sin título: no viene de ningún pedido. */
  readonly changes: ReadonlyArray<string | undefined>
  readonly lost: ReadonlyArray<LostShown>
  readonly readApart: number
  readonly page: string | undefined
  /** Nunca salió nada a ese ambiente por aquí. */
  readonly isFirst: boolean
}

const releases = {
  /** Lo que se pierde va primero, entero, y después lo demás. */
  decision: ({ page, changes, environment, isFirst, lost, readApart }: ReleaseShown) => {
    const isDestructive = lost.length > 0
    const parts = [
      ...(isDestructive
        ? [
          `**Esta versión borra datos o cambia permisos, y eso no se deshace volviendo a la versión anterior.** Es lo primero que tienes que mirar:\n\n${lostShown(lost)}`
        ]
        : []),
      `${isDestructive ? "Además, lo que cambia" : "Lo que cambia"} ${isFirst ? `es todo lo que el equipo hizo hasta hoy, porque aún no salió ninguna versión a \`${environment}\`` : `desde la última vez que salió a \`${environment}\``}:\n\n${
        changes.length === 0 ? "- Nada que se vea." : list(changes.map((one) => one ?? "Arreglos internos y documentos del proyecto."), 30)
      }`,
      ...(readApart === 0 ? [] : [`${readApart === 1 ? "Un cambio entró" : `${readApart} cambios entraron`} sin pasar por la revisión de siempre. Los leyó el director técnico.`]),
      ...(isDestructive ? ["Si das tu aprobación, aceptas todos los cambios, incluidas las pérdidas."] : []),
      ...(page === undefined ? [] : [`En este proyecto la salida no se aprueba desde el chat. La apruebas tú, en esta página: ${page}`])
    ]
    const how = page === undefined ? "Esta versión de mstack no la envía" : "Lo haces en la página del proveedor"
    return {
      question: isDestructive ? `¿Apruebas para ${environment} una versión que borra datos o cambia permisos?` : `¿Apruebas la versión nueva para ${environment}?`,
      case: parts.join("\n\n"),
      yes: isDestructive ? `Apruebas todo, incluido lo que se pierde. ${how}` : `Apruebas la versión. ${how}`,
      no: "No la apruebas. Todo queda como está"
    }
  },
  free: "nada",
  /** En la línea de progreso, y al lado del nombre del ambiente. */
  states: {
    approved: (day: string) => `la aprobaste el ${day}. Esta versión de mstack no la envía`,
    running: "está saliendo",
    finished: "salió bien",
    failed: "falló"
  }
}
export default releases

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly releases: typeof releases
  }
}
