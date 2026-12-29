import type { Contract } from "../contract.ts"
import { abandon } from "./abandon.ts"
import { accountAdd } from "./account/add.ts"
import { accountCheck } from "./account/check.ts"
import { accountLimit } from "./account/limit.ts"
import { accountList } from "./account/list.ts"
import { accountModel } from "./account/model.ts"
import { accountPool } from "./account/pool.ts"
import { accountProviders } from "./account/providers.ts"
import { accountReport } from "./account/report.ts"
import { accountSignIn } from "./account/sign-in.ts"
import { accountStatus } from "./account/status.ts"
import { accountUse } from "./account/use.ts"
import { answer } from "./answer.ts"
import { askOwner } from "./ask-owner.ts"
import { board } from "./board.ts"
import { brief } from "./brief.ts"
import { capabilities } from "./capabilities.ts"
import { check } from "./check.ts"
import { cleanup } from "./cleanup.ts"
import { controller } from "./controller.ts"
import { architecture } from "./architecture.ts"
import { direct } from "./direct.ts"
import { events } from "./events.ts"
import { flag } from "./flag.ts"
import { guide } from "./guide.ts"
import { hook } from "./hook.ts"
import { inbox } from "./inbox.ts"
import { infrastructure } from "./infrastructure.ts"
import { init } from "./init.ts"
import { merge } from "./merge.ts"
import { notifier } from "./notifier.ts"
import { notifyOwner } from "./notify-owner.ts"
import { open } from "./open.ts"
import { pending } from "./pending.ts"
import { product } from "./product.ts"
import { progress } from "./progress.ts"
import { rebuild } from "./rebuild.ts"
import { record } from "./record.ts"
import { release } from "./release.ts"
import { request } from "./request.ts"
import { research } from "./research.ts"
import { retire } from "./retire.ts"
import { reviews as review } from "./review.ts"
import { runbook } from "./runbook.ts"
import { send } from "./send.ts"
import { serve } from "./serve.ts"
import { session } from "./session.ts"
import { setup } from "./setup.ts"
import { status } from "./status.ts"
import { submit } from "./submit.ts"
import { supervise } from "./supervise.ts"
import { telemetry } from "./telemetry.ts"
import { wait } from "./wait.ts"

/**
 * Every program with its options and refusals. The tools of each role are made from this list.
 * A program imports only its own file, because this one loads them all.
 */
const all = [
  controller, brief, inbox, wait, request, answer, progress, status, board, session,
  open, direct, merge, abandon, research, architecture, infrastructure, askOwner, notifyOwner,
  submit, check, serve, review,
  send, pending, record, flag, runbook, guide, events, telemetry,
  supervise, notifier, hook, cleanup,
  init, setup, capabilities, rebuild, retire,
  accountAdd, accountSignIn, accountPool, accountLimit, accountList, accountProviders, accountCheck, accountReport, accountStatus, accountUse, accountModel,
  product,
  release
]

export const contracts: ReadonlyArray<Contract> = all

/** The names as stored in the digest and loaded by the shell, with each form of account as one program. */
export const wholeNames: ReadonlyArray<(typeof all)[number]["name"]> = all.map(({ name }) => name)
