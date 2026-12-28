import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"

export default () => {
  const base = realpathSync("/tmp")
  const markers = [".git", "mstack.yaml", ".mstack/state", "controller.yaml"]
  for (let folder = base;; folder = dirname(folder)) {
    if (markers.some((marker) => existsSync(join(folder, marker)))) {
      throw new Error(`Cannot isolate Vitest temporaries: ${folder} is a Git, project or controller folder`)
    }
    if (dirname(folder) === folder) break
  }

  // Keep the prefix short for Unix sockets inside worker temporaries.
  const root = mkdtempSync(join(base, "ms-"))
  const templates = join(root, "templates")
  const remove = () => rmSync(root, { recursive: true, force: true })
  try {
    mkdirSync(templates, { mode: 0o700 })
  } catch (error) {
    remove()
    throw error
  }

  const before = { TMPDIR: process.env["TMPDIR"], MSTACK_TEST_TEMPLATES: process.env["MSTACK_TEST_TEMPLATES"] }
  process.env["TMPDIR"] = root
  process.env["MSTACK_TEST_TEMPLATES"] = templates
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    remove()
  }
}
