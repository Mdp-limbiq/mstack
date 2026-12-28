# The repository that releases

It says yes or no to a release, and only the owner's account writes it. It is written here for GitHub. With another host the parts are the same: a place that only he writes, his public key, the program that verifies, the record of what went out, and an identity of the provider that nothing else can take.

The infrastructure CTO fills what is between `<` and `>` and what says "To fill", and gives it to the owner as a step. The owner creates the repository and its files, with his own account. The team has no access to it. **Nobody on the team is given the token, and nobody asks for it.**

| What | Where |
|---|---|
| `.github/workflows/<project>.yml`, one for each project | The repository of releases, `<owner>/<releases>` |
| `verify/action.yml`, `verify/release-verify.mjs`, `verify/public-key.pem` | The same one. The second is beside this page, and is copied as it is. |
| `.github/workflows/release.yml`, that only calls the first | The repository of the product, `<owner>/<product>`. It is a change of the infrastructure line |

## The steps of the owner

1. A new repository, `<owner>/<releases>`, with nobody else in it, and with the files below. It has no secret. If it is private: Settings, Actions, General, Access, "Accessible from repositories owned by the user".
2. In `<owner>/<product>`: Settings, Environments, a new one for each environment, with "Deployment branches" only for `<base>`. The first one is of test.
3. At the provider, the identity of the release, that trusts only a token of the host that says all of this:
   - `sub`: `repo:<owner>/<product>:environment:<environment>`
   - `job_workflow_ref`: `<owner>/<releases>/.github/workflows/<project>.yml@refs/heads/main`
   - To fill: how the provider takes the two, and what the identity may do. If it cannot look at `job_workflow_ref`, a change of the product could take the identity without the check: that provider is not good for this way.
4. A fine-grained token of the host, only for `<owner>/<product>`, with "Actions" to read and write and nothing else, and with a day on which it ends. It goes in a file of his Mac that only he can read:

   ```sh
   (umask 077; mkdir -p ~/.mstack/keys; cat > ~/.mstack/keys/release-<project>)
   ```

   He pastes this, with the token in its place, and then presses Enter and Control-D:

   ```json
   {
     "url": "https://api.github.com/repos/<owner>/<product>/actions/workflows/release.yml/dispatches",
     "headers": {
       "authorization": "Bearer <token>",
       "accept": "application/vnd.github+json",
       "x-github-api-version": "2022-11-28",
       "user-agent": "mstack"
     },
     "body": { "ref": "<base>", "inputs": { "approval": "{approval}", "environment": "{environment}" } }
   }
   ```

   `{approval}` and `{environment}` stay as they are. The host cannot limit a token to one workflow. With this one, somebody could start, repeat or stop the workflows of that repository. A run with no signature, or with one that was used, ends in the check.
5. The controller's chat is narrowed: `mstack controller here --narrow` shows what it may run, and asks him.
6. When the product has its infrastructure in `infra/`: the place of its state at the provider, as the step of the infrastructure CTO says, with its use logged. Its key is the key service of the provider when OpenTofu has a key provider for it (`aws_kms`, `gcp_kms`, `azure_vault`, `openbao`), reached with the identity of the release, and then nothing is stored. Only when there is none: a secret of the environment, `STATE_PASSPHRASE`, of 32 characters or more, that he makes in a terminal and pastes in the page of the host. It is a `state-key` of the inventory.

## The first release goes to an environment of test

With no key of production made yet: `mstack release propose --environment <test>`. It has to go out. Then he repeats the same run from its page at the host ("Re-run all jobs"). It has to end badly, with nothing put out, and the last line of its job `result` has to begin with `used`. Only then the project gets its identity of production.

## `.github/workflows/<project>.yml`, in `<owner>/<releases>`

What comes from who calls it is only the approval and the environment, and the approval says the environment too. The project, the repository and the base are written here, because a branch of the product could say others.

