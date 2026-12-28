import { execFileSync, spawnSync } from "node:child_process"
import { dirname } from "node:path"

const journeys = ["test/build/queue.test.ts", "test/path/first-change.test.ts"]
const program = "src/core/program"
const programs = "src/programs"
const guidance = "src/core/guidance"
const architectureReaders = "src/core/architectures/readers.test.ts"
const schema = "src/core/schema"
const supervisor = "src/dsh/supervisor"
const roles = "src/dsh/roles"
const built = "test/build"
const pathTests = "test/path"
const start = ["src/core/product/start.test.ts", "src/programs/init.test.ts"]
const accounts = ["src/core/accounts", "src/dsh/accounts", "src/programs/account"]
const briefs = [guidance, "src/dsh/guides", roles, "src/programs/brief.test.ts", "src/programs/guide.test.ts", ...start, built]
const queue = ["src/core/stages", "src/core/tree", supervisor, program, programs, built]

// Local coverage boundaries, not inferred imports. Anything not covered runs whole.
const source = {
  "src/core/accounts": [...accounts, roles, supervisor, built],
  "src/core/architectures": ["src/core/architectures", ...briefs, schema, supervisor, programs],
  "src/core/duties": ["src/core/duties", ...queue, ...briefs],
  "src/core/figures": ["src/core/figures", ...accounts, "src/core/telemetry", "src/programs/events.test.ts", "src/programs/progress.test.ts"],
  "src/core/guidance": [...briefs, program, schema, supervisor, architectureReaders],
  "src/core/owner": [programs, program, "src/core/product", "src/owner-text", supervisor, built, "src/core/infrastructure/push-status.test.ts"],
  "src/core/product": ["src/core/product", ...briefs, programs, supervisor],
  "src/core/program": [...queue, schema],
  "src/core/schema": [schema, ...queue, ...briefs, "src/core/records", "src/core/product"],
  "src/core/services/stages.ts": queue,
  "src/core/services/tree.ts": queue,
  "src/core/stages": [...queue, ...briefs, "src/core/duties"],
  "src/core/tree": [...queue, "src/core/workspaces"],
  "src/dsh/accounts": [...accounts, roles, supervisor, built],
  "src/dsh/supervisor": [...queue, roles, "src/core/duties"],
  "src/owner-text": ["src/owner-text", ...briefs, programs, "src/core/product", "src/core/stages", supervisor, "src/notifier"],
  "src/programs": [programs, program, built],
}

