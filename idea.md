# Compressly Ideas: Black-Box Untangle & Agent Handoff

## Core Thesis: 4M-Token Architect + Elite Coding Agent Hands

Large codebases (especially fast-built or AI-coded apps) accumulate invisible structural rot: circular imports, 1,000+ line god files, shared mutable state, and hidden cross-file coupling where changing one line in file A breaks files B, C, and D.

Solving that needs two completely different strengths:

1. **SubQ Savant 1.4 (The Architect):** Reads up to 4M tokens at once for pennies (`$0.10/M` input, `$0.01/M` cached) and uses multi-doc reasoning to see *every* caller, *every* cycle, *every* shared contract, and *every* tangle across the entire repository.
2. **An Elite Coding Agent (Fable, Opus, Codex, Cursor, Droid — The Hands):** Excels at editing files, updating imports, running compilers and tests, and iterating until green, but is blind to the whole repository and burns dollars grepping around trying to figure out *what* to change.

Savant should not try to blind-patch a 40-file architectural overhaul in one shot. Instead, Compressly uses Savant's whole-repo view to **compress millions of tokens into exact, line-verified directions** that an elite coding agent can execute cleanly.

### Best of Both Worlds (Never "Just a Prompt Wrapper")
- **Keep real, test-verified edits in `Shrink` and `Protect` ("Fix it"):** For concrete, checkable changes (duplicates, dead code, targeted security fixes), Compressly still edits in an isolated git worktree, runs the project's real test command, enforces `src/guard.js`, and commits only passing changes.
- **Use verified execution briefs for sweeping structural work:** For large architectural upgrades (Black-Box Untangle, subsystem migrations, cross-cutting refactors), Compressly produces an ordered, line-cited blueprint ready for a coding agent via **"Copy for coding agent"** or `compressly mcp`.

---

## Feature 1: "Copy for coding agent" (Immediate, Low-Risk)

A one-click **"Copy for coding agent"** button on:
- **`Ask` answers** (including architecture and untangling maps)
- **`Protect` findings** (especially complex multi-file security chains without an auto-fix)
- **`Shrink` changes** (especially large or blocked refactors that need an interactive agent to finish)

### What the copied brief contains
- **Goal & summary:** Plain statement of the problem or target structure.
- **Verified evidence:** Only line-verified `path:line` quotes checked against the real files on disk.
- **House rules & constraints:** Relevant conventions from the project's `CLAUDE.md` / `AGENTS.md` / `CONTRIBUTING.md`.
- **Verification command:** The project's exact check command (e.g., `npm test`, `go test ./...`) so the receiving agent (Fable, Opus, Codex, Cursor, Droid) proves every step passes.

### Preset `Ask` prompt: Black-Box Untangle Map
Add a one-click starter prompt in `Ask`:
> *"Map this codebase into clean black-box modules with small public interfaces. List every circular dependency, god file, and cross-file tangle with exact lines, then write an ordered step-by-step untangling plan where each step passes tests on its own."*

Zero new job (stays strictly within Compressly's 3 jobs: `Ask`, `Protect`, `Shrink`), zero rewrite risk, and lights up tangled files directly on `CodeMap`.

---

## Feature 2: Black-Box Untangle / Codebase Upgrade (Headline v0.2)

Turn messy large repositories into clean, modular black-box architectures where changing one line inside a module does not break unrelated files.

### Why this directly advances "Long Context That Lasts"
Clean black-box modules permanently compress future AI context. When every domain sits behind a tiny public interface ("USB port"), a coding agent working on a feature only needs to read a 30-line interface file plus one module instead of 30 tangled files.

### 3-Stage Architecture

#### Stage A — Local Static Coupling Map (`src/graph.js`, ~80 lines, zero deps)
Before calling Savant, scan imports across the repo locally in <30ms to compute exact, real structural facts:
- **Circular dependencies** (exact cycle chains: `a.js -> b.js -> c.js -> a.js`)
- **God files** (high line count + high fan-in/fan-out)
- **Cross-folder internal imports** (files reaching into another domain's private internals)
- **Blast radius per file** (how many files transitively depend on touching file X)

#### Stage B — Whole-Repo Black-Box Blueprint (Savant 1.4)
Feed the static coupling graph into the task focus while keeping the frozen whole-repo prefix warm in Savant's cache. Savant outputs:
1. **Target Black-Box Map:** Proposed domains, which files belong in each, and the minimal exported interface ("USB port") for each box.
2. **Verified Tangle List:** Every cycle, leaked internal dependency, and shared global state, grounded in verified `path:line` citations.
3. **Strangler-Fig Step Sequence:** Ordered atomic steps (Step 1: break cycle X; Step 2: extract interface Y; Step 3: hide internals behind re-export shims so existing callers and tests stay green at every commit).

#### Stage C — Elite Agent Execution & Verification Loop
Hand the blueprint to Fable, Opus, or any MCP-connected agent:
- Execute one boundary step at a time on a branch.
- Keep re-export shims at old paths until all callers migrate so the test suite passes after every step.
- Re-run Compressly's warm-cached `Ask` (using the frozen-base + append-only `git diff` tail) to verify no hidden callers or docs were missed.
- Re-run `src/graph.js` locally to prove real structural improvement.

### Real Before / After Metrics (No Invented Numbers)
Every codebase upgrade is judged by exact numbers measured from the repo itself:
- **Circular dependencies:** e.g. `7 -> 0`
- **Cross-boundary internal imports:** e.g. `34 -> 2`
- **Average blast radius:** files transitively affected by editing 1 file (e.g. `18 -> 3`)
- **Module context size:** tokens required to read one module + its dependencies' public interfaces

---

## Sequencing Around the Contest (Deadline: Sat Dec 19, 2:59 AM EST)

1. **Before Friday 10:00 PM EST freeze (Contest Ship):**
   - Finish Vite `search-3`, warm-base real-edit cache measurement, Fastify 5-task agent benchmark, clean Shrink run, and live demo.
   - Ship **Feature 1** ("Copy for coding agent" button + Black-Box Untangle `Ask` preset) as a tiny, zero-risk offline polish commit.
2. **Right after submission (v0.2):**
   - Build `src/graph.js` (cycles, fan-in/fan-out, blast radius) and full **Black-Box Untangle** workflow with before/after coupling metrics and MCP agent handoff.
