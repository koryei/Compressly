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
- **Shrink** removes repeated, unused and slow code. Each change is tested with your project's own check, such as `npm test`. If the check fails, the change is undone. On a big project it goes over the code again, up to three times, until a pass finds little.

Use it in its own window, or from a terminal. Coding agents can use it too.

![Compressly answering a question about Fastify, 99.9% of it from memory, 13 seconds after one line of code was changed.](brand/app.png)

[Watch the 80-second demo](brand/demo.mp4): a real run on Fastify, recorded as it happened. Only the first wait is sped up, and the timer on screen is real.

## Start
You need [Node 22 or newer](https://nodejs.org), git, and a [SubQ](https://subq.ai) key. There is nothing else to install.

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

| Option | What it does |
|---|---|
| `--in <folder>` | Uses another folder |
| `--check "<command>"` | Sets the command that proves your project works. Common ones are found for you. |
| `--focus "<text>"` | Says what to pay attention to (shrink, protect) |
| `--deep` | Takes a separate look at every part of the project, then puts what matters first (ask). Each look sees the whole project and answers for a few of its files. Slower, and finds more: on Fastify one quick look listed 19 points and the full read 81 ([see them](examples/fastify)). |
| `--fix` | Tries every fix that can be checked (protect) |
| `--json` | Prints one JSON result |

Your folder is never edited. Kept changes are saved on their own branch, and Compressly prints the command to merge it.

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
- It never uploads to GitHub or changes your main branch.
- It can't edit your tests, your project rules, your build files or anything outside the project, even if a file in the project tricks the model. Those limits are in the code.
- Files that hold secrets are not read, and text that looks like a key is hidden before anything is sent.
- **Your code is sent to the model provider you connect.** Only use it on code you're allowed to share with them.
- **Only open projects you trust.** Your check command runs the changed code on your computer, the same way running your tests does. Compressly blocks changes that add network access or start other programs, but a list like that can't catch everything.
- Passing tests only prove what the tests cover. Read the changes before you merge them.

## Using another model
In the window, choose "Use another model instead". In a terminal, set `COMPRESSLY_BASE_URL`, `COMPRESSLY_MODEL` and `COMPRESSLY_API_KEY`. Any provider that offers an OpenAI-style chat address works, including one on your own computer.

## Tests
```
npm test
```

[MIT licence](LICENSE)
