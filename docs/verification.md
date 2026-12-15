# Lolobase verification

Checked against the original checkout at `fe6eab0` on macOS using Node.js 26.9.0 and pnpm 11.25.0. The production server ran on loopback. All test users, records and tokens were created in isolated in-memory or temporary on-disk databases.

[Desktop brief](daily-brief.png) · [Phone brief](daily-brief-mobile.png) · [Answer with a source](cited-answer.png)

## Checks

| Check | Result |
| --- | --- |
| `pnpm test` | 58 passed across 9 files, up from 43 on the original checkout |
| `pnpm check` | 0 errors, 0 warnings |
| `pnpm build` | Node build passed. Vite still reports chunks over 500 kB, including diagram code. |
| Chromium | Sign up, create and assign a task, filter priorities, ask, save and rerun a question, complete and undo, create a follow-up from a wiki source, open a shared daily note and navigate to a Kanban card |
| Responsive layout | Desktop at 1366 px and phone layouts at 390 and 375 px, including dark mode. No horizontal page overflow in the tested views. |
| Streamable HTTP MCP | Issued a token through the UI, listed tools, fetched a brief, opened the same daily note, created a linked task, verified its cited answer, added a comment and proposed an edit |
| Persistence and sharing | Restarted with the same SurrealKV database. A second account with the same display name saw the shared tasks and review. The first account’s saved questions and personal assignments stayed separate. |

The browser and HTTP checks were local smoke tests. The automated regression suite is in [work.service.spec.ts](../src/lib/server/services/work.service.spec.ts) and [page-domain.spec.ts](../src/lib/domain/page/page-domain.spec.ts), alongside the existing tests.

## Fixes to watch when upgrading

- **Concurrent requests.** First sign-ups, daily note creation, board edits, page changes and proposal decisions now serialize conflicting operations inside a single server process. The tests exercise simultaneous sign-ups, opening a shared note and partial task edits.
- **Editing and review.** An agent changing only priority now preserves the due date, description, assignee and checklist. Required review applies to editor writes through MCP and the browser. A stale proposal cannot replace a newer page revision.
- **Visibility.** Server checks cover page paths, record types, workspace IDs, version comparisons, counts, graph links and agent scopes. The tests check that denied wiki sources and missing agent scopes remove records and their related links from answers.
- **Dates.** Invalid dates are rejected. Date-based questions use the supplied calendar and timezone. Activity questions cite the newest matching record even when an older title matches the keywords better.
- **Performance.** The brief can read page, task and note metadata without loading their full text. Approval details are fetched in batches. Version counts avoid loading old page bodies. Reordering cards uses a transaction.

## Function timings

The numbers below are local medians from nine runs per version, alternating execution order. Both versions produced the same aggregate search score and the same diff for the measured inputs. Timings exclude the browser, server transport and database.

| Operation | Original | Updated |
| --- | ---: | ---: |
| Score 600 exact-match documents | 61.72 ms | 6.54 ms |
| Compare one changed line in 2,500 lines | 31.44 ms | 0.15 ms |

The search fixture used 400 lines per document, “Engineering release” titles, a “project” tag and the query “engineering project”. Exact matches now skip tokenizing bodies for approximate spelling checks. The comparison fixture used numbered lines with a single change at index 1,200. The diff removes common leading and trailing lines before allocating a comparison table.

Large rewrites that would need more than two million comparison cells appear as a replacement of the changed region. Keyword answers still scan workspace text. These measurements do not establish multi-user throughput or performance on a large production dataset.
