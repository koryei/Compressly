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

## Results
**Compressly did not help the agent on these tasks.** Both ways solved 5 of 10 runs. With Compressly the agent was much slower and used more tokens.

| Task | Solved without | Solved with | Minutes without | Minutes with |
|---|---|---|---|---|
| `6c14896e` Mark HEAD routes | 2 of 2 | 2 of 2 | 3 and 3 | 12 and 40 |
| `5d4c2335` Close things that clean up | 1 of 2 | 1 of 2 | 7 and 8 | 40 and 40 |
| `89ec1068` Move the `ajv` option | 1 of 2 | 1 of 2 | 7 and 8 | 22 and 40 |
| `60a02dc6` Move the `serializerOpts` option | 1 of 2 | 1 of 2 | 5 and 5 | 37 and 40 |
| `eb087582` One place for log lines | 0 of 2 | 0 of 2 | 7 and 12 | 40 and 22 |
| **All** | **5 of 10** | **5 of 10** | **median 7** | **median 40** |

| | Without | With |
|---|---|---|
| Runs stopped by the 40-minute limit | 0 | 6 (3 of them still solved) |
| Agent tokens read per run, mean | 9.5M | 12.4M |
| Agent steps per run, mean | 102 | 126 |
| All the changed documents updated | 9 of 10 runs | 10 of 10 runs |
| Compressly, all 10 runs | none | 261M tokens read, $5.02 at list price |

Every run is in [`results`](results), and [`results/summary.md`](results/summary.md) lists them one by one.

**Why it didn't help.** The tasks say what to change, and the agent's own tools (search, open, edit, run the tests) find the files fast. When it asked Compressly, an answer took minutes. In 7 of the 10 runs the agent asked for the "every part" mode and made 30 to 50 requests, and in the other 3 it asked once or twice. It then spent most of its 40 minutes waiting and asking again. The three runs that asked once or twice were the three fastest runs with Compressly (12, 22 and 22 minutes).

**One task can't be solved from its description.** In `eb087582` the team's type test requires one parameter of a new method to be the exact words `'header_overflow'`. The description doesn't say that. The agent's work passed 154 unit tests and 15 of the 16 type files. No run, with or without Compressly, solved it.

**What this doesn't show.**
- One agent and one model (DeepSeek Flash), two runs for each task and way. The agent itself varies: the same task was solved in one run and not in the next.
- These tasks name what to change. Compressly is built for questions where you don't know where to look, such as "where do the documents and the code disagree?". This test doesn't measure that.
- We didn't measure time to compaction, and the agent's own cost isn't in dollars, because Vibe reports $0 for this model. Tokens are the comparison.

## What went wrong, and what is missing
- **The grader was wrong at first.** A commit-message hook on the computer rejected the starting commit, so in most runs the test folder had no history, every file looked new, and the count of changed documents showed full marks. If the agent committed its own work, the saved diff was empty. Whether a run was solved comes from the tests and was never affected. We fixed the grader and recounted every run's documents and diff from its saved data (`summary.js`), so the numbers above are the recounted ones. The agent's runs themselves were unchanged, apart from the baseline commit that exists in the last few.
- **Runs stopped by a limit on our side.** The first batch of runs with Compressly was cut off by a 2-hour limit on our computer's background task. Two runs of `5d4c2335` were stopped partway and the two of `6c14896e` never started. We ran those four again from the start. The stopped runs' files are in `results` with `killed` in their names.
- **Runs lost overnight.** An earlier set of runs was lost when the computer slept and its temporary folder was cleared. Every run above was done again today, so none of the lost ones are mixed in.
- **The 40-minute limit.** Six runs with Compressly hit it. They are graded on what the agent had done at that moment, and three were solved anyway.
- **Not every run used the same copy of the runner.** The grader fix was merged while the batches were running, so later tasks used the fixed one. Whether a run was solved doesn't depend on the part that changed.

## Run it
```
node bench/agent/run.js with|without <task> --fastify <full clone of Fastify> --out <folder>
```
It needs `vibe` and, for the "with" runs, a Compressly that is already set up.
