# CineSphere Reusable Prompts

These prompts are copy-ready. Replace bracketed placeholders, keep the requested scope explicit, and attach any external evidence the agent cannot access.

## 1. Project Orientation

```text
You are onboarding to the existing CineSphere repository. Follow the root AGENTS.md and preserve all existing tracked and untracked work.

Conduct an evidence-based, read-only orientation. Establish the repository root, branch, HEAD, local/remote relationship where available, working-tree status, recent history, and all applicable AGENTS.md files. Read README.md and tasks.md, then the relevant parts of docs/PROJECT_PLAN.md, docs/ARCHITECTURE.md, docs/DATABASE_DESIGN.md, docs/AI_DEVELOPMENT_GUIDE.md, and current phase specifications. Inspect representative implementation, migrations, tests, CI, and package configuration to verify material claims; do not treat proposals as implemented features.

Report:
1. product purpose, users, operating modes, scope, and non-goals;
2. actual architecture, technology stack, component ownership, and data flow;
3. phases/milestones classified as implemented and verified, implemented but not fully verified, planned, deferred, blocked, or not started;
4. current milestone, dependencies, open technical decisions, and next pending work;
5. contradictions or stale documentation, with exact file/line evidence;
6. Git and CI evidence, clearly separating what you verified from supplied claims.

Non-goals: do not edit files, implement features, change dependencies, access or modify the database, run migrations/ingestion/backfills, commit, push, or modify remote state. End with an onboarding report and recommended documentation corrections only.
```

## 2. Phase / Milestone Planning

```text
Prepare an implementation plan for [MILESTONE]. Follow AGENTS.md and treat tasks.md as the progress source of truth.

Start with a read-only Git preflight and preserve all user changes. Read the milestone entry and only the relevant architecture, database, project-plan, Stage 5 specification, decision record, source, migration, and test files. Confirm that [MILESTONE] is pending and that planning it is authorized. Trace its dependencies and [ACCEPTANCE CRITERIA] into the current implementation. Identify existing services, repositories, shared contracts, telemetry, fixtures, and test infrastructure that can be reused.

Produce a focused plan containing:
- verified current state and prerequisite status;
- exact scope, non-goals, and architectural boundaries;
- affected database, API, frontend, shared-package, Python ML, documentation, and CI/test areas (state "none" where applicable);
- proposed file-level changes and interfaces without writing implementation code;
- migration/data-safety strategy, transaction/lease behavior, rollback or recovery considerations, and observability reuse;
- risks, unknowns, unresolved technical decisions, and approval gates;
- ordered implementation units with acceptance evidence and exact verification commands.

Do not implement, edit files, mutate a database, install dependencies, or begin a later milestone. Distinguish verified facts from assumptions and supplied evidence. Wait for explicit approval before implementation.
```

## 3. Execute an Approved Task

```text
Implement the explicitly approved CineSphere task: [TASK].

Approved scope: [APPROVED SCOPE]
Acceptance criteria: [ACCEPTANCE CRITERIA]
Explicit non-goals: [NON-GOALS]

Follow AGENTS.md. Begin with a read-only preflight: repository root, branch, HEAD, status, relevant history, applicable instructions, and the exact existing implementation/tests. Preserve all tracked and untracked user changes. Confirm that the task is still pending and that no prerequisite or open decision blocks it. State a small change plan, affected files, risks, and verification before editing.

Develop test-first where behavior or a bug can be expressed by a meaningful test. Make the smallest coherent change, reuse existing contracts/repositories/ObservabilityModule/PipelineTrackingService, and preserve architecture, data integrity, API behavior, and hosted/local-mode boundaries. Do not add infrastructure or substantial dependencies without separate approval. Never weaken a test or protection merely to pass validation.

Run the relevant unit, integration, E2E, database-integrity, and Python ML checks using repository scripts. Use only a dedicated disposable test database for database tests; never mutate the personal development database. Review the full diff and run git diff --check. Update tasks.md and technical documentation only for work demonstrated by verification.

Report exact files changed, acceptance criteria satisfied, commands and actual outcomes, skipped checks and limitations, and remaining risks. Do not commit, push, deploy, mutate remote state, or automatically begin the next milestone. Stop after [TASK].
```

