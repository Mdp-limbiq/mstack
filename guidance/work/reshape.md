---
says: Change the shape of the code with the behaviour the same, how to cover it first and how to compare it
---
# Changing the shape and not the behaviour

**When.** The change moves, joins, splits or renames, and a user must not notice.

## Before

1. **Write what must stay the same:** results, errors, order, what is stored, what is sent, how long it takes when somebody depends on it.
2. **Cover it.** Break each of those on purpose and see a test fail. Where nothing fails, write the test now, against the code as it is. Types and format are not cover.
3. **When there is too much to cover by hand, record it.** Run the old code over many real inputs, keep what it gives, and compare the new one with that.
4. **Say the shape that you want:** what it would be if it were written today, knowing what is known. If it only adds a layer, or no branch and no invalid state goes away, do not do it.

## The move

1. Take away first: what nobody calls, a layer that only passes on, a check that is done twice.
2. One kind of move in each commit, with the tests passing after each. Never a move and a change of behaviour together.
3. If you find a fault, do not repair it here. Write it in your report, for the backlog. Its behaviour stays as it was.
4. The same edit in many places is work for a small program. Run it, read a sample of what it did, and look at what it left out.
5. A new name is searched as text too: in strings, settings, documents, data that is stored. The tools for renaming do not see those.
6. Move every caller, and delete the old way in the same change. Two ways to do one thing means that both go on growing.

## When it is seen

Take a picture of each state of the page before you touch it, with fixed data and a fixed size. Compare the pictures with a program and not by eye. Any difference is a failure until you can say why it is there. Do not edit the first pictures, or the program that compares, to make it pass.

**How to know that it worked.** The same tests pass on the base and on your branch, with no expected value changed. The recording or the pictures are equal. There is less to read in at least one place that people open often. If there is not, take the change back and say so.

Adapted from pstack, by Lauren Tan (MIT): refactoring, visual-parity, subtract-before-you-add, migrate-callers-then-delete-legacy-apis and redesign-from-first-principles. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
