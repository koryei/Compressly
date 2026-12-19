# feat(route): identify generated HEAD routes in onRoute

Expose `isGeneratedHeadRoute` on the route options passed to `onRoute` hooks. This gives plugins an authoritative way to distinguish automatically generated HEAD routes from explicit HEAD routes without inferring their origin from URLs, prefixes, and constraints.

The flag is `true` only for HEAD routes generated from GET routes, including prefixed trailing-slash aliases. Explicit HEAD routes and combined GET/HEAD declarations remain `false`.


You are in the project's folder. Make this change completely: the code, the types, the documents and the tests. Work only in this folder, and don't look the change up online.

Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it.