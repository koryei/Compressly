![Compressly. It reads your whole codebase at once, and shows you what's wrong with it.](brand/banner.png)

# Compressly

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

![Compressly with a project of 91,031 lines open. Every square stands for about 18 lines.](brand/app.png)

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
| `--deep` | Takes a separate look at every part of the project, then puts what matters first (ask). Each look sees only its own files, so it misses what needs two files compared: on Vite's 43 planted disagreements it found none, and one whole read found 37. Use it when the project is too big to read at once. |
| `--fix` | Tries every fix that can be checked (protect) |
| `--json` | Prints one JSON result |

Your folder is never edited. Kept changes are saved on their own branch, and Compressly prints the command to merge it.

## For coding agents
Your agent can use the same three jobs while it works, over MCP. In Claude Code:

```
claude mcp add compressly -- compressly mcp
```

For another agent, add a server that runs `compressly mcp`. It uses the model you connected in the window, or `SUBQ_API_KEY`. An agent can then ask one question about the whole project instead of opening file after file. A big project takes several minutes, and many apps stop a tool after one. So Compressly answers within 40 seconds either way: if it isn't finished, it says how far it is, keeps working, and gives the result when the agent asks again. While SubQ still remembers the project, the next ones are much faster: on 863,401 tokens, a one-word question took 24 seconds the first time and 6 seconds the second.

In a script, add `--json`. The result is printed to stdout as one JSON object, and progress goes to stderr. The exit code is 0 when the job finished, 1 when it couldn't, and 2 when the command was wrong.

```
export SUBQ_API_KEY=...
compressly ask "Which files handle payments, and who calls them?" --json
```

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
