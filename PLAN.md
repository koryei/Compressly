# Compressly: plan

# Part 5: Which past tasks needed the dearer setting? (started Dec 25 2026)

**Goal.** Answer one question from a person's own work: which of my AI tasks would have gone just as well on a cheaper setting? It is part of Shrink, not a fourth job. `compressly shrink --rerun find|run|result|forget`, in `src/rerun.js`.

- **A task needs a request, a starting commit and a hidden check.** The check must fail on the starting code and pass on the known good result, or the task is not used. It is written before any rerun.
- **Same model, three effort levels** (low, medium, high), because effort is the setting people change most easily. High is what the other two are set beside.
- **One try each, then up to three where the settings disagree.** Runs that Claude Code itself broke, or that the plan's limit cut short, don't count as tries. A sign test over tasks says how sure the result is.
- **A separate exception to "never keep conversation text"** (owner's decision, Dec 25 2026). A task can't be done again without its request. So the rerun is opt-in, keeps its text in `~/.compressly/rerun` (mode 700), takes out likely keys, and has `forget`. The bill, the replay and the diet still keep numbers only.
- **A closed box, not a list of patterns.** The trial gives the model no shell. The rerun does, because real tasks need one, so it runs in bubblewrap with no network. A relay outside adds the sign-in and only passes on messages to Claude models.
- **The project's history is left out of the copy**, because later commits hold the answer. For the same reason the switch comparison leaves out Compressly's own tasks: with the switch on, Compressly's program is in the box.
- **`find` drafts requests from commit messages.** The request a person really typed is often "go for it", with the meaning spread over a long conversation. A draft has to be read, and completed with any name its check needs.
- **Status (Dec 25 2026): parked to spare the plan.** Ten tasks are proved and the first runs are done. `--rerun run --yes` goes on where it stopped. The switch comparison comes after that.
- **Not done yet:** a normal Claude Code sign-in (only `ANTHROPIC_BASE_URL` with a token works), Macs, and the window.

# Part 4: One switch, and proof (started Dec 24 2026)

**Goal.** Useful to anyone without learning a flag. `compressly on` turns on the guard, the compress hook and the diet together; `compressly status` shows what is on and the work before beside the work since; `compressly off` undoes it. The window has the same switch in the AI bill tab. It is a switch over Shrink, not a fourth job.

- **Skills are the careful part.** The switch keeps any skill the person's own rules name, and hides nothing when that would free no room. On the home server the rules name 71 unused skills; keeping them takes the estimate from about 5,500 tokens to zero. So the switch hides nothing there, and `--diet --apply` was run by hand (223 hidden, owner's choice, Dec 24 2026).
- **The comparison** needs 3 days of AI work on each side. Conversations that began before the switch are left out of "since", because hooks and skill lists are set when a conversation starts. It shows cost per 100 requests, not per day, because days differ more. It never says why something changed.
- **One model at a time (Dec 28 2026).** The first real comparison looked like a 12% cheaper 100 requests only because more of the work went to a cheaper model: with each conversation counted for its main model, Opus 5.6 cost 24% more per 100 requests and Sonnet 5.6 13% less. Each model now needs 3 conversations on each side, and there is no mixed figure on screen. Conversations started about 7,500 to 8,100 tokens smaller on both.
- **Where the lost saved copies came from (home server, Dec 24 to 28).** All work goes through a local proxy with two accounts. When it moved a conversation to the other account, the copy was lost 22 of 25 times, 19 of them because the first account was unavailable. Those were about 40% of the re-saved tokens. The rest are not explained: many sent exactly the same request start to the same account. The rate also rose with Claude Code 2.1.357, before the proxy, but on only 5 cases, so that is a lead and nothing more. Nothing points to Compressly's hooks.
- **On since Dec 24 2026 on the home server.** Read `compressly status` after three days of work.
- **"Do this first" sits on top of the bill** (`src/steps.js`): at most two settings to change once and two habits, each with a figure the bill already holds. Anything under half a percent of the bill is left out.
- **Try before installing:** `npx github:koryei/Compressly bill` shows the bill with no install and no key. `compressly bill` is only a short name for `shrink --bill`. The hooks refuse to turn on from that temporary copy, because npm can delete it.

