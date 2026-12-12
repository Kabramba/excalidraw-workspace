# Excalidraw Workspace — Agent Briefing

This folder briefs AI agents (and the humans steering them) on this project: what it is, why it exists, how it is built, what was verified and how, and which parts can be reused elsewhere, for example in a CorkBoard-style app built on Excalidraw frames.

> **Read [00-ground-rules.md](00-ground-rules.md) first.** This project and these documents were written by an AI agent. They were cross-checked by competing reviewers and by an automated fact check ([tools/verify-facts.mjs](tools/verify-facts.mjs)). Still, treat every statement as a claim to check against the code before you rely on it for anything that matters.

## Index

| # | File | Read it when you need… |
|---|---|---|
| 00 | [ground-rules.md](00-ground-rules.md) | How to use this briefing without hallucinating: evidence labels, what does not exist, how to verify a claim |
| 01 | [project-overview.md](01-project-overview.md) | What the app is, why it exists, scope, status, platforms |
| 02 | [architecture.md](02-architecture.md) | Processes, module map, IPC contract, data flow |
| 03 | [save-pipeline-and-data-safety.md](03-save-pipeline-and-data-safety.md) | Autosave state machine, atomic writes, backups, recovery, conflicts, quit |
| 04 | [excalidraw-integration.md](04-excalidraw-integration.md) | How the `@excalidraw/excalidraw` component is embedded, and its quirks |
| 05 | [frames-for-corkboard.md](05-frames-for-corkboard.md) | **Excalidraw frames**: data model, APIs, and what this project does and does not do with them |
| 06 | [security-and-offline.md](06-security-and-offline.md) | Sandbox, CSP, IPC validation, how "no network" is enforced and tested |
| 07 | [packaging.md](07-packaging.md) | Linux `.deb` and Windows Squirrel/ZIP, and how each is verified |
| 08 | [testing-and-verification.md](08-testing-and-verification.md) | Test suites, how to run them, how CI results are read back |
| 09 | [lessons-learned.md](09-lessons-learned.md) | Bugs an AI-built project hit, and the habits that caught them |
| 10 | [reuse-playbook.md](10-reuse-playbook.md) | How to lift pieces into another app (e.g. CorkBoard) |
| 11 | [verification-report.md](11-verification-report.md) | Results of the latest full re-verification (lint, tests, competing reviews), with the commit it applies to |
| — | [facts.json](facts.json) + [tools/verify-facts.mjs](tools/verify-facts.mjs) | Machine-checkable key facts: `node docs/briefing/tools/verify-facts.mjs` |

## Reading orders

- **"I'm building CorkBoard and want the frame knowledge":** 00 → 05 → 04 → 10 → 09.
- **"I'm changing this repo":** 00 → 01 → 02 → 03 → 08, plus the repo's [`CLAUDE.md`](../../CLAUDE.md).
- **"I only need the facts":** 00, then run `node docs/briefing/tools/verify-facts.mjs` and read `facts.json`.

## Source-of-truth order

When sources disagree, trust them in this order:

1. The code and its tests at the current commit.
2. CI results for that commit (check-run annotations).
3. [`docs/PLAN.md`](../PLAN.md) §17–§18 (implementation notes).
4. This briefing.
5. `docs/PLAN.md` §1–§16 (the original plan, written before the code existed; partly superseded).

Repository: `github.com/Kabramba/excalidraw-workspace` (private). Briefing written against branch `claude/cool-bell-dtvg4j`. See 11-verification-report.md for the exact commit.
