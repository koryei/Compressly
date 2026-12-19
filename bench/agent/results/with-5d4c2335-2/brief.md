# feat(hooks): support disposables in onClose hook

## What

Enables `fastify.addHook('onClose', disposable)` to accept `AsyncDisposable` and `Disposable` objects implementing `Symbol.asyncDispose` or `Symbol.dispose` (ECMAScript Explicit Resource Management), and ensures non-function, non-disposable handlers throw Fastify's standard `FST_ERR_HOOK_INVALID_HANDLER` error.


## Why

With Explicit Resource Management supported natively in modern Node.js and TypeScript, services and database clients often implement `Symbol.asyncDispose` or `Symbol.dispose`. Previously, passing such an object to `fastify.addHook('onClose', resource)` resulted in an unhandled `TypeError: fn.bind is not a function`.

Supporting disposables directly in `onClose`:
- Simplifies registering resources that should be disposed on server shutdown (e.g. `fastify.addHook('onClose', dbClient)`).
- Awaits `[Symbol.asyncDispose]()` or invokes `[Symbol.dispose]()` cleanly during the `avvio` shutdown sequence.
- Standardizes validation error reporting using `FST_ERR_HOOK_INVALID_HANDLER` when an invalid value is provided.


You are in the project's folder. Make this change completely: the code, the types, the documents and the tests. Work only in this folder, and don't look the change up online.

Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it.