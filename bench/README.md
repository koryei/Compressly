# Does reading everything at once help?

A document says one thing and the code does another. To notice, you have to see both. This test measures who notices, using the same model (Savant) in three ways.

## Results
| | Runs | Found, of 43 | Proved with the right code file | Time | List price |
|---|---|---|---|---|---|
| **Whole** | 3 | 38, 37, 37 | 36, 35, 36 | 31, 42, 40 min | $0.47, $0.49, $0.35 |
| **Search** | 2 | 35, 37 | 27, 30 | 16, 11 min | $0.20, $0.21 |
| **Parts** | 1 | 0 | 0 | 33 min | $0.37 |

**What it shows.** Seeing everything did not find clearly more: Whole found 37 or 38, Search 35 or 37, and one run of each found 37. The difference is proof. Whole named the right code file for 35 to 36 mistakes in every run, and Search for 27 to 30. Search often noticed that something was off but pointed at another file.

**What it costs.** Whole took two to four times as long and cost about twice as much.

**What it doesn't show.**
- These are planted mistakes in one project, so it says nothing about other projects.
- Each way was run two or three times, which is enough to see that the proof gap held, not to put a number on it.
- Parts could only score zero. The pieces follow the order of the files, and none held a changed document next to the code that proves it. It shows why cutting a project up is a bad idea for this question, not how good the model is.

**Other reports.** Whole made 8, 10 and 16 reports about things we didn't plant, and Search made 6 and 10. We read the ones from the first run of each way against the source. None was plainly wrong, and two were arguable. Most are real mistakes in Vite's documents, such as a page that says updates run one after another when the code runs them side by side. We didn't read the others.

## What went wrong, and what is missing
- **A stopped first run.** The first Whole run was stopped by a 30-minute limit on our side, after 11 of its 13 requests and before it saved a result. We ran it again with the same code and settings. The three Whole runs above are the three complete ones.
- **A lost run.** A third Search run was cut short when the computer went to sleep and the connection dropped, so there are two Search runs, not three.
- **Missing files.** The result files of Whole runs 2 and 3 and of Search run 2 were in a temporary folder that was cleared. Only the first run of each way is saved in [`results`](results). The numbers for the others are from the output printed when each finished, as recorded in `PLAN.md` that day. You can't check them against files here, so weigh them less.

The full answers of the saved runs are in [`results`](results).

## The test
1. Take a public project with its documents and code together: [Vite](https://github.com/vitejs/vite), about 1.7M tokens.
2. Change facts in its documents so they no longer match the code, such as a default value or a file name. Each change is small and believable. The list is in `vite.json`, with the line of code that proves each one.
3. Ask for every place where the documents and the code disagree.
4. Count how many of the planted changes are reported.

The facts were collected by another model (DeepSeek) using ordinary text search, so they don't favour reading everything at once. It proposed 48. Five were dropped before the first run: in one the changed document was still true, in one no line of code decided it, and in three the changed line also appeared elsewhere in the same document. That leaves 43. The code is never changed.

## The three ways
| Way | What each request sees |
|---|---|
| **Whole** | Every file in the project. Only the documents to check differ between requests. |
| **Search** | The same documents, plus the code that a text search finds for each section of them, up to 100K tokens. |
| **Parts** | The project cut into pieces of up to 100K tokens, one piece per request. |

Whole and Search get the same documents, about 12K tokens at a time, in the same number of requests. We tried four sizes without asking the model anything and kept the one that suits Search best: there it puts the proving line in view for 30 of the 43 facts. Parts needs more requests, because the pieces have to cover the project. The model, its effort setting and the question are the same.

## Rules, written before the first run
- A planted change counts as **found** when a report quotes the changed words, from the changed line, in the right document.
- It counts as **proved** when the report also quotes a line from the right code file.
- Reports about anything else are counted separately. They may be real mistakes in the project or false alarms, and we don't score them without checking each one.
- A request that fails is tried again once. If it fails again, its documents count as missed.
- Every result is published, whichever way wins.

**Added after the first run of each way, before any other.** Whole found 38 and Search found 35. One run can't tell that from luck, so Whole and Search each run twice more, with nothing changed. All three runs of each are published, and we compare the totals.

## Run it
```
node bench/run.js whole|search|parts --in <vite folder> --out result.json
```
It needs `SUBQ_API_KEY`. Vite has to be at the commit named in `vite.json`.
