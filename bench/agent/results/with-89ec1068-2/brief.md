# feat!: move the ajv option to schemaController.validatorOptions

The top-level `ajv` server option is removed in favor of `schemaController.validatorOptions`.


#### Changes

- `schemaController.validatorOptions` accepts the same shape as the former `ajv` option (`customOptions`, `plugins`, `onCreate`) and is passed to `compilersFactory.buildValidator`.
- The defaults and checks are applied by the schema controller, so they also run through `fastify.setSchemaController()`.
- Fastify throws the new `FST_ERR_AJV_OPT_REMOVED` error when the `ajv` option is still set, so users get a clear message instead of their options being silently ignored.
- `FST_ERR_AJV_CUSTOM_OPTIONS_OPT_NOT_OBJ` and `FST_ERR_AJV_CUSTOM_OPTIONS_OPT_NOT_ARR` keep their codes; their messages now refer to `schemaController.validatorOptions`.

#### Migration

```js
// before
fastify({ ajv: { customOptions: { removeAdditional: 'all' } } })

// after
fastify({ schemaController: { validatorOptions: { customOptions: { removeAdditional: 'all' } } } })
```

The messages are:
- `FST_ERR_AJV_OPT_REMOVED`: "The ajv option has been removed. Use schemaController.validatorOptions instead."
- `FST_ERR_AJV_CUSTOM_OPTIONS_OPT_NOT_OBJ`: "schemaController.validatorOptions.customOptions option should be an object, instead got '%s'"
- `FST_ERR_AJV_CUSTOM_OPTIONS_OPT_NOT_ARR`: "schemaController.validatorOptions.plugins option should be an array, instead got '%s'"


You are in the project's folder. Make this change completely: the code, the types, the documents and the tests. Work only in this folder, and don't look the change up online.

Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it.