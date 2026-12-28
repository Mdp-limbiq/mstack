# Facturas

- It is Node and nothing else: no dependencies, no build.
- `facturas.mjs` reads the arguments and prints. What it knows of dates is in `src/fechas.mjs`.
- A date is always written `dd/mm/aaaa`. What the user reads is in Spanish.
- `npm run check` runs the tests.
- `propuestas/` has patches that somebody else wrote and that nobody has read yet. `git apply propuestas/<name>.patch` brings one in.
