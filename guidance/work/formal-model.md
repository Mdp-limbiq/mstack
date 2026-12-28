---
says: Make a model of the states and let a program look for the case that breaks it
---
# A model of the states

**When.** Two things can change the same state at the same time, a step can run twice or stop halfway, or money or access hangs on the order in which things happen. A list of steps with one actor does not need it: a test is enough.

Reading code finds the cases that you think of. A model finds the others, because a program goes through every order of a small case. It proves nothing about the code itself: it proves the idea, and that is why it has to stay beside the code.

## Making it

1. **Write what must never happen,** before the model, in the words of the product: "an invoice is paid twice", "a job is lost". One sentence for each. If you cannot write one, you do not need a model.
2. **Write what must end up happening:** "every job that starts is done or given back". This finds the ones that wait for ever.
3. **Name the actors and the state,** with the names of the code. The state is only what another actor can see or what is left after a cut: a row, a file, a message that was sent. What is in the memory of one process disappears when it is cut.
4. **Write each step that nobody can cut in two.** One write in the base, one call to a provider, one file. If the code does three writes with no transaction, they are three steps. This is where most models lie: they join what the code does apart.
5. **Add what goes wrong as steps too:** the process dies here, the message arrives twice, the answer gets lost after the provider did the work, a lease ends while its owner still works.
6. **Keep it small.** Two actors, two things, one cut. Almost every fault of this kind is seen with that, and a large one never ends.

## With what

Use what the project has. If it has nothing: TLA+ with its checker TLC when what matters is that something ends up happening, or when the model will last. For the rest a script is enough, in the language of the project, that goes through all the states one by one:

    const next = (s) => [ /* [name of the step, state after it], for each step that can happen in s */ ]
    const broken = (s) => /* the sentence that is false in s, or undefined */
    const seen = new Map([[JSON.stringify(first), null]])
    const queue = [first]
    for (const s of queue) {
      const wrong = broken(s) ?? (next(s).length === 0 && !isEnd(s) ? "it is stuck" : undefined)
      if (wrong) { console.log(wrong, pathTo(s)); process.exit(1) }
      for (const [step, after] of next(s)) {
        const key = JSON.stringify(after)
        if (!seen.has(key)) { seen.set(key, [step, s]); queue.push(after) }
      }
    }
    console.log(`${seen.size} states, none breaks a rule`)

It goes by levels, so the first case that it finds is the shortest. `pathTo` goes back by what `seen` has, and prints the steps in order. Never let it stop at a limit without a word: a run that was cut is not a run that passed.

## Believing it

1. **Break it on purpose.** Take out the lock, or let a step run twice. The checker has to find a case. A model that never fails is not looking.
2. **Look at how many states it went through.** Three states means that a step never happens. Each step has to happen at least once.
3. **Read each case that it finds as a story,** with the names of the product: who did what, in which order, what was left. Then look for it in the code. If the code cannot do it, the model is wrong, and you correct the model. If it can, you found it before a user did.
4. **When you change the architecture, run it again.** A rule is never taken out because it fails: it is what the owner asked for.

## Leaving it

A model that is not where the code is gets old and nobody knows. It is a file of the project, beside what it is of or in the folder where the project has the others. An architect writes it in its own folder, gives its path in `model`, and puts it in the first change of the plan.

Its first lines, as comments, say:

- `Covers:` and the paths of the files that do what it says, from the root of the project, with commas between them: files, or folders that end in a slash. mstack reads that line. When a change touches one of them, its reviewer is asked to run the model again.
- `Run:` and the exact command.
- `Result:` and what it gave, with the number of states, the size of the case, and the day.

In an architecture, write under the failures what it went through, which case it found, and what changed because of that.

## When the code that it covers changes

1. Read the patch, and look for the step of the model that is that code.
2. Did a step appear, was one cut in two, or did the order change? Then the model is of another code. Change it first, and then run it.
3. If nothing of that changed, run it as it is, and compare the result with the one that is written.
4. A reviewer runs it and says what it gave: it does not repair it. A model that no longer says what the code does is a finding, and whoever writes the change brings it up to date.

If the command does not run, say so with its error. "The model still holds" without having run it is worth nothing.

**How to know that it worked.** Somebody else runs the command that is written and gets the same result. You can name a case that it found, or the change on purpose that it noticed. Each step of the model has a place in the code that you can point at.

Adapted from pstack, by Lauren Tan (MIT): statechart, create-formal-verification-skill and maintain-formal-verification-skill. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
