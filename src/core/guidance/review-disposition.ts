export const reviewDisposition = `Say what to remove. For each concrete finding, say how often it can happen and whether someone can recover.
- Normal use: block, whether recoverable or irreversible.
- Rare but possible: list if recoverable; block if irreversible.
- Only when two failures happen together: discard if recoverable; list, never block, if irreversible.

Put blockers in \`findings\` and listed cases in \`backlog\`. Discarded cases go in neither. When a listed case occurs, report the existing item and the new evidence to the CTO so it can be taken up.`
