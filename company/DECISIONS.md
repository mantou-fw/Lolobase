# Lolobase — Decisions Log

Append-only log of Founder decisions and approved product/technical assumptions. Never rewrite history; supersede earlier decisions with a new dated entry.

---

## 2026-12-23

### D-20261223-01 — Primary Target Audience
- **Decision**: Position Lolobase primarily for **external developer docs**, with internal team wiki / knowledge base as a secondary use case.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Directly targets Mintlify's core use case while retaining Lolobase's differentiators (MIT open-source, single Node process + PostgreSQL, built-in Kanban/Notes/Drawings).
- **Implications**: Phase 2 prioritizes public docs parity, API reference, Git sync, CLI/importers, analytics, and private reader auth ahead of Phase 3 real-time collaborative editing (E6) and agent automations (E10).

### D-20261223-02 — Deployment & Business Model (Hosted SaaS)
- **Decision**: Build **Self-host + Multi-tenant foundation (E16 Better Auth + PostgreSQL RLS)** first; defer Hosted SaaS commercialization (billing, quotas, automated custom domain provisioning).
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Establishes clean tenant isolation early (avoiding costly later rewrites) without prematurely taking on payment/ops overhead.
- **Implications**: E16 delivers full org/workspace tenant isolation and RLS; SaaS billing/quota layers are explicitly out of scope for Phase 0–1.

### D-20261223-03 — MDX Custom JS Security Policy
- **Decision**: **Disallow executing user-supplied custom JS/React in MDX by default.** Support only whitelisted Svelte components; defer operator-opt-in custom components to P3.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Lolobase is a multi-tenant system; executing arbitrary user JS creates severe XSS/sandbox isolation risks.
- **Implications**: 100% compatibility with Mintlify MDX files containing custom React components is explicitly out of scope. Importers and `validate` must report unsupported components with line numbers.

### D-20261223-04 — Content Source of Truth
- **Decision**: Each workspace selects **one exclusive Source of Truth**: either **Git-backed** or **Database-backed**.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Eliminates complex bidirectional merge conflicts between Git pushes and Web Editor edits while supporting both Docs-as-Code teams and non-technical wiki teams.
- **Implications**: Add a workspace-level `source_of_truth` (`'database' | 'git'`) setting starting in Phase 0 schema/access work so E6 (Editor) and E7 (Git sync) enforce clear ownership rules.

### D-20261223-05 — Execution Phasing Strategy
- **Decision**: Execute **Phase 0 (Foundation)** first through full QA verification, then proceed to **Phase 1 (Reader Experience)**.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Building the 4 foundation primitives (single content pipeline, job queue, unified visibility, unified events) plus E13.1, E16, E17, E18, and CI prevents rework across every subsequent epic. After Phase 1, validate with 3–5 early users before finalizing Phase 3–4 investment.
- **Implications**: Gate 1 covers the full Roadmap direction and detailed Phase 0 PRD & tasks. Phase 1 detailed tasks will be gated after Phase 0 passes QA.

### D-20261223-06 — Gate 1 Approval (Phase 0 Foundation PRD & Task Queue)
- **Decision**: Approved Gate 1 (`company/SPEC.md` and `company/TASKS.md` for Phase 0 Foundation — 12 atomic tasks `T-20261223-01` through `T-20261223-12`). Authorized writing `company/` documentation into the repository and initiating Phase 0 Wave 1 handoffs to Dev Bot, DevOps Bot, QA Bot, and Growth Bot (non-public positioning prep only).
- **Approved by**: Founder (via Item 4, 2026-12-23)

### Baseline Technical Facts Verified (2026-12-23, commit `8c603c6`)
- **FACT**: Stack is SvelteKit 3 (`@sveltejs/adapter-node`), Svelte 5, Vite 8, TypeScript 6, Tailwind CSS v4, Drizzle ORM, PostgreSQL (`pgcrypto`, `pg_trgm`, `vector`), Vitest, `pnpm`, Node `>=22.15`.
- **FACT**: `company/` directory did not exist at commit `8c603c6`.
- **FACT**: `db` proxy (`src/lib/server/db/client.ts:129-138`), `bootstrap.getDb()` (`src/lib/server/db/bootstrap.ts:195-200`), and `openWorkspaceScope`/`findWorkspaceScope` (`src/lib/server/repositories/workspace-scope.ts:37-51`) all bypass `withTx()`'s `AsyncLocalStorage` and must be fixed before PostgreSQL RLS can work.
- **FACT**: Loading `/w/<ws>/<path>` reads all public pages + `content` 3×; `/w/<ws>` root reads 4×; `/w/<ws>/_assets/<id>` also calls `listPublicPages` before cache lookup.
- **FACT**: Additional gaps vs. draft spec discovered during static audit (to track in Phase 1–2): public docs Mermaid is unhydrated on `/w/*`; `Tabs`/`CodeGroup` are static HTML only; OpenAPI try-it-out has a backend proxy (`/_api/openapi/try`) with no frontend UI; snippet variables and per-endpoint OpenAPI URLs do not exist.
