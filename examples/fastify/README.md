# 19 mistakes in a well-known project's documents

[Fastify](https://github.com/fastify/fastify) is a popular web server for Node, with careful maintainers. We opened it in Compressly and asked one question:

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
cp <this folder>/proof.cjs . && node proof.cjs
```
[`answer.json`](answer.json) is Savant's full answer with its quotes. The quote for number 5 points to line 299, where the same sentence is about buffers. The one about streams is on line 348. Compressly now tells equal lines apart.
