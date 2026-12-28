---
says: Decide the shape of a module, a public interface or anything that other files will copy
---
# Deciding a shape that others will copy

**When.** You add a module, a public interface, a table, or the first of something that will have many.

Whoever comes next sees only the files that they opened, copies the closest example, and takes the shortest way that compiles. Choose the shape in which that comes out right.

## The steps

1. **Know what is around it.** Read what it will touch, and why that has the shape that it has: the skill `understand`.
2. **Write how it is used first.** Three real calls, as you would like to write them. The types come from there.
3. **Draw it twice.** Two shapes that really differ, each with its types, its functions with no body, and what each part owns. If the second is the first with other names, it does not count.
4. **Pass both through the signs below,** and choose the one that hides more behind less.
5. **Write the bodies.** What you had to change of the drawing is news. Ask whether the drawing was wrong or you are doing more than the goal asks.

## Signs of a wrong shape

- **Wide and thin.** Callers call three functions in order to do one thing, or an option says which step inside to skip. To use it you have to read it.
- **The same secret in two places.** A format, a rule or a name of the storage is known by more than one module. Changing it means looking for the others.
- **Cut by order and not by subject.** "Load", "validate", "save" repeat the same knowledge three times. What knows one thing goes together, even if it runs at different times.
- **It only passes on.** A function that calls another with the same arguments. Take it out, unless it adds a rule.
- **Two owners.** Two places write the same data. Give it one.
- **Two ways to do one thing.** Each finds followers. Leave one, and move the callers in this change.
- **The inside can be imported.** Then somebody will. Close it, so that the build fails.
- **Lists that are kept equal by hand.** Make one from the other, or make the build fail when they differ.

## When to start again

One odd case does not condemn a shape. These do, when they repeat: the same detour in places that have nothing to do with each other, types that need to be forced, fields that are "optional" and always there, a lock that the drawing said was not needed, callers that must know the rules of the inside. Do not patch it. Draw it again as if what you know now had been known on the first day. The new one should be smaller.

If the new shape changes what was decided in an architecture, show what rules it out, and stop.

**How to know that it worked.** The next one of its kind can be added in one place. Deleting it would leave no trace in other modules. Somebody who reads only its public part can use it.

Adapted from pstack, by Lauren Tan (MIT): architect and its design red flags, minimize-reader-load and redesign-from-first-principles. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