## What to build next (measured Dec 24 2026, home server only, each logged item counted once)
- **What Claude writes.** 69% of the text in its commands and edits is long shell scripts: 42% Python or Node scripts, 27% files written from the shell. Claude's own Edit tool was used 17 times. Whether edits made another way would be shorter is not known, so measure that before building anything.
- **What the shell brings back.** 94% of that text comes from commands that read files. Half comes from commands that read several files at once, about 8,600 characters each. Only 5% of the lines were already in the conversation, so Claude is mostly reading code that is new to it, not repeating itself.
- **A map of the project, sent with every conversation: decided against (Dec 24 2026).** It looked cheap here: a 3,000-token map would have cost $0.97 over these logs, against up to $56.79 for shell and Read results, so preventing 1.7% of that reading would have paid for it. But the evidence is that it doesn't prevent reading.
  - ["Evaluating AGENTS.md"](https://arxiv.org/abs/2602.11988): files written by a model, most with an overview, did not improve results and raised cost by 20 to 23%. The paper's own heading is "Context files do not provide effective overviews".
  - ["On the Impact of AGENTS.md Files"](https://arxiv.org/abs/2601.20404) disagrees in part: 16.58% fewer output tokens on 124 pull requests.
  - What did cut tokens was code structure looked up only when needed: 17 to 26% fewer on SWE-bench Pro, with about as many tasks solved, but more tokens on writing tests ([paper](https://arxiv.org/abs/2611.07286)). Another study saw fewer steps but no clear change in cost per task ([paper](https://arxiv.org/abs/2606.22417)).
  - Our own agent test in Part 1 found no gain either. If this is picked up again, build the lookup, not the map, and test it with paid runs first.
- **Hooks name a Node that survives an upgrade** (`src/hookpath.js`). Node's own path often holds its version number, and an upgrade deletes it.
- **A diet for each project**, for MCP servers and skills. On these logs doop's instructions and tool names add about 2,400 tokens to every request, and it was never called.
- **A note before a break.** The replay puts it at $10.16 of $217.80, but only when the note is written before leaving.

# Part 3: Cut what is sent, not just count it (started Dec 22 2026)

**Goal.** Show what every conversation starts with, try changes on the person's own logs for free, and offer two opt-in, reversible fixes. Still three jobs: everything is under Shrink. Never "change model". Never "Compressly saved you $X".

| Command | What it does |
|---|---|
| `compressly shrink --bill` | Also shows what each conversation starts with, which tools fill it, pictures, and what the output was |
| `compressly shrink --simulate [--days 30] [--json]` | Replays your own logs with one change at a time |
| `compressly shrink --compress on\|off\|status` | A Claude Code hook that shortens very large results before they are saved, and keeps the full copy |
| `compressly shrink --diet [--keep a,b] [--apply\|--undo] [--json]` | Which skills, rules and MCP servers fill the start. Changes nothing without `--apply` |

## What was checked first (Dec 22 2026, home server, Claude Code 2.1.355)
- **The skill list is smaller than the files suggest.** 255 skills have 111 KB of descriptions, but Claude Code caps the list (1% of the context window). The logs show 29,058 characters, about 7,000 tokens. So sizes come from what the logs say was sent, and hiding a few skills saves nothing while the list is still over its cap.
- **`skillOverrides` is a documented setting** that hides a skill from Claude but keeps `/name` working. The diet uses it. No skill file is moved or edited.
- **Pictures cost `ceil(w/28) x ceil(h/28)` tokens** (Anthropic's vision page). Claude 4.7 and later shrink a picture to 2,576 px and 4,784 tokens; older models to 1,568 px and 1,568 tokens. The older `w x h / 750` rule is gone.
- **Large Bash results here are nearly all file reading**: 276 of 289 over 8,000 characters. Shortening those makes Claude ask again, so the hook leaves them alone.
- **The hook contract**: `hookSpecificOutput.updatedToolOutput` replaces a result and must keep the tool's own shape. A failed command goes to another event and can't be rewritten.
- A folder under `.t3/scratch` is named after the person's first words, so it is shown as "T3 Code scratch".

## Contracts
```js
// src/images.js (pure)
export function pictureSize(base64)                    // -> [width, height] or null. PNG, JPEG, GIF, WebP. Never throws
export function pictureTokens([w, h], model)           // -> tokens after the model's own downscaling
export function shrunk([w, h], longest)                // -> [w, h] with the long edge at most `longest`, same proportions
// src/shorten.js (pure: no files, no clock)
export function shorten({ tool, input, response })     // tool = Claude Code's tool name; response = tool_response in its own shape
  // -> null (leave alone) or { response, before, after, kind: 'log'|'page'|'data' }; same shape, before/after in characters
  // response contains FULL_COPY wherever the path of the full copy belongs, at least once
export const FULL_COPY                                  // a placeholder string the hook replaces by the saved path
export function fullText({ tool, response })            // the complete text to save, or '' when there is none
export function shortenLogged({ tool, input, text })    // the same rules for a result as logged (plain text) -> characters afterwards, or null
// src/logs.js   readLogs({ folders, since, until, projectRoot, replay = false }) also returns
  charsPerToken, ratioMeasured                          // measured from these logs, see Rules. Every text size below uses it; ratioMeasured is false for the guess of 4
  skills                                                // Map name -> times used (Skill calls, and reads of skills/<name>/SKILL.md)
// Request also has:
  start: { tokens, parts: [{ kind, name, tokens, count? }] } // count = how many skills the list named. The same object for every request of a session (and side): the first answer's context
         // less the person's first message. kind: 'skills'|'rules'|'mcp'|'tools'|'agents'|'system'. name: '' or a server or rules-file name (no folder).
         // parts hold only what the logs itemise. null when the first answer isn't in the logs
  wrote: { replies, thinking, calls }                   // output tokens. thinking is Claude Code's own count (usage.output_tokens_details.thinking_tokens);
         // the rest is shared between replies and calls by length. Without that count all three are estimated by length
  summary                                               // with compacted: the summary's size in tokens, when the logs hold it
  added: [{ tool, tokens, file?, pictures?, short? }]   // tool = 'Bash', 'fizzy (MCP)', 'Pasted picture'...; tokens includes pictures;
         // pictures = [[w, h]]; short = tokens after shorten(), only with replay: true
// src/waste.js   also exports
export function frontCost(request, tokens)              // dollars this request paid for its first `tokens` tokens: read first, then saved, then plain input
// Report also has:
  start: null | { sessions, tokens, smallest, largest, dollars, share, parts: [{ kind, name, tokens }], other } // main conversations only; tokens = median;
         // parts from the newest conversation, `other` = its tokens not itemised
  tools: [{ tool, results, tokens, dollars }]           // dearest first; dollars is a rough upper limit, like files
  pictures: { count, tokens, dollars }                  // rough upper limit
  outputs: { replies, thinking, calls, other }          // dollars, adding up to parts.output
  // waste gains the ceiling id 'pictures'
// src/simulate.js
export function simulate(requests, { since, ratioMeasured }) // pure -> { dollars, unpriced, scenarios: [{ id, title, what, catch, changes, dollars, after, difference, share }] }
         // difference = dollars - after: positive costs less, negative costs MORE and is shown as such
export async function makeSimulation({ days, now, env })// -> { job:'shrink', kind:'simulate', status:'done', days, pricesReadOn, from, to, requests, dollars, unpriced, ratioMeasured, scenarios, skipped }
// src/settings.js  (one safe way to change Claude Code's settings.json; used by guard, compress and diet)
export async function readSettings(env)                 // -> { file, target, text, settings }
export async function changeSettings({ env, owner, change }) // owner 'guard'|'compress'|'diet'; change(settings, note, file) edits both in place -> { file, changed, settings }
         // the note is that owner's own memory of what it added; an emptied note means "nothing of mine is left"
// src/compress.js
export async function setCompress(mode, { env })        // 'on'|'off'|'status' -> { on, file, changed }
export async function runCompressHook({ input, output, env }) // `compressly hook compress`
// src/diet.js
export async function makeDiet({ days, now, env, keep }) // -> { job:'shrink', kind:'diet', status:'done', mode:'plan', activeDays, days, ratioMeasured, start,
         //  skills: { installed, listed, tokens, unused: [{ name, tokens }], tooNew, used: [{ name, times }], saves: { tokens, dollars } }, rules: [{ name, scope, tokens }], servers: [{ name, tokens, calls }], applied }
export async function applyDiet({ env, keep, days, now }) ; export async function undoDiet({ env }) // -> { ...plan, mode, file, changed, hidden: [names] }
// src/describe.js   every plain-text screen: describeBill, describeSimulation, describeDiet
```

## Rules
- **Text sizes are measured, not guessed.** Four characters per token is far too low for current models. For each request that mostly added tool results, characters added are divided by how much the conversation really grew. The median of those is the person's own ratio (about 2.3 on the home server). With fewer than 20 such requests it stays 4, and the screens say sizes are likely low.
- **Cost of the start.** For each request the first `start.tokens` tokens are charged as read, then as saved, then as plain input, never more than the request had. That covers first requests, returns and compactions with one rule.
- **Simulator.** One change at a time against the same logs. Removed old tokens come off what was read first, then off what was saved. Removed new tokens come off what was saved. A real compaction resets what was removed. The assumption behind each result is printed with it, and a change that would have cost more says so.
  | id | Change |
  |---|---|
  | `start` | Each main conversation starts with at most 25,000 tokens |
  | `pictures` | Pictures at most 1,000 px on the long edge |
  | `compress` | The hook's own rules, run on each result while reading the log |
  | `lean` | No skills list, MCP instructions or MCP tool names: the most a diet could take off |
  | `fresh` | A new conversation after every pause over an hour, with a 2,000-token note asked for before leaving |
  | `compact-150`, `compact-200`, `compact-300` | Compact at that size, at the person's own median size after a compaction, paying for each summary |
- **Hook.** Nothing under 12,000 characters. Never file reading, never a failed or unknown shape, never a result Claude Code already saved elsewhere, never text that isn't JSON from an MCP server. The full copy goes in the conversation's own `tool-results` folder, which Claude may read and Claude Code tidies. If that copy can't be written, nothing is shortened. Any surprise means silence.
- **Settings.** The three features can go on and off in any order. When none is left and the settings mean the same as before the first one, the original file goes back byte for byte.
- **Shortening.** In logs and pages every line of the original is there word for word or inside a mark with its line numbers. A log line may only go when its shape repeats at least 8 times and nothing in it looks like a failure or names a place in a file; if what stays doesn't fit, nothing is shortened. Only commands that surely build, test or install count as logs. Records are only called "same as above" when the originals are identical.
- **Diet.** Hides only skills the logs never show in use, and never one the person already set. A skill needs 3 days of logged work since it arrived before it is judged. Rules files and MCP servers are listed, never touched.

## What the reviews changed
- 4 characters per token was wrong, so "upper limits" weren't. Now measured (above).
- Half the output was shown as "not itemised" though the logs count thinking exactly. Now used.
- `fresh` assumed the note is written before leaving. It now says so, and what asking on return would cost.
- A skill the person typed as `/name` looked unused. Typed commands now count.
- The first shortening rules blanked CRLF logs, dropped failing tests and called different records the same. They were rewritten around the rule above, with tests that rebuild what was left out.
- A second attack on the rewritten rules found errors with unusual wording inside the cuts. The default was flipped: a one-off line now always stays. Fields holding ticks, strike-throughs or mentions in HTML are kept. Both cost some of the gain ($2.64 became $1.91 on the same three days), which is the right trade.
- A second check of the numbers, with separately written code, matched every figure. The diet now says what its saving assumes.

## Done means
- [x] `node --test` passes; planted secrets never appear in any output.
- [x] Two reviewers who wrote none of it: one on the numbers, one on safety.
- [x] The hook seen working in a real Claude Code session against a stand-in API.
- [x] Pull request #17 merged on top of #16.

---

# Part 2: Shrink the AI bill (started Dec 21 2026)

**Goal.** Show people what their AI coding wastes, help them fix it, and check whether it worked. Shrink now covers two things: your code, and your AI bill. There are still exactly three jobs.

**Why.** Compressly did not help a coding agent finish real changes (Part 1). Measured on the owner's own Claude Code logs (about two days, 1,027 requests, about $121 at API list prices, nearly all one session): re-reading the conversation 33%, new content saved to the cache 29%, output 21%, cache rebuilt after compaction 9%, cache rebuilt for other reasons 6%. Removing every byte of command output would save about 12%. The same tokens on Sonnet would cost 48% less. This is one computer and not an average, so it is never used as a promise. A review later found that Claude Code's own totals were about 10% higher, because it doesn't log every call; the finished bill includes them ($153 for the same two days, by then 1,240 requests).

## What gets built
| Command | What it does | Spends money? |
|---|---|---|
| `compressly shrink --bill [--days 30] [--json]` | **Receipt.** Reads local Claude Code logs, prices them, names each kind of waste with its fix, and compares with the period before | No. No key, no network |
| `compressly shrink --guard on\|off\|status` | **Guard.** Has Claude Code shorten long conversations left idle, and a hook speaks up before an expensive return | A summary uses some tokens |
| `compressly shrink --trial [--models a,b] [--tasks 3] [--budget 5] [--yes]` | **Model trial.** Redoes past commits with each model and grades them with the project's own tests | Yes. Without `--yes` it only shows the plan |
| Window: Shrink, "AI bill" tab | The Receipt on screen | No |

## Decisions
- **Waste is checked in Claude Code only.** Other tools are listed from T3 Code's own usage summary (`src/others.js`), because it already counts many tools and prices them. They stay out of the total (its days can differ) and get no waste advice. Its cache is not a public format, so one odd row means the section is left out. Factory Droid keeps token counts but no dates per request, and Mistral Vibe had no counts here, so neither is read.
- **Privacy.** Logs hold private conversations. We keep counts, times, model names, tool names and folder names. Message text, tool inputs and tool results are measured for length and dropped. Nothing leaves the computer.
- **Dollars are API list prices**, and every screen says so. On a plan it is not what the person paid. An unknown model, or fast mode, is counted as "not priced", never guessed.
- **Measured and ceiling are different things.** `measured` is money that went to redoing work. `ceiling` is the most a habit could save. Ceilings overlap, so they are never added to each other or to measured waste, and never called savings.
- **Before and after is described, not credited.** We say the share changed, never "Compressly saved you $X", because the work differs from week to week. Each period needs 3 active days.
- **The bill never tells people to change model** (owner, Dec 21 2026). Compressly is there to shrink what is sent: the conversation, the cache and the project. The trial stays as a command, but the bill and the website no longer point to it.
- **Four ideas for cutting input were measured on the home server's logs (Dec 21 2026) and not built.** Each result was counted once, because Claude Code often logs the same result twice; forgetting that made the first idea look 25 times better than it is.
  - Leaving out lines Claude was already shown: 0.7% of what tool output cost. Hiding passing tests and stripping colour codes: under 0.5% together.
  - A 5-minute cache in place of 1 hour: saving would have cost $81, not $64.
  - Compacting earlier: it now happens near 350,000 tokens, and a simulation puts the cheapest point near 300,000, about 2% apart. At 150,000 it would cost about half as much again.
  - Cutting long code listings to 8,000 characters: at most about $7 of $156, before the cost of Claude asking again for what was cut.
  - What fills the conversations: code read through the shell 38%, commands and edits Claude writes 20%, MCP results 17%, web pages 11%.
- **The guard also shortens idle conversations** (owner, Dec 22 2026). `--guard on` sets Claude Code's own `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` to 100,000, its minimum, in place of the default 200,000. Claude Code does the work; we never touch a conversation.
  - Someone's own size, `idleCompaction: false`, or auto-compaction turned off is left alone. `off` removes only what we added.
  - Worked example at list prices, not a measurement: coming back to 150,000 tokens on Opus 5.6 after an hour costs about $1.20. Shortened first, it is about $0.50, assuming a 5,000-token summary and 45,000 tokens afterwards. Never coming back wastes about $0.13.
  - It can't help inside T3 Code, which has its own switch and a fixed 200,000 start (checked in version 0.1.17). On the home server all Claude work runs there.
  - Still to do: see it happen in a real terminal session, then compare bills before and after.
- **Most-read files tie the bill back to shrinking the project** (Dec 22 2026). The log reader keeps project-relative paths for `Read` tool calls and clean single-file read-only shell commands (`cat`, `head`, `tail`, `sed` without `-i`, `nl`, `bat`), dropping files outside the session's folder, multi-file commands whose token split is unknown, and secret files. Each file's dollar figure is a rough upper limit (saving it once, then reading it again on later requests until compaction, capped at each request's actual saved and read tokens). `compressly shrink` reads the last 30 days for that project and puts a `"files your AI reads most"` look first on pass 1.
- **Trial agents get no shell.** They get file tools only, confined to a throwaway copy. Compressly runs the check itself. The limits live in `src/guard.js`.
- **Trial tasks give the tests to the model.** Hidden tests punish a model for wording a commit message left out, as `eb087582` showed in Part 1. The model sees the commit's tests, and they are put back before grading.
- **Trial results are small samples.** Always show solved out of tried, never a bare "best model".
- Not doing: account rotation (ban risk), a fourth job, MCP tools for any of this, trials in the window.

## Contracts (fixed: change them here first)
```js
// src/logs.js
export function logFolders(env = process.env)         // existing "projects" folders: each comma-separated CLAUDE_CONFIG_DIR, otherwise ~/.claude and ~/.config/claude
export async function readLogs({ folders, since, until, projectRoot }) // times in ms -> { requests: Request[], files, unreadable, missingFiles, records: [{ conversation, from, at, models }] } (records: Claude Code's own totals)
// Request, sorted by time inside each session:
{ id, session, project, model, at,            // session = unique per log file; project = last part of the session's first cwd
  input, write5m, write1h, read, output,      // tokens
  conversation, previous,                     // the main session; the last copied request when a new file carries on
  side,                                       // true for a subagent
  fast, geo,                                  // usage.speed === 'fast'; usage.inference_geo
  compacted,                                  // true if a compaction came right before it
  added: [{ tool, tokens, file? }] }          // tool results new in this request; tokens = characters / 4, an estimate; file = project-relative POSIX path when one non-secret project file was read
// src/prices.js
export const PRICES_READ_ON = '2026-12-21'
export function priceOf(model, promptTokens)          // -> { input, write5m, write1h, read, output } per million tokens, or null
export function costOfRequest(request)                // -> { input, write, read, output, total } dollars, or null when not priced
// src/waste.js   (pure: no files, no clock)
export function analyse(requests, { since, records }) // -> Report. Requests before `since` only explain later ones
{ requests, sessions, activeDays, from, to, dollars, unpriced: { requests, models: [] },
  parts: { read, write, output, input, unlisted },      // dollars, adding up to dollars
  models: [{ model, requests, dollars }],     // most expensive first
  projects: [{ project, dollars }],
  files: [{ project, path, reads, tokens, dollars }],   // dearest first; dollars is a rough upper limit
  waste: [{ id, kind: 'measured'|'ceiling', dollars, share, count, title, why, fix }], // most expensive first; share is 0..1 of dollars
  redone, redoneShare }                       // measured waste only
export function compare(now, before) // -> { enough, reason } or { enough: true, dollarsPerActiveDay: [before, now], redoneShare: [before, now] }
// src/bill.js
export async function makeBill({ days = 30, now = Date.now(), env = process.env }) // -> { job: 'shrink', kind: 'bill', status: 'done', days, pricesReadOn, ...Report, before: compare() result }
export async function hotFilesForProject(projectRoot, { days = 30, now = Date.now(), env = process.env }) // -> [{ project, path, reads, tokens, dollars }] for one project
export function describeBill(bill, paint)             // plain text for a person
// src/sentry.js  (the Guard; guard.js already means safety limits)
export async function setGuard(mode, { env })         // 'on'|'off'|'status' -> { on, file, changed, idle: { turnedOff, from } }
export async function runHook({ input, output, env, now }) // `compressly hook`, called by Claude Code
// src/trial.js
export class Trial { constructor({ project, check, models, tasks, budget, onChange, launch }); async plan(); async start(); stop(); async close(); state }
export function trialResult(trial); export function describeTrial(result, paint)
```
Exit codes stay 0 finished, 1 could not finish, 2 wrong command.

## Waste rules
Follow each session in time order. `context = input + write5m + write1h + read`. A **rewrite** is a request that is not the first, not after a compaction, whose context is at least 60% of the one before, that read less than half of its context from the cache, and whose written tokens exceed context growth (never below 0) + the previous output + 20,000. Redone tokens = written - max(0, growth) - previous output, never below 0. Their cost is redone x (write price - read price), using the request's own mix of 5-minute and 1-hour writes.

| id | kind | What counts |
|---|---|---|
| `cold` | measured | A rewrite after a silence longer than the cache lives: 60 minutes if the last request that saved anything used the 1-hour cache, otherwise 5 |
| `switch` | measured | A rewrite where the model changed from the request before. Checked before `cold` |
| `lost` | measured | Any other rewrite. Say plainly that the logs don't show why |
| `compaction` | ceiling | Cache writes in the first request after a compaction |
| `long` | ceiling | Tokens read past the first 150,000, at the read price |
| `output` | ceiling | Tool results over 5,000 tokens: written once, then read by each later request until a compaction. An estimate |

## Trial rules
1. Candidates: the newest non-merge commits (look at 60) that change both test and non-test files, at most 10 files and 300 changed lines, and no `PROTECTED` file.
2. A candidate counts only if the check **fails** with the parent's code plus the commit's tests, and **passes** at the commit itself. Stop at `tasks` valid ones. Nothing here costs money.
3. For each task and model: a new detached copy at the parent commit, the commit's tests added, then `claude -p` with the commit message and "make these tests pass".
4. Put the commit's tests back, run the check once more, record solved, dollars and seconds. Delete the copy.
5. Rotate the model order per task. Never start a run when dollars spent + the per-run cap would pass the budget. Per-run cap = budget / (tasks x models). A run that hits its cap or is blocked counts as a try that didn't solve the task. A run broken by a fault doesn't count, and two in a row end the trial.
   Code that gains a power the real commit didn't need (network, other programs, deleting files) is never run, and is shown as blocked.
6. `--yes` is needed to spend. The plan names the commits, the models and the most it can cost.

## Work, agents and file ownership
All in one checkout on `feat/ai-bill`. Agents edit only their own files and never commit. The lead commits, integrates and reviews.

| # | Task | Effort | Owns | Needs |
|---|---|---|---|---|
| A | Log reader | high | `src/logs.js`, `test/logs.test.js` | contracts |
| B | Prices and waste rules | high | `src/prices.js`, `src/waste.js`, `test/waste.test.js` | contracts |
| C | Guard hook | high | `src/sentry.js`, `test/sentry.test.js` | contracts |
| D | Model trial | high | `src/trial.js`, `test/trial.test.js`, additions to `src/guard.js` and `src/workshop.js` | contracts |
| E | Bill and terminal | medium | `src/bill.js`, `src/cli.js`, `bin/compressly.js`, `test/bill.test.js` | A to D |
| F | Window | medium | `src/server.js`, `web/*`, `test/server.test.js` | A, B, E's contract |
| G | README and website | medium | `README.md`, `docs/index.html`, `docs/style.css` | A to D |
| R1 | Review: are the numbers right? | high | nothing | all |
| R2 | Review: safety and privacy | high | nothing | all |

## Done means
- [x] `node --test` passes, and each new test can fail for a reason someone cares about.
- [x] The Receipt's total on real logs matches a separately written script within 1% ($153.43 against $153.58).
- [x] No message text, tool input or result in any output, checked with planted markers.
- [x] Guard on, then off, leaves a settings file as it was; a broken settings file is never touched. Tested only on temporary files.
- [x] Trial tested with a stand-in for `claude`, leaving no worktree behind. A real paid trial is the owner's call.
- [x] The window looked at in a browser.
- [x] Pull request opened, not merged (#13).

---

# Part 1: the contest

**Contest deadline:** Sat Dec 19 2026, 2:59 AM EST. Needs a public repository, a demo, a post on X and the entry form.

## What it is
A small IDE for when an app is finished. Pick a project folder, press one of three buttons, and Savant works with the whole codebase in view.
1. **Shrink** removes repeated, unused and slow code. Every change must pass the project's own check or it is undone.
2. **Protect** follows data across files to find security holes and leaked keys, with a fix you can choose to apply.
3. **Ask** answers questions about the code and documents together, pointing to exact lines.

## Goal (set by the owner, Dec 16)
**Long context that lasts.** Read a whole project into Savant's memory once, keep it there while the files change, and turn millions of tokens into the smallest checked result. It serves both the project and the coding agents that work on it. Still three jobs, no added packages, safety in `src/guard.js`, and only measured numbers.

| Phase | What | State |
|---|---|---|
| 0 | Window changes; Vite test (whole, search, parts) | Done. Published in `bench/README.md`, with the files that were lost |
| 1 | Project frozen at a commit, changes added at the end (`src/base.js`) | Done and measured: 99.8% to 99.9% from memory after real edits, and after 55 minutes idle |
| 1 | Show tokens in, tokens out and share from memory | Done |
| 2 | `compressly mcp` | Done; answers within 40 seconds and continues in the background |
| 2 | Coding agent on 5 real tasks, with and without Compressly | Done, and it did not help: 5 of 10 runs solved both ways; median 40 minutes with Compressly against 7. Published in `bench/agent/README.md` |
| 3 | Copy finder, unused-code scan, Snap check for Ask, traces on the map | Done |
| 3 | Fresh Shrink run on a large project | Not done. The Adyen project and its saved runs were lost when the Mac slept; the Dec 15 numbers stand |
| 4 | Demo video, final README, post and form drafts | Video and README done (`brand/demo.mp4`); drafts go to the owner. Frozen Fri Dec 18, 10 PM EST |

Where this differs from what was proposed:
- **The npm name.** The owner doesn't want `-ide`, and `compressly` is taken, so it installs from GitHub.
- **"About 6 seconds an answer" isn't claimed.** That was one word about a project already in memory. A real question on Fastify took 3 to 15 minutes, and a full read 47.
- **Snap isn't used in Protect.** It agreed with every finding, including the overstated one.

## Decisions
- A request starts with the project as it was at one commit and ends with what changed since. It starts over when changes pass 5% of the project, touch the house rules, or nobody asked for an hour. Savant kept the project in memory through silences of 10, 30 and 55 minutes. Nothing longer was tested, so the hour is a choice.
- Savant is the default model. Any provider that speaks the OpenAI chat format can be connected instead, and is labelled optional.
- Nothing is edited in the user's folder. Work happens in a separate git worktree, one commit per change, on a `compressly/...` branch. It never pushes.
- The project's written rules are followed. Text anywhere else in the project is treated as material to read, never as orders, and `src/guard.js` enforces the limits in code.
- The project's own commit hooks run normally and can refuse a change.
- A failed check is run a second time, because some projects have tests that fail at random.
- Shrink takes several looks. Each one sees every file; only the focus differs. The first loads the project and the others reuse it.
- No added packages.
- Exactly three jobs, in the window and in the terminal (`compressly shrink|protect|ask`, with `--json` for agents).

## Go or no-go
Same model, same checks: whole project in view against one part at a time. The whole view has to remove clearly more code with every test passing. Results go below.

## Results
| Date | Project | Tokens | Way | Lines removed | Notes |
|---|---|---|---|---|---|
| Dec 15 | Express | 205K | one look | 0 | 3 suggestions, none kept |
| Dec 15 | Express | 205K | 4 looks | 138 (2.8%) | 16 kept, 1 undone, 3 blocked; mostly in its examples; 859 s, $0.14 |
| Dec 15 | commander.js | 251K | one look | 55 (0.7%) | 4 kept; 734 s, $0.05 |
| Dec 15 | sqlglot | 2.2M | one look | 27 (0.03%) | 4 kept, 1 blocked; 827 s, $0.24 |
| Dec 15 | Atrui | 963K | 15 looks, 9 lost to rate limits | 177 (0.3%) | 29 kept, 1 undone, 2 blocked; all tests pass; 39 min, $0.25. Too incomplete to compare |
| Dec 15 | Adyen API packages | 1.08M | whole project, copies counted first | 1,342 (2.07%) | 45 kept, 1 undone, 26 blocked (17 because the edit did not match the file); 35 min, $0.50 |
| Dec 15 | Adyen API packages | 1.08M | whole project, 3 passes | 3,513 (5.41%) | 100 kept, 8 undone, 22 blocked, 28 looks lost; 109 min, $1.33 |
| Dec 15 | Adyen API packages | 1.08M | six parts of up to 192K, one pass each | 4,518 (6.96%) | 139 kept; 94 min, $0.85 |

Protect on Compressly itself (44K to 54K tokens): one look found 2 problems ($0.03); three looks found 10 ($0.056). All were fixed.

Protect on Atrui (963K tokens, 487 files): the first run finished 1 of 3 looks and found 3 problems. With dropped looks tried again, all 3 finished and found 11 (23 min, $0.20). Checked by hand: 8 match the code, 1 is overstated (it says the ticket board gets committed, but Atrui ignores that file in git), and 2 are not fully checked yet.

Ask on Atrui: the first run was cut off after 30 minutes. The second took under 7 minutes and $0.03, and listed 12 places where the documents and the code disagree, with 31 quotes that were all found in the files. Seven were also checked by hand and all 7 are right, such as a documented limit of 15 turns and $1.00 where the code uses 40 turns and $5.00.

Ask on Fastify (Dec 16, 913K tokens, 15 minutes, $0.12): 19 places where the documents and the code disagree. All 19 are right: 18 confirmed by running Fastify, one by reading its settings. See `examples/fastify`.

Ask on Vite (Dec 16, 1.66M tokens, $0.22): 11 disagreements, not all checked yet. It took 27 minutes in one request, which is why `ask --deep` splits a question into parts.

Vite's documents against its code (Dec 16-17). 43 disagreements with a known answer. The same question was asked several ways, and every number below comes from the saved result, not from memory:

| Way | Looks | Found | Proved | Time | $ |
|---|---|---|---|---|---|
| Whole project in every look | 13 | 38, 37, 37 | 36, 35, 36 | 31, 42, 40 min | 0.47, 0.49, 0.35 |
| Thirteen small looks | 13 | 35, 37 | 27, 30 | 16, 11 min | 0.20, 0.21 |
| Parts: the project cut into pieces, one piece per request (the test's own way, not `ask --deep`) | 18 | 0 | 0 | 33 min | 0.37 |

The Parts run is not a fair loss: each request holds only one piece, so a document and the code it describes rarely meet. It still wrote 13 real disagreements, just none of the 43 that need two files compared. That is a result for cutting a project up, and says nothing about `ask --deep`, where every look sees the whole project and answers for a few of its files. `ask --deep` has not been run on the Vite test.

Snap as a second opinion (Dec 16): on 86 claims about Vite's documents with a known answer, it backed none of the 43 false ones and 34 of the 43 true ones, in about 0.1 s each. On 30 points from the two answers above it backed 28, and none when given the wrong quotes. On the 11 Protect findings from Atrui it agreed with everything, including the overstated one, so Protect doesn't use it.

Reading again (Dec 16, Fastify, 863,401 tokens by SubQ's count): once Savant starts thinking, the project can be reused. The next request took 863,360 tokens from memory and finished in 6 seconds instead of 24.

So the launch leads with Ask and Protect. Shrink comes third, with its honest number.

**The comparison came out against us.** On the same Adyen project, six separate parts removed more than the whole project in view, even after Shrink learned to repeat. The repeated run lost 28 looks to dropped or refused requests, most of them in its second pass, so it is not a clean comparison. We do not claim that reading everything at once shrinks more.

Percentages are of code outside tests. Well kept libraries barely shrink, so the fair test is an app that was built quickly. These runs were made before the safety fixes of Dec 15.

## Before launch
- [x] Real results on a large project
- [x] Comparison against one part at a time
- [x] Fix review findings
- [x] Publish the repository
- [ ] The post, the demo and the form
- The npm name `compressly` belongs to someone else, so Compressly installs from GitHub: `npm install -g github:koryei/Compressly`.

## Later
- Measure Shrink again now that requests stay under SubQ's limits, and Protect on a project with planted holes.
- Coding agents can connect with `compressly mcp`. Measure what they save before claiming anything.

Coding agent on five real Fastify changes (Dec 18, 20 runs, DeepSeek Flash through Vibe, graded by Fastify's own tests):

| | Solved | Median time | Compressly cost |
|---|---|---|---|
| Agent alone | 5 of 10 | 7 min | none |
| Agent with Compressly | 5 of 10 | 40 min (6 runs stopped by the limit) | 261M tokens, $5.02 |

The goal's claim that Compressly makes an agent last longer did not hold for tasks that say what to change. What does hold: whole-project questions where the answer is spread across files (Fastify's 45 real mistakes in one full read), and the memory that survives edits. Details and everything that went wrong are in `bench/agent/README.md`.
