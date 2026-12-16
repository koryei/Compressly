![Compressly. It reads your whole codebase at once, then makes it smaller.](brand/banner.png)

# Compressly

A small IDE for when your app is finished. It reads your whole codebase at once and does three things:

- **Shrink** removes repeated, unused and slow code. Each change is tested with your project's own check, such as `npm test`. If the check fails, the change is undone. On a big project it goes over the code again, up to three times, until a pass finds little.
- **Protect** looks for security holes and leaked keys. Each problem points to the exact line, and you choose what to fix.
- **Ask** answers questions about your code and documents together, and shows where each answer comes from.

Use it in its own window, or from a terminal. Coding agents can use it too.

![Compressly with a project of 91,031 lines open. Every square stands for about 18 lines.](brand/app.png)

## Start
You need [Node 22 or newer](https://nodejs.org), git, and a [SubQ](https://subq.ai) key. There is nothing else to install.

```
git clone https://github.com/koryei/Compressly
cd Compressly
npm link
compressly
```

Compressly opens in its own window. It asks your name, your SubQ key and which project to open.

## In a terminal
Go to your project's folder, then:

```
compressly shrink
compressly protect
compressly ask "Where do the documents and the code disagree?"
```

| Option | What it does |
|---|---|
| `--in <folder>` | Uses another folder |
| `--check "<command>"` | Sets the command that proves your project works. Common ones are found for you. |
| `--focus "<text>"` | Says what to pay attention to (shrink, protect) |
| `--fix` | Tries every fix that can be checked (protect) |
| `--json` | Prints one JSON result |

Your folder is never edited. Kept changes are saved on their own branch, and Compressly prints the command to merge it.

## For coding agents
Add `--json`. The result is printed to stdout as one JSON object, and progress goes to stderr. The exit code is 0 when the job finished, 1 when it couldn't, and 2 when the command was wrong.

```
export SUBQ_API_KEY=...
compressly ask "Which files handle payments, and who calls them?" --json
```

An agent can ask one question about the whole project instead of opening file after file. A big project can take several minutes, so allow for a long wait.

## Why it reads everything at once
The same job is often written in several files under different names. Searching for a name misses that. Compressly gives the model every file in one request, up to about 3.85 million tokens with SubQ Savant.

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

## Next
A direct connection to your coding agent, so it can ask Compressly about the project and spend fewer tokens reading files itself.

## Tests
```
npm test
```

[MIT licence](LICENSE)
