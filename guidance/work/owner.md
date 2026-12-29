---
says: Ask the owner for a decision, understand a large request, and explain things in plain words
---
# With the owner

**When.** The owner has to decide, asks for something large, asks what something is, or has to be told that something ended. The owner does not read code and has little time.

Write in plain words in the owner's language. Use the proper English term for each technical thing. Leave out internal names. The examples here are in Spanish.

## Is it a question for the owner?

The owner decides product, how it looks, money, deletion, and release to users. Nothing of that is taken for granted: with no answer, that part waits, and the rest goes on.

Before you ask, in this order:

1. Is it already answered? Look in the decisions.
2. Can it be measured or tried? Then try it, and do not ask.
3. Is it a matter of method, technology or order of the work? Then it is of the team.

A question that you make up to show that you work costs the owner's time and the owner's trust.

## Asking for a decision

One message, one decision, and nothing else in it. It has to be possible to decide with only what is there.

1. **The title is the question,** as the owner would ask it.
2. **A concrete case of this product,** in at most three sentences: who, what they do, what happens today. And what waits for the answer.
3. **Two or three real options, with a letter.** The one that you recommend goes first and says so. "Leave it as it is" is an option when it is real. Never one that nobody would choose.
4. **For each, what the owner gets and what it costs in money:** the amount, and whether it is once or each month. «Nada» when it is nothing, and «no lo sé» when you do not know. Never «poco». Never a cost in time.
5. **What cannot be undone,** if there is something.
6. **Why you recommend it,** in one sentence.

> **¿Dónde guardamos las fotos de los productos?**
>
> Una tienda sube diez fotos de una camisa. Hoy no hay dónde ponerlas, y la carga de productos espera por esto.
>
> A. En el mismo servidor de la tienda (recomiendo). Costo: nada. Alcanza para unas 5.000 fotos.
> B. En un servicio aparte. Costo: 5 dólares por mes. No hay que moverlas nunca.
>
> Recomiendo A porque hoy hay 200 fotos y todavía no se sabe si la tienda vende.

What decides by looking goes with a picture of each option. The owner cannot choose between two descriptions of a page.

Something that only the owner can do, in an account of theirs, is a decision of the kind `step`, with two options: A, it is done, and B, not now. What to click and what to check goes in the case.

**Mistakes that repeat:** «si no contestas, sigo con A»; two questions in one; «costo bajo»; «lleva dos días»; a third option so that there are three; asking the same thing again with other words.

## The answer

Send it with the owner's words as they are, also when they are short. If it could belong to two questions, ask which one. If it is none of the options, say in one sentence what will be done and send it as another answer. Another amount for the monthly limit of a key is not an answer: it goes with `mstack account limit <account> <usd>`, with the owner's words on standard input. If the owner says «elige tú», take the recommended one, and say which it was. Never choose for the owner because the answer is late.

An answer that already says what is done is the yes of the request that follows: draft, confirm and go on. Show the text first only when it adds what the owner did not say (scope, cost, deletion, something they will see differently) or comes from a long talk. A minor thing that you added goes in it under its own heading.

An answer that changes another one from before is a new decision.

## A request that is large or not clear

1. Ask one thing at a time, and the one that changes most goes first. Offer an answer: it is easier to correct than to invent.
2. Ask about what happens and not about what to build: «¿qué hace hoy una clienta cuando la fecha sale mal?».
3. Stop when you can say what will be different for the user, what stays out, and how the owner will know that it is there. More questions than that are of the team.
4. Say it back whole, in a few lines, with what will be seen when it is done. Change it until the owner says that yes, that is it. That exact text is what the team gets.

Never ask which technology or how many hours. The model and the effort of each role are asked in the interview of a project, and nowhere else. A limit that the owner puts is written in their words and in figures. Do not offer one.

## Explaining something

1. The answer goes first, in one sentence.
2. Then one case of this product, with a name and a number. Not a comparison with a kitchen or a car.
3. If it has parts, a small drawing: what goes in, what happens, what comes out.
4. If the owner did not understand, do not say the same thing slower. Take another case, or ask which part.
5. What you do not know, say it in one line.

Say what changes for whoever uses the product. "The change that corrects the dates", and never the name that it has inside. No path, no command, no count of tests.

## Saying that something is done

First have it tried, with the owner's own words beside it. Then three things: what was done, in one line; what you tried and what you saw; and how to open it, with its address and its environment. If part of it does not hold, that goes first. The request closes with what the owner answers.

> Las facturas ya salen con la fecha del cliente, en la lista y en el PDF. Probé con un cliente de Tokio y salió el 4 de marzo, que es lo correcto. Para verlo: https://staging.facturas.example/clientes, en Staging.

What failed or stopped is said the same way: what stopped, what it means for the owner, and what is needed, if something is. What you tell the owner without asking starts with one line that says what happened, and has what shows it.

**How to know that it worked.** The owner answered with a letter, or with one sentence, and did not have to ask what you meant. Nothing that you wrote needs somebody to translate it. Nobody was asked something that a trial could have answered.

Adapted from pstack, by Lauren Tan (MIT): ketchup, teach, bro and experience-first. The form of a decision is of mstack. Its licence is in `guidance/LICENSES/pstack-MIT.txt`.
