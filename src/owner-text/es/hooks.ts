/** Lo que los hooks del chat ponen en la conversación y el dueño puede leer. Lo que espera viene ya escrito de la bandeja. */
const hooks = {
  more: (count: number): string => count === 1 ? "Hay una cosa más que espera." : `Hay ${count} cosas más que esperan.`,
  notRead: "Ahora no se puede leer qué espera por ti ni cómo va el trabajo.",
  /** Los otros proyectos del chat sí se leyeron. */
  notReadIn: (project: string): string => `Ahora no se puede leer qué espera por ti ni cómo va el trabajo en ${project}.`
}
export default hooks

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly hooks: typeof hooks
  }
}
