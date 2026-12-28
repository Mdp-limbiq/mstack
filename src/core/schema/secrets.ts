import { Refused } from "./errors.ts"

// The one scan that every text of a record or a message goes through. What it finds is named by its line and its form,
// and never by its value: a refusal is printed, kept in a log and read by a model.

export interface SecretFound {
  readonly line: number
  readonly looksLike: string
}

const shapes: ReadonlyArray<readonly [looksLike: string, pattern: RegExp]> = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/],
  ["a key of a provider of models", /(?<![A-Za-z0-9])(sk|rk)-[A-Za-z0-9_-]{20,}/],
  ["a key of Google", /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{30,}/],
  ["a secret of Google sign-in", /(?<![A-Za-z0-9])GOCSPX-[A-Za-z0-9_-]{20,}/],
  ["a key of Amazon", /(?<![A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/],
  ["a token of GitHub", /(?<![A-Za-z0-9])(gh[opusr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ["a token of GitLab", /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/],
  ["a token of npm", /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{30,}/],
  ["a token of Slack", /(?<![A-Za-z0-9])xox[abeoprs]-[A-Za-z0-9-]{10,}/],
  ["a key of payments", /(?<![A-Za-z0-9])((sk|rk)_(live|test)|whsec)_[A-Za-z0-9]{16,}/],
  ["a signed token", /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["an authorization header", /\b(bearer|basic)\s+(?=[A-Za-z0-9._~+/-]*\d)[A-Za-z0-9._~+/-]{20,}=*/i],
  ["a password inside an address", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:(?![<$*{])[^\s/@]{3,}@/i]
]

// `password: x`, `API_KEY=x`, `"token": "x"`. A name of something kept elsewhere, a slot or a path is not a value.
const assigned =
  /(?<![A-Za-z0-9])[\w-]*(password|passwd|contraseña|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["'`]?\s*[:=]\s*(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([^\s"'`,;)}\]]+))/giu
const notValue = /^(keychain:|file:|process\.|env[.:]|[$<{*[(]|\.{1,2}\/|~|\/|…|\.\.\.)/i

const looksRandom = (value: string) =>
  value.length >= 8 && !/\s/.test(value) && !notValue.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value) && !/^\d{4}-\d{2}-\d{2}/.test(value)

export const findSecrets = (text: string): ReadonlyArray<SecretFound> =>
  text.split("\n").flatMap((content, index) => {
    const line = index + 1
    const shape = shapes.find(([, pattern]) => pattern.test(content))
    if (shape !== undefined) return [{ line, looksLike: shape[0] }]
    for (const match of content.matchAll(assigned)) {
      if (looksRandom(match[2] ?? match[3] ?? match[4] ?? match[5] ?? "")) return [{ line, looksLike: "a password or a key with its name" }]
    }
    return []
  })

/** The refusal for a text that holds a secret, or nothing. */
export const refuseSecrets = (text: string, rule: "no-key" | "secret" = "no-key"): Refused | undefined => {
  const found = findSecrets(text)
  if (found.length === 0) return undefined
  return new Refused({
    rule,
    says: found.map(({ line, looksLike }) => `line ${line} has what looks like ${looksLike}`).join("; "),
    satisfy: "Take it out and name where it is kept instead. If it was real, change it at the provider"
  })
}
