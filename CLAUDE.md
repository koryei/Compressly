# Compressly

A local IDE that gives an AI model a whole repository at once to shrink it, find security holes, or answer questions. Third entry for the SubQ Contextmaxxing contest. Current status and decisions are in [PLAN.md](PLAN.md).

## Rules
- No added packages. Node 22 or newer, plain JavaScript modules, plain HTML and CSS.
- Never edit the user's own folder. All changes go through `src/workshop.js`. The one thing that runs there is "Check now", which is the user's own command.
- Safety limits belong in `src/guard.js` as code, not only in the prompt.
- Every number on screen comes from the run itself. No invented figures.
- Run `node --test` before each commit.

## Where things are
- `bin/compressly.js` starts the server and opens the window.
- `src/server.js` local server and button actions; `src/jobs.js` the three jobs; `src/workshop.js` the separate copy; `src/guard.js` safety limits; `src/prompts.js` what the model is told; `src/model.js` talks to the provider; `src/repo.js` reads a project; `src/config.js` settings in `~/.compressly`.
- `web/` the screen. `pixels.js` draws the star, the numbers and the code map.
- `brand/` the poster.

## Look
Near-black ground, one blue (#2B4BFF) that means "start here" or "removed", light serif when Compressly speaks, square corners, square pixels.