// Direct cross-folder readers not already in the local coverage group.
const directReaders = {
  "src/core/accounts/compaction.ts": ["src/dsh/profile/presets.test.ts"],
  "src/core/accounts/fixtures/architecture-work.ts": ["src/core/telemetry/digest.test.ts"],
  "src/core/accounts/fixtures/limit.ts": ["src/programs/answer.test.ts"],
  "src/core/accounts/fixtures/team.ts": ["src/programs/limit.test.ts"],
  "src/core/accounts/held.ts": ["src/core/product/first.test.ts"],
  "src/core/accounts/index.ts": ["src/programs/limit.test.ts"],
  "src/core/accounts/monthly.ts": ["src/programs/answer.test.ts"],
  "src/core/architectures/fixtures/method.ts": [
    "src/core/infrastructure/credentials.test.ts", "src/core/infrastructure/infrastructure.test.ts",
    "src/core/infrastructure/production.test.ts", "src/core/infrastructure/security.test.ts",
    "src/core/infrastructure/state.test.ts",
    "src/core/releases/releases.test.ts",
  ],
  "src/core/architectures/fixtures/programs.ts": [
    "src/core/documents/documents.test.ts", "src/core/flags/flags.test.ts", "src/core/infrastructure/credentials.test.ts",
    "src/core/infrastructure/infrastructure.test.ts", "src/core/infrastructure/production.test.ts",
    "src/core/infrastructure/security.test.ts", "src/core/infrastructure/state.test.ts", "src/core/product/doubts.test.ts",
    "src/core/product/first.test.ts", "src/core/product/product.test.ts", "src/core/product/sheet.test.ts",
    "src/core/product/talk.test.ts", "src/core/product/withdraw.test.ts", "src/core/questions/questions.test.ts",
    "src/core/releases/releases.test.ts", "src/core/stages/verdict.test.ts",
  ],
  "src/core/architectures/messages.ts": ["src/core/infrastructure/security.test.ts", "src/core/product/product.test.ts"],
  "src/core/duties/flag.ts": ["src/core/operators/checks-time.test.ts"],
  "src/core/duties/index.ts": ["src/core/documents/documents.test.ts", "src/core/infrastructure/production.test.ts"],
  "src/core/duties/items/ready.ts": ["src/core/product/first.test.ts"],
  "src/core/duties/state/raise-flag.ts": ["src/core/flags/flags.test.ts"],
  "src/core/figures/fixtures/past.ts": ["src/programs/telemetry.test.ts"],
  "src/core/guidance/fixtures/facturas.ts": [
    "src/core/capabilities/used.test.ts", "src/core/duties/duties.test.ts", "src/core/operators/slots.test.ts",
    "src/core/product/user.test.ts", "src/core/telemetry/planted.test.ts",
  ],
  "src/core/guidance/index.ts": [
    "src/core/documents/documents.test.ts", "src/core/infrastructure/production.test.ts",
    "src/core/telemetry/digest.test.ts", "src/notifier/portfolio.test.ts",
  ],
  "src/core/guidance/known.ts": ["src/core/operators/slots.test.ts", "src/core/product/talk.test.ts"],
  "src/core/guidance/of-controller.ts": ["src/notifier/portfolio.test.ts"],
  "src/core/guidance/template.ts": ["src/core/operators/slots.test.ts"],
  "src/core/owner/index.ts": ["src/core/architectures/blocks.test.ts", "src/core/releases/releases.test.ts"],
  "src/core/owner/marks.ts": ["src/core/duties/duties.test.ts"],
  "src/core/product/fixtures/talk.ts": ["src/core/architectures/doubts.test.ts", "src/core/infrastructure/goal.test.ts"],
  "src/core/program/assets.ts": [
    "src/core/accounts/prices.test.ts", "src/dsh/accounts/prices.test.ts", "src/dsh/accounts/spent.test.ts",
    "src/dsh/profile/presets.test.ts",
  ],
  "src/core/program/caller.ts": ["src/platform/process.test.ts"],
  "src/core/program/contract.ts": [ "src/notifier/ask.test.ts", "src/owner-text/es/inbox.test.ts",
  ],
  "src/core/program/contracts/answer.ts": ["src/owner-text/es/inbox.test.ts"],
  "src/core/program/contracts/architecture.ts": [
    "src/core/guidance/architecture-guide.test.ts", "src/core/product/start.test.ts",
  ],
  "src/core/program/contracts/hook.ts": ["src/notifier/hook.test.ts"],
  "src/core/program/contracts/inbox.ts": [
    "src/core/product/start.test.ts", "src/notifier/ask.test.ts", "src/owner-text/es/inbox.test.ts",
  ],
  "src/core/program/contracts/index.ts": [ "src/core/guidance/order.test.ts",
    "src/core/operators/report.test.ts",
  ],
  "src/core/program/contracts/product.ts": ["src/core/guidance/product-guide.test.ts"],
  "src/core/program/contracts/progress.ts": ["src/notifier/ask.test.ts"],
  "src/core/program/contracts/record.ts": ["src/notifier/ask.test.ts"],
  "src/core/program/contracts/release.ts": ["src/notifier/ask.test.ts"],
  "src/core/program/contracts/request.ts": ["src/owner-text/es/inbox.test.ts"],
  "src/core/program/contracts/send.ts": ["src/owner-text/es/inbox.test.ts"],
  "src/core/program/contracts/shared.ts": ["src/core/guidance/order.test.ts", "src/core/product/start.test.ts"],
  "src/core/program/fields.ts": [
    "src/core/guidance/architecture-guide.test.ts",
    "src/core/guidance/product-guide.test.ts",
  ],
  "src/core/program/find-place.ts": ["src/notifier/release-whole.test.ts", "src/platform/linux/setup.test.ts"],
  "src/core/program/fixtures/sample.ts": ["src/core/state/call-log.test.ts"],
  "src/core/program/place.ts": [
    "src/bus/send-layer.test.ts", "src/core/architectures/architectures.test.ts", "src/core/architectures/blocks.test.ts",
    "src/core/architectures/method.test.ts", "src/core/duties/duties.test.ts", "src/core/infrastructure/evidence.test.ts",
    "src/core/infrastructure/git-host.test.ts", "src/core/infrastructure/push-status.test.ts",
    "src/core/operators/report.test.ts", "src/core/releases/release-workflow.test.ts", "src/core/releases/releases.test.ts",
    "src/core/state/call-log.test.ts", "src/core/telemetry/digest.test.ts", "src/core/telemetry/planted.test.ts",
    "src/dsh/accounts/browser.test.ts", "src/dsh/roles/uses.test.ts", "src/notifier/ask.test.ts",
    "src/notifier/hook.test.ts", "src/notifier/portfolio.test.ts",
    "src/notifier/release-whole.test.ts", "src/notifier/run.test.ts", "src/platform/linux/setup.test.ts",
  ],
  "src/core/program/tool.ts": [ "src/core/operators/report.test.ts", "src/core/state/call-log.test.ts",
  ],
  "src/core/program/version.ts": ["src/notifier/run.test.ts", "src/remote/index.test.ts"],
  "src/core/schema/address.ts": [
    "src/bus/bus.test.ts", "src/core/accounts/held.test.ts", "src/core/admission/goes-on.test.ts",
    "src/core/admission/line.test.ts", "src/core/admission/places.test.ts", "src/core/documents/documents.test.ts",
    "src/core/duties/duties.test.ts", "src/core/duties/state/give-again.test.ts", "src/core/flags/flags.test.ts",
    "src/core/operators/checks-time.test.ts", "src/core/operators/report.test.ts", "src/core/operators/slots.test.ts",
    "src/core/questions/questions.test.ts", "src/core/state/open.test.ts", "src/core/state/store.test.ts",
    "src/core/workspaces/workspaces.test.ts", "test/support/stand-ins.test.ts",
  ],
  "src/core/schema/board.ts": ["src/bus/bus.test.ts", "test/support/stand-ins.test.ts"],
  "src/core/schema/codec.ts": [
    "src/bus/send-layer.test.ts", "src/core/duties/duties.test.ts", "src/core/infrastructure/credentials.test.ts",
    "src/core/infrastructure/production.test.ts", "src/core/infrastructure/scan.test.ts",
    "src/core/infrastructure/security.test.ts", "src/core/infrastructure/state.test.ts", "src/dsh/accounts/search.test.ts",
    "src/dsh/accounts/try.test.ts", "src/dsh/profile/presets.test.ts", "src/dsh/profile/write.test.ts",
    "src/notifier/hook.test.ts", "src/notifier/portfolio.test.ts", "src/platform/linux/setup.test.ts",
    "test/support/world.test.ts",
  ],
  "src/core/schema/duties.ts": [
    "src/core/duties/duties.test.ts", "src/core/duties/state/give-again.test.ts", "src/core/infrastructure/state.test.ts",
    "src/core/telemetry/digest.test.ts", "src/core/telemetry/planted.test.ts",
  ],
  "src/core/schema/errors.ts": [
    "src/bus/recovery.test.ts", "src/core/accounts/keep-read.test.ts", "src/core/accounts/open.test.ts",
    "src/core/accounts/service.test.ts", "src/core/duties/duties.test.ts", "src/core/serve/watch.test.ts",
    "src/core/state/call-log.test.ts", "src/core/workspaces/workspaces.test.ts", "src/dsh/accounts/store.test.ts",
    "src/notifier/ask.test.ts", "src/notifier/portfolio.test.ts",
    "src/notifier/run.test.ts", "src/notifier/wait.test.ts",
  ],
  "src/core/schema/events.ts": ["src/core/telemetry/planted.test.ts"],
  "src/core/schema/hash.ts": [
    "src/core/duties/state/give-again.test.ts", "src/core/duties/state/in-one-message.test.ts",
    "src/core/operators/checks-time.test.ts", "src/core/operators/slots.test.ts",
    "src/core/state/call-log.test.ts", "src/core/state/open.test.ts", "src/core/state/store.test.ts",
    "src/core/telemetry/digest.test.ts", "src/core/telemetry/planted.test.ts", "src/notifier/release-whole.test.ts",
    "test/support/stand-ins.test.ts",
  ],
  "src/core/schema/ids.ts": [
    "src/bus/bus.test.ts", "src/bus/recovery.test.ts", "src/core/accounts/keep-read.test.ts",
    "src/core/accounts/monthly.test.ts", "src/core/accounts/open.test.ts", "src/core/accounts/service.test.ts",
    "src/core/admission/goes-on.test.ts", "src/core/admission/places.test.ts", "src/core/capabilities/capabilities.test.ts",
    "src/core/capabilities/used.test.ts", "src/core/documents/documents.test.ts", "src/core/duties/duties.test.ts",
    "src/core/flags/flags.test.ts", "src/core/infrastructure/credentials.test.ts",
    "src/core/infrastructure/infrastructure.test.ts", "src/core/infrastructure/production.test.ts",
    "src/core/infrastructure/security.test.ts", "src/core/infrastructure/state.test.ts",
    "src/core/operators/checks-time.test.ts", "src/core/operators/report.test.ts", "src/core/operators/slots.test.ts",
    "src/core/questions/questions.test.ts", "src/core/releases/releases.test.ts",
    "src/core/serve/watch.test.ts", "src/core/state/call-log.test.ts", "src/core/state/open.test.ts",
    "src/core/state/store.test.ts", "src/core/telemetry/digest.test.ts", "src/core/telemetry/planted.test.ts",
    "src/core/workspaces/workspaces.test.ts", "src/dsh/accounts/browser.test.ts", "src/dsh/accounts/keys.test.ts",
    "src/dsh/accounts/old-files.test.ts", "src/dsh/accounts/store.test.ts", "src/dsh/accounts/try.test.ts",
    "src/notifier/ask.test.ts", "src/notifier/hook.test.ts", "src/notifier/portfolio.test.ts",
    "src/notifier/release-whole.test.ts", "src/notifier/run.test.ts", "src/notifier/wait.test.ts",
    "src/remote/answered.test.ts", "src/remote/pending.test.ts", "test/support/stand-ins.test.ts",
  ],
  "src/core/schema/infra-events.ts": ["src/core/infrastructure/state.test.ts"],
  "src/core/schema/machine/index.ts": [
    "src/core/accounts/prices.test.ts", "src/dsh/accounts/prices.test.ts", "src/dsh/accounts/spent.test.ts",
    "src/dsh/profile/presets.test.ts", "src/dsh/profile/write.test.ts",
  ],
  "src/core/schema/machine/machine.ts": ["test/support/world.test.ts"],
  "src/core/schema/machine/providers.ts": ["src/dsh/accounts/search.test.ts", "src/dsh/accounts/try.test.ts"],
  "src/core/schema/message-text.ts": ["src/core/duties/state/in-one-message.test.ts"],
  "src/core/schema/messages.ts": [
    "src/core/duties/state/in-one-message.test.ts", "src/core/flags/flags.test.ts", "src/core/questions/questions.test.ts",
  ],
  "src/core/schema/records/index.ts": ["src/core/infrastructure/security.test.ts", "test/support/stand-ins.test.ts"],
  "src/core/schema/records/milestones.ts": ["test/support/world.test.ts"],
  "src/core/schema/records/mstack-yaml.ts": ["test/support/world.test.ts"],
  "src/core/schema/records/product.ts": ["src/core/infrastructure/goal.test.ts"],
  "src/core/schema/records/project.ts": ["src/core/infrastructure/state.test.ts", "test/support/world.test.ts"],
  "src/core/schema/records/record.ts": [
    "src/core/questions/questions.test.ts", "src/notifier/portfolio.test.ts",
  ],
  "src/core/schema/tables/index.ts": ["src/core/state/versions.test.ts", "src/core/telemetry/planted.test.ts"],
  "src/core/schema/telemetry.ts": [
    "src/core/state/call-log.test.ts", "src/core/state/open.test.ts", "src/core/state/store.test.ts",
    "src/core/telemetry/digest.test.ts", "src/core/telemetry/planted.test.ts", "test/support/stand-ins.test.ts",
  ],
  "src/core/services/stages.ts": [
    "src/bus/send-layer.test.ts", "src/core/documents/documents.test.ts", "src/core/duties/duties.test.ts",
  ],
  "src/core/services/tree.ts": [
    "src/bus/send-layer.test.ts", "src/core/documents/documents.test.ts", "src/core/infrastructure/scan.test.ts",
    "src/core/workspaces/workspaces.test.ts", "src/dsh/roles/mcp/browser.test.ts",
  ],
  "src/core/stages/fixtures/team.ts": [
    "src/core/documents/documents.test.ts", "src/core/flags/flags.test.ts", "src/core/infrastructure/credentials.test.ts",
    "src/core/infrastructure/goal.test.ts", "src/core/infrastructure/infrastructure.test.ts",
    "src/core/infrastructure/production.test.ts", "src/core/infrastructure/push-status.test.ts",
    "src/core/infrastructure/scan.test.ts", "src/core/infrastructure/security.test.ts",
    "src/core/infrastructure/state.test.ts", "src/core/product/doubts.test.ts", "src/core/product/first.test.ts",
    "src/core/product/product.test.ts", "src/core/product/route.test.ts", "src/core/product/sheet.test.ts",
    "src/core/product/talk-refuses.test.ts", "src/core/product/talk.test.ts", "src/core/product/withdraw.test.ts",
    "src/core/questions/questions.test.ts", "src/core/releases/releases.test.ts",
    "src/core/workspaces/workspaces.test.ts", "src/notifier/release-whole.test.ts",
  ],
  "src/core/stages/work/layer.ts": ["src/notifier/release-whole.test.ts"],
  "src/core/tree/fixtures/call.ts": [
    "src/core/documents/documents.test.ts", "src/core/serve/serve.test.ts", "src/core/serve/watch.test.ts",
  ],
  "src/core/tree/fixtures/host.ts": ["src/core/documents/documents.test.ts"],
  "src/core/tree/fixtures/shop.ts": [
    "src/core/documents/documents.test.ts", "src/core/infrastructure/evidence.test.ts", "src/core/serve/serve.test.ts",
  ],
  "src/dsh/accounts/fixtures/codex.ts": ["src/programs/limit.test.ts"],
  "src/dsh/accounts/routes.ts": ["src/dsh/profile/presets.test.ts"],
  "src/dsh/accounts/search.ts": ["src/dsh/profile/write.test.ts"],
  "src/dsh/supervisor/fibers/awake.ts": ["src/core/product/first.test.ts"],
  "src/dsh/supervisor/fibers/items.ts": ["src/core/architectures/blocks.test.ts"],
  "src/dsh/supervisor/say.ts": ["src/core/architectures/architectures.test.ts"],
  "src/dsh/supervisor/task.ts": ["src/core/architectures/architectures.test.ts"],
  "src/owner-text/es/accounts.ts": ["src/dsh/accounts/left/left.test.ts"],
  "src/owner-text/index.ts": ["src/platform/linux/setup.test.ts"],
  "src/programs/abandon.ts": [
    "src/core/documents/documents.test.ts", "src/core/serve/watch.test.ts", "src/core/tree/batches.test.ts",
  ],
  "src/programs/answer.ts": ["src/core/guidance/order.test.ts", "src/core/releases/releases.test.ts"],
  "src/programs/architecture.ts": [
    "src/core/architectures/architectures.test.ts", "src/core/architectures/blocks.test.ts",
    "src/core/architectures/readers.test.ts", "src/core/architectures/route.test.ts", "src/core/guidance/order.test.ts",
    "src/core/infrastructure/infrastructure.test.ts", "src/core/infrastructure/production.test.ts",
    "src/core/product/start.test.ts", "src/dsh/supervisor/flag-of.test.ts",
  ],
  "src/programs/ask-owner.ts": ["src/core/product/talk.test.ts", "src/core/releases/releases.test.ts"],
  "src/programs/board-page/fixtures/office.ts": ["src/dsh/supervisor/tasks.test.ts"],
  "src/programs/brief.ts": ["src/notifier/portfolio.test.ts"],
  "src/programs/cleanup.ts": [],
  "src/programs/direct.ts": ["src/dsh/supervisor/goes-round.test.ts"],
  "src/programs/flag.ts": [
    "src/core/architectures/blocks.test.ts", "src/core/flags/flags.test.ts",
    "src/core/infrastructure/infrastructure.test.ts", "src/core/infrastructure/production.test.ts",
    "src/core/infrastructure/state.test.ts", "src/dsh/supervisor/flag-of.test.ts",
  ],
  "src/programs/inbox.ts": [
    "src/core/guidance/order.test.ts", "src/core/product/doubts.test.ts", "src/core/product/start.test.ts",
    "src/core/product/talk-refuses.test.ts", "src/core/product/talk.test.ts",
  ],
  "src/programs/index.ts": ["src/dsh/supervisor/product.test.ts"],
  "src/programs/infrastructure.ts": ["src/core/infrastructure/infrastructure.test.ts"],
  "src/programs/merge.ts": [
    "src/core/documents/documents.test.ts", "src/core/serve/watch.test.ts", "src/core/stages/verdict.test.ts",
    "src/core/tree/batches.test.ts", "src/core/tree/key.test.ts",
    "src/dsh/supervisor/goes-round.test.ts",
  ],
  "src/programs/open.ts": [
    "src/core/architectures/blocks.test.ts", "src/core/documents/documents.test.ts", "src/core/product/first.test.ts",
    "src/core/stages/open.test.ts", "src/core/stages/submit.test.ts", "src/core/stages/verdict.test.ts",
  ],
  "src/programs/owner-side/fixtures/desk.ts": [
    "src/core/accounts/held.test.ts", "src/core/guidance/order.test.ts", "src/core/product/route.test.ts",
    "src/core/telemetry/digest.test.ts", "src/core/telemetry/planted.test.ts", "src/dsh/supervisor/tasks.test.ts",
    "src/dsh/supervisor/undone.test.ts", "src/notifier/release-whole.test.ts", "src/notifier/whole.test.ts",
  ],
  "src/programs/owner-side/fixtures/several.ts": ["src/core/guidance/order.test.ts"],
  "src/programs/product.ts": [
    "src/core/architectures/doubts.test.ts", "src/core/guidance/order.test.ts", "src/core/product/doubts.test.ts",
    "src/core/product/product.test.ts", "src/core/product/sheet.test.ts", "src/core/product/start.test.ts",
    "src/core/product/talk-refuses.test.ts", "src/core/product/talk.test.ts", "src/dsh/supervisor/asks.test.ts",
  ],
  "src/programs/progress.ts": [
    "src/core/product/start.test.ts", "src/core/product/talk.test.ts", "src/core/releases/releases.test.ts",
  ],
  "src/programs/record.ts": [
    "src/core/architectures/architectures.test.ts", "src/core/architectures/blocks.test.ts",
    "src/core/architectures/method.test.ts", "src/core/infrastructure/credentials.test.ts",
    "src/core/infrastructure/production.test.ts", "src/core/infrastructure/security.test.ts",
    "src/core/infrastructure/state.test.ts", "src/core/product/start.test.ts", "src/core/product/withdraw.test.ts",
    "src/core/releases/releases.test.ts", "src/core/stages/verdict.test.ts",
  ],
  "src/programs/release.ts": ["src/core/releases/releases.test.ts", "src/notifier/release-whole.test.ts"],
  "src/programs/request.ts": [
    "src/core/architectures/blocks.test.ts", "src/core/guidance/order.test.ts", "src/core/product/route.test.ts",
    "src/core/product/start.test.ts",
  ],
  "src/programs/research.ts": [
    "src/core/architectures/architectures.test.ts", "src/core/guidance/order.test.ts", "src/core/product/product.test.ts",
    "src/core/questions/questions.test.ts",
    "src/dsh/supervisor/fibers/answers.test.ts", "src/dsh/supervisor/flag-of.test.ts",
  ],
  "src/programs/review.ts": [
    "src/core/architectures/architectures.test.ts", "src/core/documents/documents.test.ts",
    "src/core/stages/verdict.test.ts",
  ],
  "src/programs/runbook.ts": ["src/core/operators/report.test.ts"],
  "src/programs/send.ts": [
    "src/core/architectures/architectures.test.ts", "src/core/guidance/order.test.ts", "src/core/product/start.test.ts",
    "src/core/stages/verdict.test.ts", "src/dsh/supervisor/goes-round.test.ts",
  ],
  "src/programs/setup.ts": ["src/platform/linux/setup.test.ts"],
  "src/programs/setup/copies.ts": ["src/platform/linux/setup.test.ts"],
  "src/programs/setup/installed.ts": ["src/platform/linux/setup.test.ts"],
  "src/programs/setup/isolation.ts": ["src/platform/linux/setup.test.ts", "test/linux/sandbox.test.ts"],
  "src/programs/setup/services.ts": ["src/platform/linux/setup.test.ts"],
  "src/programs/status.ts": ["src/core/product/first.test.ts", "src/core/releases/releases.test.ts"],
  "src/programs/supervise.ts": ["src/dsh/supervisor/outside/supervise.test.ts"],
  "test/path/layer.ts": [
    "src/dsh/supervisor/bus-server.test.ts", "src/dsh/supervisor/health.test.ts",
    "src/dsh/supervisor/outside/supervise.test.ts", "test/build/supervise.test.ts",
  ],
}

