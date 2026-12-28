const architectures = {
  question: (name: string, revision: string) => `¿Cierras la arquitectura ${name} como está? (versión ${revision})`,
  options: [{ key: "A", text: "Sí, cerrarla como está" }, { key: "B", text: "No, hay que corregirla" }]
}

export default architectures

declare module "../../core/services/owner-text.ts" {
  interface OwnerTexts {
    readonly architectures: typeof architectures
  }
}
