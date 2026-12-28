// The library of models signs in and asks at fixed addresses, and uses the form of a plan only at the real one. In a test
// they are two servers of this computer, and every other address is refused. A dsh of a test loads this file with
// `--import`, and a test calls the function.

export interface Servers {
  readonly tokens?: string | undefined
  readonly models?: string | undefined
}

const isOfModels = /^(api\.(openai|anthropic|deepseek)\.com|api\.x\.ai|generativelanguage\.googleapis\.com)$/

/** Gives back what puts the real one again. */
export const redirectFetch = ({ models, tokens }: Servers): () => void => {
  const real = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const { hostname, host, origin, pathname, search } = new URL(typeof input === "string" || input instanceof URL ? input : input.url)
    if (hostname === "127.0.0.1") return real(input, init)
    const to = host === "auth.openai.com" ? tokens : isOfModels.test(host) ? models : undefined
    if (to === undefined) return Promise.reject(new Error(`a test asked ${origin}, that is not of the test`))
    return real(`${to}${pathname}${search}`, init ?? (input instanceof Request ? input : undefined))
  }
  return () => void (globalThis.fetch = real)
}

const { MSTACK_TEST_MODELS: models, MSTACK_TEST_TOKENS: tokens } = process.env
if (models !== undefined || tokens !== undefined) redirectFetch({ models, tokens })