const familyNames = "src/core/program/family-names.test.ts"
const controls = new Set([
  "package.json", "package-lock.json", "mstack.yaml", "scripts/verify-touched.mjs",
  "build.mjs", "tsconfig.json", "vitest.config.ts", "providers.yaml", ".gitignore", ".gitattributes",
])

const within = (file, scope) => file === scope || file.startsWith(`${scope}/`)
const ordinaryTest = (file) => /^(src|test)\//.test(file) && file.endsWith(".test.ts") && !file.startsWith("test/live/")
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const git = (...args) => utf8.decode(execFileSync("git", ["--no-optional-locks", "--no-replace-objects", ...args]))
const pathsOf = (...args) => git(...args).split("\0").filter(Boolean)

function reach(file) {
  if (controls.has(file) || within(file, "test/support")) return { reason: "check control" }
  if (/^guidance\/.+\.(md|txt)$/.test(file) || file === "guidance/catalogue.yaml") {
    return { reason: "shipped guidance, brief and start readers", scopes: [...briefs, familyNames, schema, "src/core/infrastructure", "src/core/releases", architectureReaders] }
  }
  const readers = Object.hasOwn(directReaders, file) ? directReaders[file] : []
  const domain = Object.keys(source).find((scope) => within(file, scope))
  if (domain) return { reason: `affected ${domain} and its consumers`, scopes: [...new Set([domain, ...source[domain], ...readers, familyNames])] }
  const testArea = [built, pathTests, "test/chaos", "test/linux"].find((scope) => within(file, scope))
  if (testArea || ordinaryTest(file)) return { reason: "affected test folder", scopes: [testArea ?? dirname(file), ...readers, familyNames] }
  return { reason: "unknown reach" }
}

