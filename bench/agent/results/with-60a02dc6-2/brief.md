# feat!: move the serializerOpts option to schemaController.serializerOptions

The top-level `serializerOpts` server option is removed in favor of `schemaController.serializerOptions`.

#### Changes

- `schemaController.serializerOptions` is passed to `compilersFactory.buildSerializer`, so it also works through `fastify.setSchemaController()`.
- Fastify throws the new `FST_ERR_SERIALIZER_OPTS_REMOVED` error when `serializerOpts` is still set.

#### Migration

```js
// before
fastify({ serializerOpts: { rounding: 'ceil' } })

// after
fastify({ schemaController: { serializerOptions: { rounding: 'ceil' } } })
```

The message of `FST_ERR_SERIALIZER_OPTS_REMOVED` is: "The serializerOpts option has been removed. Use schemaController.serializerOptions instead."


You are in the project's folder. Make this change completely: the code, the types, the documents and the tests. Work only in this folder, and don't look the change up online.

Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it.