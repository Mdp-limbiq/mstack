const lines = (all: ReadonlyArray<string>): string => all.map((one) => `- ${one}`).join("\n")

/** Lo que alguien empezó con git y dejó sin terminar. Mientras siga así, git no deja entrar nada. */
const unfinished = {
  merge: "En la carpeta del proyecto hay una unión de ramas (`git merge`) que alguien empezó y no terminó.",
  "cherry-pick": "En la carpeta del proyecto hay un `git cherry-pick` que alguien empezó y no terminó.",
  rebase: "En la carpeta del proyecto hay un `git rebase` que alguien empezó y no terminó.",
  conflict: "En la carpeta del proyecto hay conflictos de git que nadie resolvió.",
  lock: "Git tiene bloqueada la carpeta del proyecto. Puede haber un commit a medio escribir, o un comando de git que se cortó."
}

const merge = {
  /** Un cambio terminado no puede entrar por lo que alguien dejó a medias en la carpeta del proyecto. */
  inTheWay: ({ files, more, titles, unfinished: what }: {
    readonly files: ReadonlyArray<string>
    /** Los que no caben en la lista. */
    readonly more: number
    readonly titles: ReadonlyArray<string>
    /** Sin esto, son archivos con cambios sin guardar. */
    readonly unfinished: keyof typeof unfinished | undefined
  }): string =>
    `# ${what === undefined ? "Un trabajo terminado espera por archivos tuyos sin guardar" : "Un trabajo terminado espera por algo a medias en la carpeta del proyecto"}

Está listo y revisado:

${lines(titles)}

${
      what === undefined
        ? "No puede entrar, porque en la carpeta del proyecto hay cambios sin guardar en estos archivos:"
        : `No puede entrar todavía. ${unfinished[what]} Se ve en:`
    }

${lines(files)}${more > 0 ? `\n- y ${more} más` : ""}
${what === undefined ? "\nSi `git status` no muestra alguno, es porque a git se le dijo que no lo mirara: `git ls-files -v` sí lo muestra.\n" : ""}
${
      what === undefined
        ? "No se tocó ninguno. Di si los guardamos o si se descartan. Apenas estén resueltos, el trabajo entra solo."
        : what === "lock"
        ? "No se tocó nada. Si estás escribiendo un commit, termínalo. Si no hay ningún comando de git abierto, dilo y se quita el bloqueo. Después el trabajo entra solo."
        : "No se tocó nada. Di si lo terminamos o si se cancela. Apenas esté resuelto, el trabajo entra solo."
    }
`
}

export default merge

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly merge: typeof merge
  }
}
