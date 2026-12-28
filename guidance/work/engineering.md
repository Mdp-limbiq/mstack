---
says: Write code that can run twice, stop halfway or run beside another, with its data and its tests well placed
---
# Code that holds

**When.** What you write can run twice, stop halfway, or run beside another. It changes stored data. It touches deletion, accounts, keys or money. Or you are about to add one more branch to a long list of them.

## Everyday code

Follow the project's conventions. Where they leave a choice, prefer these even in simple code:

- Make a copy with the change instead of mutating existing data. Other code that uses the original keeps seeing the same data.
- Return expected errors as part of the result so the caller can handle them alongside success.

## Running twice, and stopping halfway

Ask three things of each operation that changes something: what if it runs twice, what if the one before died at any point, and does it end in the same place.

1. **Start from what is there,** and not from what the last run meant to do. Read the state, compare it with what is wanted, and do only the difference. The second run then finds nothing to do.
2. **Give each request a name of its own,** and keep it with the result. The second one with that name gets the same answer and does nothing. Money and messages that go outside always need it.
3. **Write aside and put it in place at once:** another file and a rename, or one transaction. Nobody should see half.
4. **Before something outside of the transaction, write what you are about to do.** After a cut, whoever starts reads it and finishes or undoes.
5. **What is left behind must be known as old:** a lock with its owner and its end, a temporary file with a name that says so.

Kill it in the middle to try it. Reading the code and saying that it holds is not a trial.

## Two at once

1. Ask first whether they need the same thing. Two that write facts of their own can have a place each, joined when somebody reads.
2. If they do share it, give it one owner, and let the others ask. Or let the store refuse: a unique key, a version that has to match, a transaction that takes the lock when it starts.
3. "Read, think, write" with nothing that holds in between loses changes. An order that everybody is asked to respect is not a lock.

## Stored data

1. Add before you take away. First the new place, then write in both, then move what there was, then read from the new one, and in another change remove the old one.
2. Move it in parts that can stop and go on. Count before and after.
3. Try the way back before you need it, with a copy of real size.
4. Deletion says what it will delete, and how many, before it does it. A condition that is empty deletes nothing, and not everything.

## Who may

Check it where the data is, and not only on the page. Try it with somebody who may not, with somebody from another account, and with nobody. A key is never in the code, in a log or in a message.

## The shape of the data

- A state with a name, instead of three marks that have to agree.
- A table, instead of the same question asked in many files.
- What cannot happen should not be possible to write.
- Outside data is checked once, where it enters, and becomes a type of yours. Inside nobody checks it again.
- Decisions in functions that only take and give. What touches the disk or the network is thin and goes around them.
- One more branch in a list that is already long is the sign that the data has the wrong shape.

## Tests

Think of two edits. In the first you break what the user gets: the test has to fail. In the second you change only the inside: it has to pass. Keep the test only if both hold. The expected value comes from the goal, and never from running the code. "It was not charged" goes with another case where it is, so that it is known that the test can see it.

## When you do it many times

Write the small program that does it, or that checks it. It is faster by the third time, and it does not get tired.

**How to know that it worked.** You ran it twice, killed it halfway, and ran two at once, and you can say what each one showed. The count before and after is the same. Somebody who may not got a no.

Adapted from pstack, by Lauren Tan (MIT): model-the-domain, boundary-discipline, test-behavior-not-implementation, make-operations-idempotent, separate-before-serializing-shared-state and build-the-lever. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
