import { accountLowTable } from "./account-low.ts"
import { accountStateTable } from "./account-state.ts"
import { accountWindowTable } from "./account-window.ts"
import { approvalTable } from "./approval.ts"
import { batchMemberTable } from "./batch-member.ts"
import { batchTable } from "./batch.ts"
import { busCursorTable } from "./bus-cursor.ts"
import { callTable } from "./call.ts"
import { changeTable } from "./change.ts"
import { checkResultTable } from "./check-result.ts"
import { directionTable } from "./direction.ts"
import { dutyStateTable } from "./duty-state.ts"
import { eventTable } from "./event.ts"
import { failureTable } from "./failure.ts"
import { flagTable } from "./flag.ts"
import { forwardTable } from "./forward.ts"
import { inboxTable } from "./inbox.ts"
import { infraEventTable } from "./infra-event.ts"
import { intentTable } from "./intent.ts"
import { leaseTable } from "./lease.ts"
import { outboxTable } from "./outbox.ts"
import { pendingTable } from "./pending.ts"
import { processTable } from "./process.ts"
import { reviewTable } from "./review.ts"
import { runbookRunTable } from "./runbook-run.ts"
import { saltTable } from "./salt.ts"
import { serveTable } from "./serve.ts"
import { serviceTable } from "./service.ts"
import { sessionTimeTable } from "./session-time.ts"
import { sessionTable } from "./session.ts"
import { shownTable } from "./shown.ts"
import { slotTable } from "./slot.ts"
import { submissionTable } from "./submission.ts"
import { unwrittenTextTable } from "./unwritten-text.ts"
import { usageTable } from "./usage.ts"
import { waitingTable } from "./waiting.ts"
import { wakeTable } from "./wake.ts"

/** `.mstack/state/state.db`, one for each project. */
export const projectTables = {
  event: eventTable,
  intent: intentTable,
  change: changeTable,
  submission: submissionTable,
  direction: directionTable,
  check_result: checkResultTable,
  review: reviewTable,
  approval: approvalTable,
  batch: batchTable,
  batch_member: batchMemberTable,
  session: sessionTable,
  inbox: inboxTable,
  outbox: outboxTable,
  unwritten_text: unwrittenTextTable,
  bus_cursor: busCursorTable,
  duty_state: dutyStateTable,
  runbook_run: runbookRunTable,
  flag: flagTable,
  call: callTable,
  failure: failureTable,
  service: serviceTable,
  process: processTable,
  serve: serveTable,
  usage: usageTable,
  session_time: sessionTimeTable,
  shown: shownTable,
  lease: leaseTable,
  infra_event: infraEventTable
} as const

/** `~/.mstack/machine.db`, one for each computer. */
export const machineTables = {
  slot: slotTable,
  forward: forwardTable,
  waiting: waitingTable,
  account_state: accountStateTable,
  account_window: accountWindowTable,
  account_low: accountLowTable,
  call: callTable,
  failure: failureTable,
  salt: saltTable,
  wake: wakeTable,
  pending: pendingTable,
  lease: leaseTable
} as const

export * from "./account-low.ts"
export * from "./account-state.ts"
export * from "./account-window.ts"
export * from "./approval.ts"
export * from "./batch-member.ts"
export * from "./batch.ts"
export * from "./bus-cursor.ts"
export * from "./call.ts"
export * from "./change.ts"
export * from "./check-result.ts"
export * from "./direction.ts"
export * from "./duty-state.ts"
export * from "./event.ts"
export * from "./failure.ts"
export * from "./flag.ts"
export * from "./forward.ts"
export * from "./inbox.ts"
export * from "./infra-event.ts"
export * from "./intent.ts"
export * from "./lease.ts"
export * from "./outbox.ts"
export * from "./pending.ts"
export * from "./process.ts"
export * from "./review.ts"
export * from "./runbook-run.ts"
export * from "./salt.ts"
export * from "./serve.ts"
export * from "./service.ts"
export * from "./session-time.ts"
export * from "./session.ts"
export * from "./shown.ts"
export * from "./slot.ts"
export * from "./submission.ts"
export type { Table } from "./table.ts"
export * from "./unwritten-text.ts"
export * from "./usage.ts"
export * from "./waiting.ts"
export * from "./wake.ts"