```yaml
name: Release of <project>
on:
  workflow_call:
    inputs:
      approval: { type: string, required: true }
      environment: { type: string, required: true }

permissions: {}

# One at a time, so none is verified with a record that another one is about to change
concurrency:
  group: mstack-release-<project>-${{ inputs.environment }}
  cancel-in-progress: false

jobs:
  check:
    if: github.repository == '<owner>/<product>'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions: { contents: read, deployments: write }
    outputs:
      answer: ${{ steps.verify.outputs.answer }}
    steps:
      # The head of the base of now, whatever branch the run was started from
      - uses: actions/checkout@v5
        with: { ref: refs/heads/<base>, path: product, fetch-depth: 0, persist-credentials: false }
      - id: verify
        uses: <owner>/<releases>/verify@main
        with:
          approval: ${{ inputs.approval }}
          environment: ${{ inputs.environment }}
          project: <project>
          repository: product

  # The code of the product runs here, with nothing that is worth taking
  build:
    needs: check
    # A run that is repeated is not another yes
    if: fromJSON(needs.check.outputs.answer).state == 'running' && github.run_attempt == 1
    runs-on: ubuntu-latest
    timeout-minutes: 60
    permissions: { contents: read }
    steps:
      - uses: actions/checkout@v5
        with: { ref: "${{ fromJSON(needs.check.outputs.answer).head }}", persist-credentials: false }
      - name: Build
        run: |
          echo "To fill: build what goes out, and leave it in out/"
          exit 1
      # The infrastructure, written with OpenTofu in infra/. Checked here, where nothing is worth taking, and after the build,
      # so that nothing that the build ran can change it afterwards
      - uses: opentofu/setup-opentofu@v2
        if: hashFiles('infra/**/*.tf') != ''
        with: { tofu_version_file: infra/.opentofu-version, tofu_wrapper: false }
      - name: Take the infrastructure
        if: hashFiles('infra/**/*.tf') != ''
        run: |
          cd infra
          tofu init -input=false -backend=false -lockfile=readonly
          # The job that has the identity runs no program of the product, and these would run one there
          if grep -rEn --include='*.tf' --include='*.tf.json' 'local-exec|remote-exec|data[[:space:]]*"external"' .; then
            echo "The infrastructure runs a program of its own, and the job that has the identity runs none"
            exit 1
          fi
          tofu validate -no-color
          # The modules go as they were checked. The providers are fetched again, against the hashes of the lock file
          rm -rf .terraform/providers
          mkdir -p ../out
          cp -R . ../out/infra
      - uses: actions/upload-artifact@v4
        with: { name: out, path: out, if-no-files-found: error }

  # The only job with the identity of the environment. It runs nothing of the product
  deploy:
    needs: [check, build]
    if: fromJSON(needs.check.outputs.answer).state == 'running' && github.run_attempt == 1
    runs-on: ubuntu-latest
    timeout-minutes: 60
    environment: ${{ inputs.environment }}
    permissions: { id-token: write }
    outputs:
      health: ${{ steps.health.outputs.says }}
    steps:
      - uses: actions/download-artifact@v5
        with: { name: out, path: out }
      - uses: opentofu/setup-opentofu@v2
        if: hashFiles('out/infra/**/*.tf') != ''
        with: { tofu_version_file: out/infra/.opentofu-version, tofu_wrapper: false }
      - name: Take the identity
        run: |
          echo "To fill: take the identity of the provider with the token of this job"
          exit 1
      # What the plan does is read here, and not trusted from words: a replacement is a delete and a create, and loses what
      # was in it, so the owner must have signed it as destructive
      - name: Change the infrastructure
        env:
          ANSWER: ${{ needs.check.outputs.answer }}
          TF_VAR_state_passphrase: ${{ secrets.STATE_PASSPHRASE }}
        run: |
          [ -d out/infra ] || exit 0
          cd out/infra
          tofu init -input=false -no-color -lockfile=readonly
          tofu plan -input=false -no-color -lock-timeout=5m -out=plan.bin
          tofu show -json plan.bin > plan.json
          lost=$(jq -r '[.resource_changes[]? | select(.change.actions | index("delete")) | .address] | join(", ")' plan.json)
          if [ -n "$lost" ] && [ "$(jq -r .destructive <<< "$ANSWER")" != true ]; then
            echo "destructive: the plan deletes or replaces $lost, and the owner did not sign that"
            exit 1
          fi
          tofu show -no-color plan.bin
          tofu apply -input=false -no-color -lock-timeout=5m plan.bin
      - name: Put it out
        run: |
          echo "To fill: put out/ in the environment, or end with 0 when the product is only its infrastructure"
          exit 1
      - id: health
        name: Look at its health
        run: |
          echo "To fill: ask the product how it is, and end with 1 if it is not well"
          echo "says=one line with what it answered" >> "$GITHUB_OUTPUT"
          exit 1

  result:
    needs: [check, deploy]
    # Also when the run is repeated, because that has to end badly and say why
    if: always() && needs.check.result == 'success'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions: { contents: write, deployments: write }
    steps:
      - name: Say how it ended
        env:
          ANSWER: ${{ needs.check.outputs.answer }}
          DEPLOY: ${{ needs.deploy.result }}
          HEALTH: ${{ needs.deploy.outputs.health }}
          ATTEMPT: ${{ github.run_attempt }}
          ENVIRONMENT: ${{ inputs.environment }}
          GH_TOKEN: ${{ github.token }}
          REMOTE: ${{ github.server_url }}/${{ github.repository }}
          LOG: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          # Only some of its jobs were repeated, with the answer of the first time. Nothing goes out, and nothing is written
          if [ "$ATTEMPT" != 1 ] && [ "$(jq -r .state <<< "$ANSWER")" = running ]; then
            echo "used: this run was taken already, and one that is repeated puts nothing out"
            exit 1
          fi
          state=refused
          if [ "$(jq -r .state <<< "$ANSWER")" = running ]; then
            [ "$DEPLOY" = success ] && state=finished || state=failed
            [ "$state" = finished ] && status=success || status=failure
            gh api --method POST "repos/$GITHUB_REPOSITORY/deployments/$(jq .deployment <<< "$ANSWER")/statuses" \
              -f state="$status" -F auto_inactive=false > /dev/null
          fi
          # One that was not taken has no `release` when nobody knows which one it is, or when it ran before
          if [ "$(jq 'has("release")' <<< "$ANSWER")" = true ]; then
            line=$(jq -c --arg state "$state" --arg environment "$ENVIRONMENT" --arg health "$HEALTH" --arg log "$LOG" '{
              at: (now | todate), release, environment: $environment, commit: .head,
              result: (if .says then $state + ": " + .says[:300] else $state end),
              health: (if $health == "" then null else $health[:300] end), log: $log
            }' <<< "$ANSWER")
            gh auth setup-git
            branch=refs/heads/mstack/evidence
            git init --quiet evidence
            cd evidence
            sent=no
            for try in 1 2 3 4 5; do
              there=0
              git ls-remote --exit-code "$REMOTE" "$branch" > /dev/null || there=$?
              if [ "$there" = 0 ]; then
                git fetch --quiet --depth 1 "$REMOTE" "$branch"
                git checkout --quiet --force --detach FETCH_HEAD
              elif [ "$there" = 2 ]; then
                : > releases.ndjson
              else
                exit 1
              fi
              printf '%s\n' "$line" >> releases.ndjson
              git add releases.ndjson
              git -c user.name=release -c user.email=release@localhost commit --quiet --allow-empty -m "Say how a release ended"
              if git push --quiet "$REMOTE" "HEAD:$branch"; then sent=yes; break; fi
            done
            [ "$sent" = yes ]
          fi
          jq -r '"\(.refused // "It went to the environment"): \(.says // .release)"' <<< "$ANSWER"
          [ "$state" = finished ]
```

