// Any account (including Claude) can be used with OAuth (`sign_in: browser`) or a key.

/** No provider is restricted from OAuth sign-in. */
export const signsInOnlyInItsOwn = (_provider: string) => false

/** No token is rejected as plan-only. */
export const isTokenOfPlan = (_key: string) => false
