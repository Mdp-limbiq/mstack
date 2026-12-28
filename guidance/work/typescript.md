---
says: Types that hold in TypeScript, from the outside data to the last case of a union
---
# Types that hold

**When.** You write or review TypeScript. What the project says of its own code goes first.

## Where data enters

1. Outside data is `unknown` until something checks it: the network, a file, the environment, a form, what a library gives with `any`.
2. Check it with the schema library that the project already has, once, and take the type from the schema. A type written by hand beside a schema ends up different from it.
3. After that point nobody checks again, and nothing travels as `Record<string, unknown>`.

## The shape

- **A union with a name for each case,** instead of many optional fields. `{ state: "paid", at }` or `{ state: "open" }`, and not `{ paid?: boolean, at?: Date }`.
- **Different ids, different types.** The id of a customer and the one of an invoice are both text, and must not be swapped. Make each one in only one place, the one that checks it.
- **Make the wrong value impossible** when that is cheap: `[T, ...T[]]` for a list that is never empty, a start and a length instead of two dates that can cross.
- **The simplest type that never lies.** Leave `T[]` while every use of it is safe. Make it stricter only where the loose one forces a `!`, a cast, or a "this never happens".
- **Take types from others:** `Pick`, `Omit`, `ReturnType`, `Awaited`, `typeof`. A second copy has to be kept equal by hand.
- **An object as argument** when there are more than two, or two of the same type.

## Inside

- No `as`, except right after a check that the compiler cannot follow, and with its reason. `as const` and `satisfies` are fine: they do not hide anything.
- No `any`, and no `!` where the type can say it.
- Close each `switch` over a union so that a new case fails to compile: `const never: never = value`.
- A function that says `value is Invoice` has to check all that it says. One that lies is worse than a cast, because it looks safe.
- A promise that nobody waits for loses its error. Wait for it, or say who takes its failure.
- `catch` gives `unknown`. Handle the failures that you know, and let the others go up.
- `=== undefined` when 0 or "" are values.

## Tests

Use the real thing when it can run here: the database in a temporary file, the server on a free port. Leave the stand-ins for what cannot. Wait for something that happens, and never for a time.

**How to know that it worked.** The project's own check passes with no rule turned off. Add a case to a union and see how many places fail to compile: they have to be the ones that must decide. Give the entrance something broken, and the error says which field.

Adapted from pstack, by Lauren Tan (MIT): typescript-best-practices and type-system-discipline. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
