---
format: "2.0"
rev: 1
area: infrastructure
cto: infrastructure-cto
schedule: null
---
# The job that says what happens in production

Nobody of the team sees production. A job writes what happened there in the branch `mstack/evidence` of this repository, and `mstack infrastructure read` brings it to the records. Without that job no trigger is read, nobody knows that a release failed, and nobody sees a bill that grows.

It writes five files, and each has its own job. Start with the ones that this project has today, and write here which way each one takes.

- To fill: for each file, the way below, how often it runs, and the path of its code in this repository.

## The ways to run it

**At the end of the release workflow.** For `releases.ndjson`. It is the last step, and it runs also when the release failed or was refused: a step that is skipped after an error says nothing of the one that matters most. The workflow of `release-workflow.md` writes this file already: with it there is nothing to add here.

- To fill: the job, and how it runs after a step that failed.

**A job of the host of the repository, at its hours.** For `leaks.ndjson`, and for what the provider gives to who asks it: the bill, the quotas, the measures. It asks the provider with an identity that only reads, and that is given for one run.

- To fill: its hours, some minutes before the ones of `read_at`.

**A job at the provider, at its hours.** For `measures.ndjson` and `bills.ndjson`, when what is measured can only be seen from inside. It needs `sh`, `git` and `awk`, and an identity that writes the branch.

- To fill: what starts it, and where its log is.

**A job at the provider that a notice starts.** For `notices.ndjson`, when the provider sends its notices to an address or to a queue, and for its alerts of the bill. It writes one line for each notice.

- To fill: which notices are sent to it, and which ones only go by mail. The owner passes those on.

**When the provider can run nothing.** A stored identity that only reads that measure may be on the owner's computer, in a file that no role can open. It is an exception: it needs its row in `infrastructure/credentials.yaml`, and an architecture that says why.

- To fill: the exception, or "none".

## Its identity

- It writes the branch `mstack/evidence` and nothing else: no other branch, no rules of branches, no environments, no secrets. Its row in `infrastructure/credentials.yaml` is of the kind `measure-identity`.
- At the provider it only reads, and only what it writes here. It is never the one of the release.
- Best with nothing stored: the host or the provider gives it for one run.
- The rules of the host let nobody else write that branch, and no workflow starts when it changes.
- To fill: its name in the inventory, and what the host was told so that it writes only there.

## What it writes

One line of JSON for each thing, with these fields and no other one. `at` is a time with its zone. It is when the thing happened and not when the job ran, so the same thing has the same line each time. A line that does not fit is left out, and a flag says which one.

`measures.ndjson`, with the name and the unit of the trigger of the stage:

```json
{"at":"2027-01-31T09:00:00Z","measure":"db-writes","value":45,"unit":"per second"}
```

`releases.ndjson`. `release` is the id that `release propose` gave, or for one that nobody proposed the day and a short name. `result` starts with `running`, `finished`, `failed` or `refused`, and may go on with a colon and why. `health` is what the health check said, and `log` is a link. Those two may be `null`:

```json
{"at":"2027-01-31T09:00:00Z","release":"2027-01-31-first","environment":"test","commit":"1a2b3c4d","result":"failed: the health check did not answer","health":"no answer in 60 seconds","log":"https://provider.example/run/1"}
```

`bills.ndjson`. `provider` is written as in `cost` of the stage, and `currency` too. `amount` is what the month costs until now:

```json
{"at":"2027-01-31T09:00:00Z","provider":"provider","month":"2027-01","amount":21.5,"currency":"USD"}
```

`notices.ndjson`. `kind` is one short word, such as `quota`, `price` or `end-of-service`. `text` has 500 characters at most, so the job cuts it, and `link` goes to the whole notice or is `null`:

```json
{"at":"2027-01-31T09:00:00Z","provider":"provider","kind":"quota","text":"The database is at 80% of its storage","link":"https://provider.example/notices/1"}
```

`leaks.ndjson`. `credential` is its name in the inventory, or `null` when the host does not know which one it is. `where` is the path and the line:

```json
{"at":"2027-01-31T09:00:00Z","credential":null,"where":"src/config.ts, line 12","link":"https://host.example/alerts/1"}
```

**Never the value.** What a host answers about a leaked key often has the key itself in one of its fields. The job takes only the fields of above, by name, and never prints the answer in its log. No line has data of the people who use the product.

## How it writes

This program adds the lines of its input to one file of the branch. Two jobs may write at once: the second one starts again from what the first one left. A line that is there already is not added again, and each file keeps its last 5000 lines, because the records have the others.

Keep it in the repository, and call it as `sh evidence.sh releases.ndjson < lines`. `EVIDENCE_REMOTE` is the address of the repository, with no key in it: git gets the identity from the job.

```sh
#!/bin/sh
set -eu

file=${1:-}
case "$file" in
  measures.ndjson | releases.ndjson | bills.ndjson | notices.ndjson | leaks.ndjson) ;;
  *) echo "evidence.sh: say which file" >&2; exit 2 ;;
esac
branch=refs/heads/mstack/evidence

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat > "$work/lines"
git init -q "$work/repo"
cd "$work/repo"
git config user.name evidence
git config user.email evidence@localhost

try=1
while :; do
  there=0
  git ls-remote --exit-code "$EVIDENCE_REMOTE" "$branch" > /dev/null || there=$?
  case "$there" in
    0) git fetch -q --depth 1 "$EVIDENCE_REMOTE" "$branch"; git checkout -q -f --detach FETCH_HEAD ;;
    2) git checkout -q -f --orphan "first-$try"; rm -f ./*.ndjson ;;
    *) exit 1 ;;
  esac
  touch "$file"
  awk 'NF && !seen[$0]++' "$file" "$work/lines" | tail -n 5000 > "$work/all"
  cp "$work/all" "$file"
  git add "$file"
  if git diff --cached --quiet; then exit 0; fi
  git commit -q -m "Add to $file"
  if git push -q "$EVIDENCE_REMOTE" "HEAD:$branch"; then exit 0; fi
  if [ "$try" -ge 5 ]; then exit 1; fi
  sleep "$try"
  try=$((try + 1))
done
```

## What to check at the end

- Run each job once, and then `mstack infrastructure read`. It says how many things came, and how many lines were left out.
- The identity of the job is refused when it tries to write another branch.
- A release that fails on purpose, in the environment of test, comes as `failed`.
- To fill: when each of these was seen, and what it showed.
