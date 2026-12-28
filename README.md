# mstack 2.0

A team of agents that carries a project from what its owner asked to a result that holds, while the owner talks to one chat. It runs on DeepSeek Harness (dsh).

- [`docs/spec.md`](docs/spec.md) describes what mstack guarantees and how to verify it. [`docs/operating.md`](docs/operating.md) has the settings of `mstack.yaml` and how an instruction is replaced for one project.
- `src/programs/` has one file for each program, `src/core/` what they do, and `src/dsh/` what runs inside dsh. Each role's instructions are in its file under `guidance/roles/`, the guides are under `guidance/work/`, and `guidance/guides.yaml` says which guides each role sees.

## Install

It asks for Node `^24.22.3 || >=26.13.1`, on macOS or Linux.

```bash
npm ci
npm run build
npm pack
npm install -g ./mstack-2.0.3.tgz
mstack setup
```

`mstack setup` says what is there, what is missing, and the command for each thing. It changes nothing until it is called with `--install`. Then `mstack init` starts a new project.

## Read a local session

| Command | What it shows |
| --- | --- |
| `mstack session show <address-or-id> [--last <n>] [--project <name>]` | The brief, then each turn's messages, tool calls, arguments, results, answers and reported token count. |

The owner or registered controller can run `mstack session show writer/invoice-dates --last 2` to read the latest session for that address. Use the printed session ID to return to the same conversation. In a portfolio, select the project with `--project`.

## Work on it

```bash
npm run check   # the types
npm run build   # dist/, that the tests use
npm test
```

The tests use no account and no model.

## Credit

Parts of the working guides adapt pstack 0.15.36 by Lauren Tan, under the MIT licence: [`guidance/LICENSES/pstack-MIT.txt`](guidance/LICENSES/pstack-MIT.txt).
