# Does Compressly help a coding agent?

The same agent makes the same five changes to [Fastify](https://github.com/fastify/fastify), with and without Compressly. Fastify's own tests decide whether each change works.

## The tasks
Five changes the Fastify team really made. We didn't pick them by hand: they are the five newest changes, as of December 16, 2026, that touch the code, the types, the tests and the documents together. Changes like that are spread across a project, so it's easy to miss a place.

The agent gets the project as it was just before the change, and the team's own description of what to do. We took out the parts about tests and the links, and added the exact error messages where the tests check them. The texts are in [`tasks`](tasks).

| Task | Files the team changed |
|---|---|
| `5d4c2335` Close things that know how to clean up after themselves | 5 |
| `6c14896e` Mark HEAD routes that were made automatically | 5 |
| `eb087582` Send every log line through one place | 16 |
| `89ec1068` Move the `ajv` option | 22 |
| `60a02dc6` Move the `serializerOpts` option | 17 |

## The two ways
| Way | What the agent gets |
|---|---|
| **Without** | The task and its usual tools: search, open, edit, run commands. |
| **With** | The same, plus Compressly, and this: "Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it." |

The agent is Mistral Vibe with DeepSeek Flash, at the same settings both times. A run stops after 40 minutes.

## Rules, written before the first run
- A task is **solved** when every test the team changed for it passes, and so do the project's type tests. The agent never sees those tests.
- We checked the tests first. For every task they fail before the team's change and pass after it.
- We also count how many of the team's document files the agent changed, because tests can't see a document that was forgotten.
- Each task runs twice each way, 20 runs in all. Every run is published, whichever way wins.
- A run that breaks for a reason outside the agent, such as a lost connection, is run again, and we say so.
- A run where the agent looked up the real change online doesn't count, and is run again.
- We report the tokens the agent read and wrote, its steps, the time and the price, with any helpers it starts counted in. Compressly's own tokens and price are added to its side.

## Run it
```
node bench/agent/run.js with|without <task> --fastify <full clone of Fastify> --out <folder>
```
It needs `vibe` and, for the "with" runs, a Compressly that is already set up.
