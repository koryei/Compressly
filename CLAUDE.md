# Compressly

A local IDE that gives an AI model a whole repository at once to shrink it, find security holes, or answer questions. Made for the SubQ Contextmaxxing contest. Current status and decisions are in [PLAN.md](PLAN.md).

## Rules
- Compressly has exactly three jobs: Shrink, Protect and Ask. Don't add a fourth. Shrink covers the code and the AI bill.
- The AI bill, the replay and the diet never keep or print conversation text. The compress hook is the one exception: it saves the full copy of a result it shortened next to the conversation, where Claude Code already keeps it. The rerun is a separate exception, only when someone asks for it: it keeps the requests, checks and results of past tasks in `~/.compressly/rerun` (only its owner can open it, likely keys removed, `--rerun forget` deletes it). None of that ever goes into this repository, not even a project's name. No screen adds ceilings together or says Compressly saved someone money.
- Never run `shrink --trial --yes` or `shrink --rerun run --yes` without the owner's say-so: the first spends real money, the second uses up their plan.
- No added packages. Node 22 or newer, plain JavaScript modules, plain HTML and CSS.
- Never edit the user's own folder. All changes go through `src/workshop.js`. The one thing that runs there is "Check now", which is the user's own command.
- Safety limits belong in `src/guard.js` as code, not only in the prompt.
- Every number on screen comes from the run itself. No invented figures.
- Run `node --test` before each commit.

## Where things are
- `bin/compressly.js` starts the window, or hands a job to `src/cli.js`, the terminal version. Its `--json` shape is a promise to other programs: add to it, don't rename.
- `src/mcp.js` is the same three jobs for coding agents. It calls `src/jobs.js` and has no logic of its own.
- `src/pace.js` keeps requests under SubQ's limits; `src/second.js` asks Snap whether quotes prove a claim; `src/fit.js` matches edits whose spacing differs; `src/syntax.js` spots broken code early; `src/repeats.js` and `src/unused.js` count copies and unmentioned names.
- `src/logs.js` reads Claude Code's logs as numbers only; `src/others.js` other AI tools, from T3 Code's usage summary; `src/prices.js` list prices (update `PRICES_READ_ON` with them); `src/waste.js` the waste rules; `src/bill.js` the Receipt; `src/steps.js` its short "do this first" list; `src/simulate.js` the replay; `src/diet.js` what a conversation starts with, and hiding unused skills; `src/describe.js` every plain-text screen; `src/images.js` picture sizes in tokens; `src/sentry.js` the Guard hook; `src/compress.js` the compress hook and `src/shorten.js` its rules; `src/switch.js` the one switch (`compressly on`, `off`, `status`) over the guard, the compress hook and the diet, with the before and after; `src/hookpath.js` where hooks find Node; `src/settings.js` the only code that changes Claude Code's settings; `src/trial.js` the model trial, with its limits in `src/guard.js`; `src/rerun.js` past tasks done again at three effort levels, `src/box.js` the closed box and relay they run in, `src/bridge.js` the box's end of that relay.
- `examples/` real results that were checked one by one.
- `src/server.js` local server and button actions; `src/jobs.js` the three jobs; `src/workshop.js` the separate copy; `src/guard.js` safety limits; `src/prompts.js` what the model is told; `src/model.js` talks to the provider; `src/repo.js` reads a project; `src/config.js` settings in `~/.compressly`.
- `web/` the screen. `pixels.js` draws the star, the numbers and the code map; `bill.js` draws the AI bill.
- `docs/` the website (one page, GitHub Pages from `main` /docs, live at https://koryei.github.io/Compressly/). Plain HTML and CSS; every number is copied from the README, so update both together.
- `brand/` the poster and the README banner. Same star, blue, typefaces and square pixels everywhere.

## Look
Near-black ground, one blue (#2B4BFF) that means "start here" or "removed", light serif when Compressly speaks, square corners, square pixels.