## `verify/action.yml`, in `<owner>/<releases>`

It reads the record of releases, that is the one of the host (its deployments, with `mstack` as their task), asks the program, and writes down what it takes before anything goes out. It ends well also when it says no: its answer has the reason, and `state` is `running` only with a yes.

```yaml
name: Verify the approval of a release
description: Says whether the owner approved this release, and takes it once
inputs:
  approval: { required: true, description: What the owner signed }
  environment: { required: true, description: Where it goes }
  project: { required: true, description: Its name in mstack }
  repository: { required: true, description: The folder with the product at its head }
outputs:
  answer:
    description: One line of JSON
    value: ${{ steps.verify.outputs.answer }}
runs:
  using: composite
  steps:
    - id: verify
      shell: bash
      env:
        APPROVAL: ${{ inputs.approval }}
        ENVIRONMENT: ${{ inputs.environment }}
        PROJECT: ${{ inputs.project }}
        REPOSITORY: ${{ inputs.repository }}
        HEAD: HEAD
        GH_TOKEN: ${{ github.token }}
      run: |
        export PUBLIC_KEY="$GITHUB_ACTION_PATH/public-key.pem" RELEASES="$RUNNER_TEMP/releases.ndjson"
        deployments="repos/$GITHUB_REPOSITORY/deployments"
        : > "$RELEASES"
        all=$(gh api --paginate --method GET "$deployments" -f task=mstack -f environment="$ENVIRONMENT" -F per_page=100 | jq -cs 'add // [] | sort_by(.id)[]')
        while read -r one; do
          [ -n "$one" ] || continue
          states=$(gh api --paginate "$deployments/$(jq .id <<< "$one")/statuses?per_page=100" | jq -cs 'add // [] | map(.state)')
          jq -c --argjson states "$states" '(.payload | if type == "string" then fromjson else . end) + {
            state: (if $states | index("success") then "finished" elif $states | any(. == "failure" or . == "error") then "failed" else "running" end)
          }' <<< "$one" >> "$RELEASES"
        done <<< "$all"
        # It ends with 1 when it says no, and with nothing written when it could not look
        answer=$(node "$GITHUB_ACTION_PATH/release-verify.mjs") || [ -n "$answer" ]
        if [ "$(jq -r .state <<< "$answer")" = running ]; then
          id=$(jq -c --arg environment "$ENVIRONMENT" '{
            ref: .head, task: "mstack", environment: $environment, auto_merge: false, required_contexts: [],
            payload: { release, nonce, head }
          }' <<< "$answer" | gh api --method POST "$deployments" --input - | jq -e .id)
          gh api --method POST "$deployments/$id/statuses" -f state=in_progress -F auto_inactive=false > /dev/null
          answer=$(jq -c --argjson id "$id" '. + { deployment: $id }' <<< "$answer")
        fi
        echo "answer=$answer" >> "$GITHUB_OUTPUT"
        jq -r '"\(.refused // "yes"): \(.says // .release)"' <<< "$answer"
```

