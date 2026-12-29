---
says: Choose which checks of a project are quick and which are full, who decides it, and what a writer runs in each change
---
# Which checks run, and when

**When.** A project has no quick checks yet, its checks take too long, or you are about to run them in a change.

A project has two commands in `mstack.yaml`: `checks.quick`, that every writer waits for each time it hands over, and `checks.full`, that runs before a change enters the base. A project with nothing in `checks.quick` checks nothing on the way: say so, and propose one.

## What goes in the quick ones

1. **They end in less than two minutes** on the computer where the team works. Measure it: run the command twice and write down the time.
2. **They catch what breaks most:** that it compiles and its types hold, the rules of style that the project already has, and the tests of the parts that change most often and of what would hurt most if it broke.
3. **They go to no network and need no service running:** no provider, no database of somebody else, no key. A check that needs one of those fails for reasons that are not of the change, and a writer learns to ignore it.
4. **They say the same each time.** A test that fails one run in ten is not a quick check: repair it, or leave it in the full ones and say that it is there.

All the rest stays in the full ones: the slow tests, the ones that start the whole product, the ones that need a service. Nothing is dropped, it only runs later.

## Who decides it

- **In a new project,** whoever writes its architecture decides it with the rest, in the target: which command is the quick one, which the full one, and how long each took.
- **In a project that exists,** the report of the audit proposes it: which checks there are, how long each takes, which ones fail today, and which would serve as the quick ones. The owner sees it there and does not have to approve it. The first change after the report writes it in `mstack.yaml`, and touches nothing else: while `mstack.yaml` has no checks, that change is checked with its own and another role reviews it. Whoever may run the checks tries it first with the option `--own`, whose result does not count to merge.
- **Later,** a CTO proposes a change when the quick ones pass two minutes, or when something that broke was only caught by the full ones. It is a change like any other.

## In each change

1. **The writer runs first the checks of the part that it touched,** by name, while it works: the test file of that module, not the suite.
2. **Handing over runs the quick ones.** Repair what failed and hand over again.
3. **The full ones run once,** on the commit that would enter the base. Do not run them yourself before each hand-over: that is what the quick ones are for.
4. **When one of the full ones fails,** repair it and run that one again, by its name, until it passes. Do not run all of them again to see one result. The full run happens again by itself when you hand over.
5. **A check that fails for something that is not of your change** is said in your report, with its name and what it printed. Do not turn it off, and do not change what it expects so that it passes.
