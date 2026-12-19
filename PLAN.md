# Compressly: plan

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