## `.github/workflows/release.yml`, in `<owner>/<product>`

```yaml
name: Release
on:
  workflow_dispatch:
    inputs:
      approval: { type: string, required: true, description: What the owner signed }
      environment: { type: string, required: true, description: Where it goes }

permissions: {}

jobs:
  release:
    permissions: { contents: write, deployments: write, id-token: write }
    uses: <owner>/<releases>/.github/workflows/<project>.yml@main
    with:
      approval: ${{ inputs.approval }}
      environment: ${{ inputs.environment }}
```

## What is left

- **The record of releases is in the repository of the product.** A workflow of the product that has `deployments: write` could write in it, and it enters only by a review that asks about danger. It could make an approval count twice in its ten minutes, or hide that the head deletes. It cannot make a yes.
- **The host can start, repeat or stop.** Who has the token can stop a release that is going out.
- **The infrastructure runs code of others in the job that has the identity:** the providers of OpenTofu, at the versions and hashes of the lock file that was reviewed, and the modules as the build checked them. No provisioner and no external data source passes the build. A provider that was published with bad code is not stopped by this.
- **The actions of the host** (`checkout`, `setup-opentofu`, and the ones that pass the files) are at their version. To fill: the commit of each one, when the project asks for more.

The owner approves in the page of the host: the environment has him as a required reviewer. On the plans Free, Pro and Team that is only for public repositories, so for a private one it is money, and it is asked first with its amount. `mstack release propose --environment <e> --page <address>` gives him that page. There is no token, no signature and no repository of releases, and `status` says that this project does not release through mstack.
