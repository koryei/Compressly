# 45 mistakes in a well-known project's documents

[Fastify](https://github.com/fastify/fastify) is a popular web server for Node, with careful maintainers. We opened it in Compressly and asked:

> Where do the documents and the code disagree?

Compressly went through every part of the project (`--deep`). Each of the 24 looks saw all 389 files, 912,865 tokens by our count, and was responsible for a few of them. It took 47 minutes and cost $0.47 at list price, and 99% of the reading came from memory. All 227 quotes are really in the files.

It made 96 points. 15 said the same as another, which leaves 81. A different model (DeepSeek) then checked each one. It opened every line, and ran Fastify where it could.

| | |
|---|---|
| **Real mistakes** | **45** |
| Right, but minor or a matter of opinion | 34 |
| Wrong | 2 |

We ran Fastify ourselves for 29 of the 45, and all 29 hold. Some of them:
- `getSchema('toString')` should say there is no such schema. It returns a function.
- The `onRoute` hook is never told about the `GET` route Fastify adds at `/p/`, so a plugin that works through that hook misses it.
- The testing guide's example fails on its own first check.
- The example for overlapping parsers calls the first one, not the second.

[All 81 points, with every verdict](full-read.md), including the two wrong ones. [`full-read.json`](full-read.json) is the answer as it came. The last step, which puts what matters first and merges repeats, was added to Compressly after this run and applied to its answer.

## Next to a coding agent
We gave a coding agent (DeepSeek, in Mistral's Vibe) the longer question below. In three tries it listed 23, 20 and 13 cases, in 8 to 32 minutes. We checked the 23, and all of them are real. Ten of those are not among the 81, so neither finds everything. One of the ten is an example that stops Fastify from starting, which our quick look below did find. In the third try it also spent time waiting for Compressly, which is why agents now get an answer in time.

## The quick look: 19 mistakes

Before that, we tried one quick look, with a longer question:

> Where do the documents and the code disagree? List every case that would mislead someone who follows the documents: wrong defaults, wrong limits, options or commands that no longer exist or behave differently, wrong names. Only list a case when both sides are in the repository, and cite both the document line and the code line.

Savant read all 389 files at once, 912,865 tokens by our count. It took 15 minutes, cost $0.12 at list price, and came back with 19 disagreements. Each one quotes the document and the code.

**We then checked every one.** 18 were confirmed by running Fastify, and one by reading its settings. None was a false alarm.

| | The documents say | What really happens |
|---|---|---|
| 1 | `OPTIONS` and `DELETE` never use the catch-all parser | It runs |
| 2 | A badly formed address goes to the default route | Fastify answers 400 itself |
| 3 | A parameter that is too long goes to the not found route | Fastify answers 414 |
| 4 | Use `{ asString: true }` with the default JSON parser | The option is called `parseAs`, and the example rejects valid JSON |
| 5 | A stream gets the type `application/octet-stream` | It gets no type |
| 6 | `FST_ERR_CTP_EMPTY_JSON_BODY` means the JSON is not valid | Its description is swapped with the next error's |
| 7 | The error says "should have required property" | It says "must have required property" |
| 8 | Write a version strategy with `deriveVersion` | Fastify refuses to start. It needs `deriveConstraint` |
| 9 | The reply serializer runs only for status 2xx | It runs for a 404 too |
| 10 | `Content-Length` is not set when the payload becomes `null` | It is set to 0 |
| 11 | `validatorCompiler` is `null` before the start | It is `undefined` |
| 12 | A `TRACE` route can validate its body | Fastify refuses the route |
| 13 | A client error is answered with 400 | Headers that are too large get 431, and a timeout gets 408 |
| 14 | The project is formatted with StandardJS | It uses neostandard |
| 15 | `undefined` cannot be returned from a route | It can, and sends an empty 200 |
| 16 | `preSerialization` is not called for `null` | It is called |
| 17 | `decorateRequest` adds to the request's prototype | It adds to each request |
| 18 | `routeOptions.version` is the route's own version | It is whatever the visitor asked for |
| 19 | `reply.routeOptions` and `request.routeOptions` are the same object | A new object is made each time |

Number 2 is the mildest. The document describes the router Fastify is built on, and leaves out that Fastify changes it.

## Check it yourself
The commit is `87b14fe8c2320ec9cbb3c1c3e09a62f07640916f`.
```
git clone https://github.com/fastify/fastify && cd fastify
git checkout 87b14fe8c2320ec9cbb3c1c3e09a62f07640916f
npm install --omit=dev --ignore-scripts
cp <this folder>/*.cjs . && node full-read.cjs && node proof.cjs
```
[`answer.json`](answer.json) is the full answer of the quick look, with its quotes. The quote for number 5 points to line 299, where the same sentence is about buffers. The one about streams is on line 348. Compressly now tells equal lines apart.
