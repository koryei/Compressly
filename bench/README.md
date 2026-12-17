# Does reading everything at once help?

A document says one thing and the code does another. To notice, you have to see both. This test measures who notices, using the same model (Savant) in three ways.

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
