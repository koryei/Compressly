# Compressly

A small IDE that reads your whole codebase at once, then makes it smaller, safer and easier to understand.

## Start
You need [Node 22 or newer](https://nodejs.org) and git.

```
node bin/compressly.js
```

Compressly opens in its own window. It asks your name, your SubQ key and which project to open.

## The three jobs
- **Shrink** removes repeated, unused and slow code. Each change is tested with your project's own check, such as `npm test`. If the check fails, the change is undone.
- **Protect** looks for security holes and leaked keys. Each problem points to the exact line, and you choose what to fix.
- **Ask** answers questions about your code and documents together, and shows where each answer comes from.

## Why it reads everything at once
The same job is often written in several files under different names. Searching for a name misses that. Compressly gives the model every file in one request, up to about 3.85 million tokens with SubQ Savant.

## What it will and won't do
- It never edits your folder while it works. Changes are made in a separate copy and saved on their own branch, one commit each.
- It never uploads to GitHub or changes your main branch.
- It can't edit your tests, your project rules, your build files or anything outside the project, even if a file in the project tricks the model. Those limits are in the code.
- One limit to know about: your check command runs the changed code on your computer, the same way running your tests does. Compressly blocks changes that add network access or start other programs, but a list like that can't catch everything. Use it on projects you trust.
- Files that hold secrets are not read, and text that looks like a key is hidden before anything is sent.
- **Your code is sent to the model provider you connect.** Only use it on code you're allowed to share with them.
- It runs your project's check command on your computer. Only open projects you trust.
- Passing tests only prove what the tests cover. Read the changes before you merge them.

## Using another model
Choose "Use another model instead" when connecting. Any provider that offers an OpenAI-style chat address works, including one on your own computer.

## Tests
```
node --test
```
