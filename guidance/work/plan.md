---
says: Classify a request before starting and divide it by independently usable outcomes
---
# Breaking large work into changes

**When.** Before starting a request or regrouping its waiting work.

1. **Size: what can the user use separately?** Count one part per independently usable outcome. Files do not set the size: they set how a part is cut. Its line CTO cuts a large one by files, into changes that share no file and wait for nothing, built at the same time, and a last, short change that connects them and proves the whole. If nobody can use the table without the page or the page without the table, they are one part.
2. **Risk: what happens if it goes wrong?** Low inconveniences someone without loss. It needs no architecture. The change goes straight to its writer. Medium breaks something and needs an architecture of one or two pages, that the CTO that asked reads and decides. High can lose data, money or keys, harm customers, change Production outside a release, or its data, permissions or credentials, or cannot be undone. It is never Low. A change that reaches Production through a release, like any other, is not High for that. A new outside provider, or a new service that the project will depend on, is at least Medium. Only the general CTO classifies: another CTO that judges a change riskier than its request says tells it. For High, ask for an architecture with a point for each thing that can be lost, each proved with a trial that could have failed. Readers attack it before the owner sees it, and the owner closes it: the skill `architecture-reading`. Every class keeps tests, independent review, and existing safety requirements. Classify each independently usable outcome: the risk of the request is that of its riskiest part. Nothing of a Medium or High part is built before its architecture is decided, and that architecture names only the items of that part. A part that alone is Low (it can break or lose nothing, like one that only reads) opens without waiting for the architecture of the others, with the reason written in its item. A path that `mstack.yaml` declares as `danger` asks for a decided architecture of its item whatever the class: without it the change is not merged, and the CTO of its line decides it unless it is High.
3. **Uncertainty: do you know how to do it?** If not, probe first. Use `research_ask` for a fact or a throwaway trial for an approach. Name what the probe decides and what result is enough. Keep implementation blocked and put the probe in blocked_by. Run the probe while implementation waits.
4. **Give each part** its goal, what is left out, its files, what it waits for, and its proof with the case that fails today. The product must work after each merge. Use file overlap to decide order, not to find another outcome.

**Regrouping work that waits.** Compare the old parts with the independently usable outcomes, and combine the parts that only serve one outcome. How each is cut into changes, by files, is of its line CTO.

When a change teaches something that the plan did not know, change the plan. A plan that nobody corrected in five changes is not being read.

**How to know that it worked.** Each part can be used on its own. If you took out the last one, what was merged before would still be worth having.

Adapted from pstack, by Lauren Tan (MIT): multi-phase-plan, outcome-oriented-execution and figure-it-out. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
