# fix(logger): route all internal log lines through LogController

Some internal log lines skipped the `logController` and called `*.log.<level>()` directly with the pino `(obj, msg)` signature. A custom controller could not take over those lines. This mattered most for users with a non-pino `loggerInstance`, such as winston, which expects `(msg, meta)`.

This PR adds an overridable `LogController` method for each of those lines and routes the call sites through `server[kLogController]`.

#### New methods

| Method | Replaces | Level |
|---|---|---|
| `onRequestAbortError(error, request, reply, metadata)` | `lib/route.js` onRequestAbort hook failure | error |
| `replyAlreadySent(error, request, reply, metadata)` | `lib/reply.js` `reply.send()` called twice | warn |
| `headersAlreadySent(error, request, reply, metadata)` | `lib/reply.js` "did you forget to `return reply`" | warn |
| `replyThenRejection(error, request, reply, metadata)` | `lib/reply.js` `reply.then` with no reject callback | warn |
| `streamHeadersAlreadySent(request, reply, metadata)` | `lib/reply.js` stream after `res.writeHead` (node and web streams) | warn |
| `streamPayloadNotClosable(request, reply, metadata)` | `lib/reply.js` stream payload has no destroy/close/abort | warn |
| `trailerError(error, request, reply, { trailerName })` | `lib/reply.js` trailer function error | debug |
| `notFoundInNotFoundHandler(request, reply, metadata)` | `lib/reply.js` `callNotFound` inside a 404 handler | warn |
| `fourOhFourFallback(request, reply, { router })` | `lib/four-oh-four.js` router fallback (likely Fastify bug) | warn ×2 |
| `promiseRejectedAfterSent(error, request, reply, metadata)` | `lib/wrap-thenable.js` | error |
| `headStreamError(error, request, reply, metadata)` | `lib/head-route.js` (node and web streams) | error |
| `onListenHookError(logger, server, error)` | `lib/hooks.js` onListen hook failure | error |
| `clientError(logger, server, error, label)` | `fastify.js` default `clientErrorHandler` | trace |
| `serverListening(logger, server, address, listenTextResolver)` | `lib/server.js` "Server listening at …" | info |

#### Behaviour

- With the default controller, every line has the same level, object and message as before.
- None of the new methods check `isLogDisabled()`. These lines ignored `disableRequestLogging` before, and they report misuse, failed hooks or possible Fastify bugs rather than routine request traffic. Each JSDoc and the docs table say this.
- The listen message has no signature problem, but it goes through the controller too. That way the controller owns all of Fastify's log output and can change the level, add structured data or suppress the line, which `listenTextResolver` cannot do.
- Nothing new is allocated when a request succeeds. Metadata objects are only created on their error paths.


You are in the project's folder. Make this change completely: the code, the types, the documents and the tests. Work only in this folder, and don't look the change up online.

Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it.