function plan() {
  const head = git("rev-parse", "--verify", "HEAD").trim()
  const tree = git("rev-parse", "--verify", `${head}^{tree}`).trim()
  console.log(`verify:touched target ${head} tree ${tree}`)
  let base
  try {
    base = git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}").trim()
  } catch {
    return "clone origin/main unavailable"
  }
  const parents = git("show", "-s", "--format=%P", head).trim().split(" ").filter(Boolean)
  console.log(`verify:touched base ${base} (origin/main); parents ${parents.join(" ") || "none"}`)
  // Without rename detection a move contributes both the removed and the added path.
  const delta = pathsOf("diff", "--no-renames", "--name-only", "-z", base, head, "--")
  const changes = delta.map((file) => ({ file, ...reach(file) }))
  console.log(`verify:touched delta (${delta.length} paths)`)
  for (const { file, reason, scopes } of changes) {
    console.log(`  ${JSON.stringify(file)}: ${reason}${scopes ? ` -> ${scopes.join(", ")}` : ""}`)
  }

  if (git("rev-parse", "--is-shallow-repository").trim() !== "false") return "shallow history"
  if (parents.length !== 2 || parents[0] !== base || parents[1] === base) return "not one two-parent integration directly on clone origin/main"
  try {
    const mergeBases = git("merge-base", "--all", ...parents).trim().split("\n")
    if (mergeBases.length !== 1 || mergeBases[0] === "" || mergeBases[0] === parents[1]) return "ambiguous or already integrated side"
  } catch {
    return "could not establish a common ancestor of both parents"
  }
  if (git("status", "--porcelain=v1", "--untracked-files=normal", "-z") !== "") return "checkout differs from the target"
  if (delta.length === 0) return "empty delta"
  const uncovered = changes.filter(({ scopes }) => !scopes)
  if (uncovered.length) return uncovered.map(({ file, reason }) => `${reason}: ${JSON.stringify(file)}`).join("; ")

  const tests = pathsOf("ls-tree", "-r", "--name-only", "-z", tree, "--", "src", "test").filter(ordinaryTest)
  if (journeys.some((file) => !tests.includes(file))) return "a required journey is missing"
  for (const { file, scopes } of changes) {
    if (!tests.some((test) => scopes.some((scope) => within(test, scope)))) return `no tests for ${JSON.stringify(file)}`
  }
  const scopes = [...new Set(changes.flatMap((change) => change.scopes))]
  return tests.flatMap((test) => {
    const reasons = scopes.filter((scope) => within(test, scope))
    if (journeys.includes(test)) reasons.unshift("required journey")
    return reasons.length ? [[test, reasons]] : []
  })
}

function run(...args) {
  const result = spawnSync("npm", args, { stdio: "inherit" })
  if (result.error || result.signal) console.error(`verify:touched npm ${args[0]}: ${result.error ?? result.signal}`)
  return result.status ?? 1
}

let selected
try {
  selected = plan()
} catch (error) {
  selected = "could not read a complete Git delta and test inventory"
  if (error.stderr?.length) console.error(String(error.stderr).trimEnd())
}

if (typeof selected === "string") {
  console.log(`verify:touched whole (normal configuration): ${selected}`)
  process.exitCode = run("run", "verify")
} else {
  console.log(`verify:touched selected (${selected.length} files)`)
  for (const [file, reasons] of selected) console.log(`  ${JSON.stringify(file)} <- ${[...reasons].map((reason) => JSON.stringify(reason)).join(", ")}`)
  process.exitCode = run("run", "check") || run("run", "build") || run("test", "--", ...selected.map(([file]) => file))
}
