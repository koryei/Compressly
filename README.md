![Compressly. It reads your whole codebase at once, and shows you what's wrong with it.](brand/banner.png)

# Compressly

**[Website](https://koryei.github.io/Compressly/)** · [Demo](brand/demo.mp4) · [Install](#start)

A small IDE for when your app is finished. It reads your whole codebase at once, code and documents together, and does three things: **Ask**, **Protect** and **Shrink**.

## What it found in a well-known project
We opened [Fastify](https://github.com/fastify/fastify), a popular web server, and asked: *Where do the documents and the code disagree?*

It went through every part, with all 389 files in view each time (about 913,000 tokens). It found **45 real mistakes**, for $0.47 at list price. One example in the testing guide fails on its own first check. Two error descriptions are swapped. Looking up a schema nobody added returns a function.

It also made 34 minor points, and 2 that were wrong. [See all 81, and check them yourself.](examples/fastify)

## The three jobs
- **Ask** answers questions about your code and documents together, and shows where each answer comes from.
- **Protect** looks for security holes and leaked keys. Each problem points to the exact line, and you choose what to fix.
- **Shrink** removes repeated, unused and slow code. Each change is tested with your project's own check, such as `npm test`. If the check fails, the change is undone. On a big project it goes over the code again, up to three times, until a pass finds little. Shrink also works on your [AI bill](#your-ai-bill): what your AI coding cost, what it wasted, and what every conversation starts with.

Use it in its own window, or from a terminal. Coding agents can use it too.

![Compressly answering a question about Fastify, 99.9% of it from memory, 13 seconds after one line of code was changed.](brand/app.png)

[Watch the 80-second demo](brand/demo.mp4): a real run on Fastify, recorded as it happened. Only the first wait is sped up, and the timer on screen is real.

## Start
You need [Node 22 or newer](https://nodejs.org), git, and a [SubQ](https://subq.ai) key. There is nothing else to install.

**Try it first, without installing or a key.** This shows what your Claude Code work cost and what to change first. It only reads logs on your computer, and sends none of them anywhere:

```
npx github:koryei/Compressly bill
```

To install it, run these two lines. The [AI bill](#your-ai-bill), the replay and the diet need no key, and neither does the compress hook.

```
npm install -g github:koryei/Compressly
compressly
```

To update, run the first line again.

Compressly opens in its own window. It asks your name, your SubQ key and which project to open. If you have no project at hand, it offers a copy of Fastify to try.

## In a terminal
Go to your project's folder, then:

```
compressly ask "Where do the documents and the code disagree?"
compressly protect
compressly shrink
```

To make Claude Code send less, there is [one switch](#your-ai-bill): `compressly on`, `compressly off` and `compressly status`.

| Option | What it does |
|---|---|
| `--in <folder>` | Uses another folder |
| `--check "<command>"` | Sets the command that proves your project works. Common ones are found for you. |
| `--focus "<text>"` | Says what to pay attention to (shrink, protect) |
| `--deep` | Takes a separate look at every part of the project, then puts what matters first (ask). Each look sees the whole project and answers for a few of its files. Slower, and finds more: on Fastify one quick look listed 19 points and the full read 81 ([see them](examples/fastify)). |
| `--fix` | Tries every fix that can be checked (protect) |
| `--json` | Prints one JSON result |
| `--bill` | Shows what your AI coding cost, what was wasted, and what starts each conversation (shrink). `compressly bill` is the short way |
| `--simulate` | Replays your own logs with one change at a time (shrink) |
| `--diet` | Shows which skills, rules files and MCP servers fill the start (shrink) |
| `--apply` | With `--diet`: hides the skills your logs never show in use (shrink) |
| `--undo` | With `--diet`: puts them back exactly (shrink) |
| `--keep <a,b>` | With `--diet --apply`: leaves these skills alone (shrink) |
| `--compress on`, `off` or `status` | Shortens very large results as they join a conversation (shrink) |
| `--days <n>` | Sets the period for `--bill`, `--simulate`, `--diet` and `--rerun find`: 30 if you leave it out |
| `--guard on`, `off` or `status` | Turns idle shortening and the warning before a costly return on or off (shrink) |
| `--trial` | Tests models on your own past work. Costs money (shrink) |
| `--models <a,b>` | Chooses the models for `--trial` |
| `--tasks <n>` | Sets how many past commits `--trial` redoes (1 to 10): 3 if you leave it out |
| `--budget <dollars>` | Sets the spending limit for `--trial` (up to 100): 5 if you leave it out |
| `--rerun find`, `run`, `result` or `forget` | Does your own past tasks again at low, medium and high effort. Uses your Claude plan (shrink) |
| `--compare-switch` | With `--rerun run` or `result`: compares `compressly on` with off instead |
| `--yes` | Lets `--trial` spend money, and `--rerun run` use your plan |

Use one of `--bill`, `--simulate`, `--diet`, `--compress`, `--guard`, `--trial` and `--rerun` at a time. None of them takes `--focus`, and only `--trial` takes a folder, `--in` or `--check`.

Your folder is never edited. Kept changes are saved on their own branch, and Compressly prints the command to merge it.

## Your AI bill
Shrink also looks at what you spend on AI coding. It looks for waste in [Claude Code](https://claude.com/claude-code). If you use [T3 Code](https://t3.codes), it also lists what your other AI tools used there.

**Start with the one switch.** It is free and needs no key:

```
compressly on
```

It makes Claude Code send less text, in three ways:
- Very large results are shortened before Claude reads them, and the full copy is kept.
- Long conversations you leave idle are replaced by a summary, where the app supports it, and you get a warning before a costly return to an old one.
- Skills you never use are left out of the list Claude gets with every request. Typing `/name` still works.

It changes Claude Code's settings file, never your project or your model. It works in conversations you start from then on.

`compressly status` shows what is on. After 3 days of AI work it also sets the time before the switch beside the time since: how big conversations start, what 100 requests cost, and the share spent redoing work. It does this for one model at a time, because prices differ so much that using a cheaper model more would look like the switch working. It shows what changed, not why, because your work differs from week to week. `compressly off` puts the settings back. Run it before you uninstall Compressly, or Claude Code will keep looking for it. If Node or Compressly moves, `compressly status` says so, and `compressly on` repairs it.

It leaves skills alone when hiding them could cause trouble or do nothing: when the logs hold fewer than 3 days of work, when your own rules file names the skill (written `` `like-this` `` or `/like-this`), or when hiding the rest would free no room. The last one is common, because Claude Code fills the free space with longer descriptions of the skills that stay. You can also turn it on and off in the window, under Shrink, **AI bill**.

We have checked that the switch works and undoes itself. We have not yet measured what it changes over real days of work.

**For a closer look**, each part has its own command:

```
compressly bill                  what it cost, what was wasted, what starts each conversation
compressly shrink --simulate     try one change at a time on your own logs
compressly shrink --diet         which skills, rules files and MCP servers fill the start
compressly shrink --compress on  shorten very large results before they are saved
compressly shrink --guard on     shorten idle conversations, warn before a costly return
compressly shrink --trial        compare models on your own past work
compressly shrink --rerun find   do past tasks again at lower effort, and check the result
```

**The bill** is free and private, and needs no key. It reads the logs Claude Code already keeps on your computer. It keeps numbers, times and the names of models, tools, folders and project-relative files read inside each project, never the text of your conversations or files outside the project, and sends nothing anywhere. You can also open it in the window, under Shrink, **AI bill**, even before you connect a model.

It starts with a short list, **Do this first**: at most two settings to change once, and two habits, worked out from your own logs with the amount each is about.

It also shows, for the same period:

- **What every conversation starts with**: the skills list, your rules files, MCP servers and Claude Code's own instructions. That start goes with every request, so one conversation pays for it many times.
- **What fills the conversation**: which tools and MCP servers did it, result by result.
- **Pictures**, sized by Anthropic's own rule for images.
- **What the model wrote**: answers, thinking, commands and edits.

Text is measured from how your own conversations grew, not guessed: about 2.3 characters per token in the logs below, from 455 requests or more. With too few to measure, the screen says the sizes are likely low.

Folders where a coding tool made a throwaway copy of a project are counted under the real project. A T3 Code scratch folder is named after your own first words, so it is shown as "T3 Code scratch".

**Most-read files.** The bill also lists the project files Claude Code read most, from `Read` calls and simple single-file shell reads (`cat`, `head`, `tail`, `sed`, `nl`, `bat`), with a rough upper limit for each file's share of cache writes and later re-reads. When you run `compressly shrink` on a project (or click **Shrink these files first** in the window), Compressly starts with its most-read code files first.

Two real examples, from two computers of the same person, both run in December 2026. **They are not an average**, and they show how much bills differ:

| | Laptop, 30 days | Home server, 2 days |
|---|---|---|
| Total | about $602, for 9,456 requests | about $153, for 1,240 requests |
| Reading the conversation again | 38% | 29% |
| Saving new content to reuse later | 34% | 41% |
| The model's replies and thinking | 23% | 20% |
| Calls Claude Code logs only as a total | 6% | 9% |
| Spent redoing work (measured) | $52.43 (9%) | $7.09 (5%) |
| Upper limit: very long conversations | $84.43 (14%) | about 10% |

The laptop's biggest measured waste was $38.28, from conversations that expired during a pause, 49 times.

We checked the home server's total with a separately written script that starts from Claude Code's own totals. It said $153.58, and the bill said $153.43. Claude Code doesn't log every call one by one: writing the summary when it compacts a conversation is one it leaves out. Where it keeps its own total for a session, the bill adds the rest from there. The laptop's total leaves out $6.65 that Claude Code had guessed for a model with no list price.

**What one computer showed.** One computer, about three days of work, Dec 20 to 22 2026: $184.65 at API list prices, 1,595 requests, 25 conversations. This is one computer, not an average, and not a promise about yours.

- **A smaller start helped more than anything else we replayed that a person can really do.** A typical conversation started with about 55,600 tokens before anything was typed. That start cost about $23.28, 13% of the bill, and it goes with every request in the conversation.
- **What the model wrote**, as a share of the output cost: commands and edits about 65%, thinking 29%, answers 6%.
- **149 pictures** cost up to $4.17.

Compacting early was not a saving on those logs. The replay below says what each change would have done to the same three days.

**The replay** prices your own logs again with one change at a time. It is free, private and needs no key: no model is asked, nothing is sent, and every change is tried on the same logs, so each row shows what that change alone would have done. It tries a smaller start, smaller pictures, shortened results and earlier summaries, and only the changes that apply to your logs are shown. A change that would have cost more says so, in those words.

The figures are against the $168.50 that the logs list request by request. The bill's total is higher, because Claude Code reports some calls only as a whole conversation, and those can't be replayed.

| Change | What the same days would have cost |
|---|---|
| No skills list, MCP instructions or tool names | $9.92 less (6%) |
| Smaller pictures | $2.50 less (1.5%) |
| Very large results shortened | $1.91 less (1.1%) |
| A new conversation after each long pause, with a note written before leaving | $4.95 less (3%) |
| Asking for that note on return instead | $4.91 more |
| Compacting at 150,000 tokens | $34.47 more |
| Compacting at 200,000 tokens | $8.04 more |
| Compacting at 300,000 tokens | $5.72 more |

The shortening row's gain is gone if Claude reopens the full copy for about 30% of those results. The new-conversation row assumes the note was written before leaving; asking for it on return is the row that cost more. These are separate guesses on one computer's three days, they overlap, and you can't add them up.

**The diet** shows what a conversation starts with, and which skills, rules files and MCP servers fill it. It changes nothing until you add `--apply`. `--apply` hides the skills your logs never show in use, through Claude Code's own `skillOverrides` setting: no skill is moved or edited, typing `/name` still works for every one of them, and `--undo` puts that setting back exactly. `--keep deploy,review` protects some. It needs at least 3 days of logs, and it won't judge a skill added more recently than that. Rules files and MCP servers are only listed, with the command that removes a server. None of them is touched.

On those logs, 225 of the 238 installed skills Claude could pick from never showed up in use. Hiding them would take about 6,000 tokens off every request: up to $3.40 over the three days. That assumes the skills we can't see, such as Claude Code's own, have descriptions of the same length. If theirs are much longer, it takes off less, or nothing.

**The compress hook** shortens a very large result before it joins the conversation, where it would be paid for again on every later request. It works on results over 12,000 characters: long web pages, long lists of records from MCP servers, and build, test and install logs. The full copy is saved beside the conversation first, and Claude is told where it is, so it can read the whole thing when that matters. What was left out is marked, with line numbers in logs and pages. In a log, only lines of a kind that repeats many times are left out: a line that looks like a failure, or one unlike the rest, stays.

It never shortens file reading, a failed command, or a result it doesn't recognise, and if the full copy can't be saved, nothing is shortened. For a large picture opened with `Read`, it only adds a note of its token cost; pictures are never changed. `--compress off` puts the settings back exactly. It is opt-in, it needs no key, and it applies to conversations Claude Code starts after you turn it on. We watched it work in a real Claude Code session on Linux, with a stand-in for Anthropic's servers: a long test log went in shortened, with its failing line kept, and Claude could open the full copy. That test covered command output and an MCP server's records, not web pages, and we haven't tried it on Windows.

On those logs no Bash result qualified: nearly all the big ones were Claude reading files, which is left alone on purpose. What qualified was web pages and MCP results. The replay puts the idea at 1.1%, and that is gone if Claude reopens the full copy for about 30% of them.

**Where the text goes.** The bill, the replay and the diet keep numbers and names: counts, times, sizes, prices, and the names of models, tools, projects, skills, rules files and MCP servers. None of the three keeps or prints the text of a conversation, a file or a result, and none sends anything anywhere. The compress hook is the one part that keeps text: the full copy of a result it shortened, saved next to the conversation, on the same computer, never anywhere else. The rerun, described below, is separate: it keeps the requests of the tasks it does again, and only if you ask for it.

**Other AI tools.** T3 Code keeps a usage summary for the tools it runs, such as Antigravity, OpenCode and Codex. The bill lists each one's requests, tokens and list price in its own section. Three limits:
- It covers only the days you last looked at on T3 Code's Usage page. Open that page and choose a longer period to see more.
- It is never added to the Claude Code total, because the days can differ.
- It isn't checked for waste, and a tool that T3 Code can't count, such as Factory Droid, doesn't appear.

How to read it:
- **Dollars are API list prices.** On a Pro, Max or Ultra plan it is not what you paid.
- **Measured** is money that paid for work you had already paid for once.
- **Rough upper limits** show the most one habit is likely to have cost. They overlap, so you can't add them up, and they are not promised savings.
- **Who it helps.** On a $20 plan, less waste means your limits last longer. It doesn't mean thousands of dollars. Heavy API users have the most to gain, in proportion to what they spend. We promise no amount.

**The guard** does two things about long conversations you leave idle. Claude keeps a cheap saved copy of a conversation (the cache) for a limited time. After that, your next message pays to load all of it again.

*It has Claude Code shorten them first.* After about an hour idle, Claude Code can swap a long conversation for a summary, just before the saved copy runs out. By default it only does this from 200,000 tokens. `--guard on` lowers that to 100,000, the lowest Claude Code allows. What to know:
- **A summary leaves out detail.** Claude continues from the summary, not the full conversation.
- **Writing the summary uses some tokens**, so it only pays off if you come back to that conversation.
- **Claude Code does it, not Compressly**, and only in its terminal, its VS Code panel and its desktop app. It needs version 2.1.290 or newer, the one-hour cache that Claude plans get within their included usage, and a computer that stays awake for that hour.
- **T3 Code ignores this setting.** It has its own, "Compact idle threads" under Providers > Advanced, which starts at 200,000 tokens.
- If you already chose a size, or turned this off in the settings file, the guard leaves that alone. To keep only the warning, set `"idleCompaction": false` there.
- We have tested that the setting is added and removed correctly. We have not yet measured what it saves.

*It warns you* when you come back to a conversation of over 100,000 tokens that has been idle longer than the cache lasts. When you send a message in a terminal, it holds it once, and sending it again goes through. Otherwise it only shows a warning. To do this, `--guard on` adds two hooks (commands Claude Code runs by itself) and the size above to Claude Code's `settings.json`, and saves a backup of that file beside it. `--guard off` removes all of it. Turn it off before you uninstall Compressly. It works on the computer where you turn it on, and only for Claude Code. It never holds a message in an app that runs Claude Code for you, such as T3 Code.

**The trial** redoes commits from your project's own history with each model, in throwaway copies. The models can read and edit files but have no shell (they can't run commands). Your check grades each try. It needs Claude Code installed and signed in, and doesn't work on Windows yet. **It costs money**, and on a plan it uses up your limits. Without `--yes` it only shows the plan, and runs your check to find usable commits. No new run starts if it could pass the budget, though a run's last request can go a little over its share. A few commits are a small sample, so read it as a hint. **We have not yet run it with paid models**, so we have no results to show.

**The rerun** answers one question from your own work: which of my tasks would have gone just as well on a cheaper setting? The setting is Claude Code's *effort*, which is how much the model thinks and writes.

```
compressly shrink --rerun find     look for past tasks that can be done again, free
compressly shrink --rerun run      show how many runs it takes, and do them with --yes
compressly shrink --rerun result   show the result again
compressly shrink --rerun forget   delete everything it kept
```

1. *Find* looks in your Claude Code logs for small commits it made that changed code and tests together. Those tests become the hidden check. A task is only used if its check fails on the code from before and passes on the result you kept. The request is drafted from the commit message, so read it and add what is missing.
2. *Run* has Claude Code (Opus 5.6) do each task again at low, medium and high effort. It never sees the check or the project's later history. Tasks where the settings disagree are tried up to three times each.
3. *Result* shows, for each kind of task, what held up and what did not, and how sure that is. "Can't tell" is a normal answer: ten tasks are few.

What to know:
- **It uses up your Claude plan**, about as much as doing those tasks again. It shows the number of runs first and does nothing until you add `--yes`. It refuses to start with `ANTHROPIC_API_KEY` set, because that key is billed by use. If your plan's limit is reached, it saves what is finished and stops, and the same command goes on later.
- **It keeps some of your text.** The requests, the checks, the changes and Claude's last message stay in `~/.compressly/rerun`, which only you can open. Text that looks like a key is removed first, but a list of patterns can miss one.
- **Claude works in a closed box**: a throwaway copy without your git history, remotes or files that hold secrets, with no internet and no sign-in inside. A relay outside the box adds the sign-in and only lets messages to Claude models through. Each run has a limit on time, turns and memory. The work is then judged in a fresh copy: changes to tests, and to build settings the original change didn't need, are left out.
- **It needs Linux and [bubblewrap](https://github.com/containers/bubblewrap)**, and for now a Claude Code that reaches your plan through `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`, such as a local proxy. A normal sign-in doesn't work yet.
- **A passed check is not the same as good work.** It proves what the tests cover and nothing else.

## For coding agents
Your agent can use the same three jobs while it works, over MCP. In Claude Code:

```
claude mcp add compressly -- compressly mcp
```

For another agent, add a server that runs `compressly mcp`. It uses the model you connected in the window, or `SUBQ_API_KEY`. An agent can then ask one question about the whole project instead of opening file after file. **That did not make an agent better at making changes:** on five real Fastify changes, an agent solved 5 of 10 runs both with and without it, and was much slower with it ([the test](bench/agent/README.md)). Use it for questions where you don't know where to look. A big project takes several minutes, and many apps stop a tool after one. So Compressly answers within 40 seconds either way: if it isn't finished, it says how far it is, keeps working, and gives the result when the agent asks again. While SubQ still remembers the project, the next ones are much faster: on 863,401 tokens, a one-word question took 24 seconds the first time and 6 seconds the second.

In a script, add `--json`. The result is printed to stdout as one JSON object, and progress goes to stderr. The exit code is 0 when the job finished, 1 when it couldn't, and 2 when the command was wrong.

```
export SUBQ_API_KEY=...
compressly ask "Which files handle payments, and who calls them?" --json
```

## How it uses Savant
Savant is the only model that does the long-context work. Every job sends the whole project to it in one request, with no chunking and no search step: up to about 3.85 million tokens.

- **Ask** puts every file in one request, so a document and the code it describes are in view together. We measured that on [Vite](bench/README.md): the whole project proved the right code file for 35 to 36 of 43 planted mistakes, and a search-then-read way for 27 to 30.
- **Protect** follows data across files in one read, then asks Savant for the lines each problem passes through.
- **Shrink** shows Savant the whole project to find copies and dead code across files, then tests every change with your project's own check.
- **Coding agents** call the same jobs over MCP, so an agent can ask one question about the whole project instead of opening file after file.

Snap, SubQ's second model, reads each claim next to its quotes and says when they don't prove it alone. Every quote is also looked up in your files by code, so a made-up quote never gets a line number.

## Long context that lasts
Savant only remembers text that starts exactly like an earlier request. If one file in the middle of the project changed, everything after it would be read again. So Compressly keeps the project as it was at one commit, and puts what changed after it:

```
every request   [ house rules ][ the project at one commit ......... ][ what changed since ][ your question ]
                 \_____________ the same every time: Savant remembers it _____________/ \__ new each time __/
```

We measured it on Fastify (913,579 tokens, 384 files), asking short questions while we edited it. Prices are list prices.

| Step | Read from memory | Time | Cost |
|---|---|---|---|
| First question | 0% | 29 s | $0.086 |
| Second question | 99.9% | 11 s | $0.009 |
| One line edited | 99.9% | 15 s | $0.009 |
| Six files edited | 99.8% | 15 s | $0.009 |
| Edits committed | 99.9% | 58 s | $0.010 |
| After 10 minutes idle | 99.9% | 14 s | $0.009 |
| After 30 minutes idle | 99.9% | 17 s | $0.009 |
| After 55 minutes idle | 99.9% | 30 s | $0.009 |

A new base replaces the old one when more than 5% of the project changed, when the house rules changed, or when nobody asked for an hour. We didn't test a longer silence than 55 minutes, so the hour is a limit we chose, not one we measured. The times depend on how busy Savant is: the first answer in the demo took 4 minutes 18 seconds because other runs were using it.

## How an answer is checked
Every claim has to quote the line it comes from. Compressly looks each quote up in your files and finds the line number itself, so a made-up quote never gets one. With SubQ connected, a second and much smaller model, Snap, then reads each claim next to its quotes. If the quotes don't prove it alone, the answer says so. We tried that on 30 claims from two real answers: Snap backed 28 of them, and none of the same claims when we gave it the wrong quotes.

## Why it reads everything at once
A document can be wrong about code that sits far away from it, and the same job is often written in several files under different names. Searching finds what you already know to look for. Compressly gives the model every file in one request, up to about 3.85 million tokens with SubQ Savant.

## What it will and won't do
- It never edits your folder while it works. Changes are made in a separate copy and saved on their own branch, one commit each.
- The only settings file it edits that isn't its own is Claude Code's, and only when you turn the guard or the compress hook on or off, or hide skills with `--diet --apply`. A backup of that file is saved beside it, and turning all three off puts it back as it was.
- It never uploads to GitHub or changes your main branch.
- It can't edit your tests, your project rules, your build files or anything outside the project, even if a file in the project tricks the model. Those limits are in the code.
- Files that hold secrets are not read, and text that looks like a key is hidden before anything is sent.
- **Your code is sent to the model provider you connect.** Only use it on code you're allowed to share with them.
- **Only open projects you trust.** Your check command runs the changed code on your computer, the same way running your tests does. Compressly blocks changes that add network access or start other programs, but a list like that can't catch everything.
- Passing tests only prove what the tests cover. Read the changes before you merge them.
- **A trial runs your check on code a model wrote**, on your computer and with your permissions. Code that gains network access, starts programs, or writes or deletes files is not run, unless the real commit did the same, and keys in your environment are hidden from it. This is a list of patterns, not a sandbox. Code that gets past it could reach your real folder, your installed packages and your git hooks. Only run a trial if you accept that.
- A trial sends your code to Anthropic through Claude Code. Files that hold secrets are removed from the copy, but a key written inside an ordinary file is not hidden.

## Using another model
In the window, choose "Use another model instead". In a terminal, set `COMPRESSLY_BASE_URL`, `COMPRESSLY_MODEL` and `COMPRESSLY_API_KEY`. Any provider that offers an OpenAI-style chat address works, including one on your own computer.

## Tests
```
npm test
```

[MIT licence](LICENSE)