## 4. Verification and Evidence Audit

```text
Independently audit the completed CineSphere work for [MILESTONE OR CHANGE]. Follow AGENTS.md. This is verification, not implementation.

Establish the Git baseline and inspect the complete relevant diff, commits, source, contracts, migrations, tests, generated artifacts, task/documentation updates, and CI results. Map every item in [ACCEPTANCE CRITERIA] to concrete evidence. Run the relevant typecheck, lint, format, unit, integration, E2E, ML, migration, and git diff --check commands where safe. For database checks, use only an approved disposable test database; do not run migrations or writes against the personal development database.

Test positive, negative, failure, retry/resume, concurrency, cancellation, and rollback paths as applicable. Review query parameterization, input validation, secret/log hygiene, authorization/hosted-mode behavior, transaction isolation, constraints/triggers, lease fencing, telemetry, and personal-data boundaries. Confirm migrations are forward-safe and that documentation does not overstate implementation.

Clearly separate:
- independently verified results with commands/output summaries;
- implementation evidence inspected but not executed;
- owner-supplied or CI claims not independently verified;
- environmental blockers and residual risks.

Return a PASS, REWORK, or BLOCK recommendation with reasons and severity-ordered findings using exact file and line references. Do not edit code, tests, docs, data, Git history, or remote state unless a separate fix request is approved. Do not progress to the next milestone.
```

## 5. Code Review and Root-Cause Investigation

```text
Review and investigate [SUSPICIOUS BEHAVIOR OR CHANGE] in CineSphere. Follow AGENTS.md and begin with a read-only Git and instruction preflight.

Reproduce the problem where safe, then trace it across the responsible boundary: frontend, REST contract, NestJS orchestration/domain logic, Prisma/repository, PostgreSQL constraints/triggers, Python JSONL inference, or CI/test infrastructure. Read the complete relevant diff and existing tests before drawing conclusions. Compare behavior with tasks.md, architecture/database docs, and [EXPECTED BEHAVIOR].

Report findings first, ordered by severity. Every actionable finding must include an exact file and line reference, affected behavior, reproduction or evidence, and why the existing test suite did not prevent it. Identify the root cause and responsible architectural boundary; distinguish root causes from downstream symptoms. Note security, data-integrity, concurrency, privacy, and regression impact.

Recommend the smallest coherent correction and the tests that would prove it. Do not perform speculative refactors, introduce new abstractions without need, weaken tests/protections, change accepted decisions, mutate the database, or edit files unless implementation is separately authorized. If no defect is found, say so and describe the remaining uncertainty or missing evidence. Do not begin unrelated work or the next milestone.
```

## 6. Milestone Completion and Handoff

```text
Complete the verification and handoff for the approved CineSphere milestone [MILESTONE]. Follow AGENTS.md. Do not start new feature work.

Inspect the final Git diff and implementation, then verify every item in [ACCEPTANCE CRITERIA]. Run the relevant repository checks and record exact commands and actual results. Inspect CI status where available. Confirm database migrations, integrity rules, rollback/recovery behavior, observability, security, personal-data separation, and regression/negative paths where relevant. Clearly label anything supplied or not independently verified.

Update tasks.md only for acceptance criteria supported by the implementation and successful verification. Make narrowly scoped updates to architecture, database design, project plan, README, or stage specifications only when current-state facts changed. Do not mark a larger phase complete because one sub-milestone passed.

Provide a concise handoff containing:
- actual changes and files/areas affected;
- acceptance criteria and evidence;
- exact test, validation, and CI outcomes;
- working-tree state and any preserved unrelated changes;
- known limitations, residual risks, deferred work, and unresolved decisions;
- commit hash/message only if committing was separately authorized;
- the next pending milestone and prerequisites, without implementing it.

Do not commit, push, merge, deploy, modify remote state, execute a backfill, or advance beyond [MILESTONE] without explicit approval. End with an explicit stop at the milestone boundary.
```
