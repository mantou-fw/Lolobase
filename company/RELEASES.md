# Lolobase Releases

Owner: DevOps Bot. Created 2026-12-23 for `T-20261223-12` (Phase 0 staging deployment).

> Gate 2 status source: QA Bot `company/QA-GATE2-REPORT.md` (branch `faithli-dev/qa-gate2-t20261223-11`, commit `fd40e10`) / QA handoff. Founder acceptance `e96` is recorded in `company/DECISIONS.md` `D-20261223-08`.
> The Gate 2 **CONDITIONAL PASS** carries to `6f9d97e`. Acceptance covers **merge + staging only**.
> Pre-Gate-3 mandatory carry-forwards: `G2-M-04`, `G2-M-11`, `G2-M-12`, `G2-L-01`, `G2-L-02`, `G2-L-03`.
> **Gate 3 (production) is NOT approved and was NOT requested.**

## Gates & releases

| Gate / release | Date | Status | Evidence |
| --- | --- | --- | --- |
| Gate 2 (T-20261223-11, QA) | 2026-12-23 | CONDITIONAL PASS, accepted for staging (Founder `e96`) | `company/QA-GATE2-REPORT.md` @ `fd40e10`; `D-20261223-08` |
| T-20261223-12 staging deployment | 2026-12-23 | Deployed & healthy | target commit `51282d186c967b15c43a6a071368fe412a8d4d1b` |

Merged main lineage for the staging target: QA-passed foundation tip `6f9d97e` (`a80c52d`, `59145c8` included), merge `bd69886`, docs commit `51282d1`.

## Staging environment (facts)

- Host: macOS arm64. Docker CLI 29.10.2 + Docker Compose 5.8.1 talking to Podman VM 5.8.11 (`podman-machine-default`, libkrun, 2 CPU / 2 GiB), which was running during deployment.
- Persistent local Docker Compose project `lolobase-staging` (not an external host).
- URL: `http://localhost:3000` (loopback only). Database: `127.0.0.1:55432` (loopback only).
- Named volumes: `lolobase-staging_pgdata`, `lolobase-staging_lolobase_data`.
- Images:
  - postgres: `pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30` (manifest digest pin).
  - app: built locally from the target tree, no registry digest; image ID `sha256:eccf8f45c07eb510ab1499c786b6a3b22e2bc41c5b80d9067840552aa714f592`, tagged `lolobase-staging:51282d1` (also `lolobase-staging-lolobase:latest`).
- Services: default profile only (`postgres` + `lolobase`); MinIO (`s3`) and Redis (`redis`) profiles are not enabled. `ASSET_STORAGE_DRIVER=local`; cache is L1 only (no Redis L2).
- Secrets: real random values (`openssl rand -hex 32`) in an external mode-0600 env file at `/Users/faithli/orca/staging/lolobase/.env`; values are never committed or logged. Rotate them if this host or its backups are shared.
- Operator files (outside the repo): `/Users/faithli/orca/staging/lolobase/` (0700) with `.env` (0600), `compose.staging-override.yml`, `backups/` (0700), `.staging-admin` (0600), `README.operator.txt`. VM-local init copies live at `/var/lib/lolobase-staging/` (`init.sql` 0644, `init.sh` 0755, SELinux `container_file_t`).
- Because this host's Podman virtiofs bind mounts of `/Users`, `/private` and `/var/folders` are broken, the postgres init files are mounted from the VM-local copies and the app port is forced loopback via an external Compose override (`!override`). A standard Linux Docker Engine host does not need this workaround (the standard path was verified separately by QA/DevOps).

### Limitations

- Local-only staging: not externally reachable, no TLS/domain, not production.
- The Podman VM must be running and is local to this Mac; the stack stops being available if the VM or host stops.
- `compose.staging-override.yml` is required only because of this host's broken Podman virtiofs mounts.
- Single host, no HA, no off-host backup; the staging DB backup is on the same machine.

## Deployment & health verification (T-20261223-12, 2026-12-23)

Commands (from the repo checkout):

```
docker compose -p lolobase-staging -f docker-compose.yml \
  -f /Users/faithli/orca/staging/lolobase/compose.staging-override.yml \
  --env-file /Users/faithli/orca/staging/lolobase/.env build
... up -d
```

Observed results:

- `docker compose ... ps`: only `postgres` and `lolobase`, both `running`/`healthy` (`docker inspect .State.Health.Status` = `healthy` for both; postgres health log: "accepting connections").
- Published ports (`docker port` / inspect): `127.0.0.1:3000->3000/tcp` (app) and `127.0.0.1:55432->5432/tcp` (DB). No `0.0.0.0` binding. No MinIO/Redis containers.
- `curl -fsS -D - http://127.0.0.1:3000/_health`: HTTP 200, `content-type: application/json`, `cache-control: no-store`, body `{"status":"ok"}` (no redirect).
- `GET /` unauthenticated: HTTP 303 to `/_auth?mode=signup`.
- `GET /llms.txt`: HTTP 200. On a fresh seed the 5 seeded pages (`home`, `guides/getting-started`, `guides/markdown-reference`, `architecture/overview`, `architecture/postgresql`) have `visibility=workspace`, so the index initially had no public pages. For the public-docs path check, the seeded `home` page was set to `visibility=public` in the staging DB (staging-only data change); `llms.txt` then listed it and `GET /w/default/home` returned 200 (HTML) and `GET /w/default/home.md` returned 200 (`text/markdown`).
- Database/role checks inside the `lolobase` container using its own env:
  - app (`DATABASE_URL`): `current_user=lolobase_app`, `rolsuper=false`, `rolbypassrls=false`, owned public tables = 0; reading `drizzle.__drizzle_migrations` is denied.
  - admin (`MIGRATION_DATABASE_URL`): `current_user=lolobase`, `drizzle.__drizzle_migrations` count = 17 (17 `.sql` migration files).
  - `pages`: RLS enabled and forced. `ALTER TABLE pages DISABLE ROW LEVEL SECURITY` denied ("must be owner of table pages"). `TRUNCATE events` denied. App role `SELECT password_hash FROM users` denied.
  - GUC spoof probes: `SET LOCAL app.auth_context='on'`, `app.migration='on'`, `app.mcp_auth='on'` each exposed 0 rows (extra=0 over the baseline), matching the QA delta evidence.
  - auth (`BETTER_AUTH_DATABASE_URL`): `current_user=lolobase_auth`; `SELECT count(*) FROM pages` denied (permission denied for table pages).
- Session stability: first staging admin `staging-admin@lolobase.local` created via `POST /_api/auth/sign-up/email` (HTTP 200, Origin `http://localhost:3000`). `GET /_api/auth/get-session` returned 200 with a non-null session; after `docker compose ... restart lolobase` and `/_health` 200, the same cookie still returned a byte-identical non-null session (stable `BETTER_AUTH_SECRET`). The password is stored only in the mode-0600 `.staging-admin` file outside the repo.
- DB backup: `/Users/faithli/orca/staging/lolobase/backups/staging-20261223T090704Z.dump`, 268641 bytes, PostgreSQL custom format, 697 TOC entries, validated with `pg_restore --list`. Directory 0700, file 0600; not committed.

## Rollback verification

Executed as a real drill on an isolated project `lolobase-staging-drill` (own volumes, app `127.0.0.1:3010`, DB `127.0.0.1:55433`) using the previous main commit `994f1a1` (pre-Phase-0, migrations 0000-0009) built from a `git archive` export outside the repo. The `lolobase-staging` stack was not touched. Evidence log: `/Users/faithli/orca/staging/lolobase/drill/drill.log`.

| Step | Result |
| --- | --- |
| Deploy previous release `994f1a1` | `/_health` 200; `__drizzle_migrations` = 10 |
| Pre-upgrade DB backup | custom-format dump, 105722 bytes, 251 TOC entries, valid |
| Upgrade to target `51282d1` on same volume (roles via `20-roles.sh` + target app) | roles created; `/_health` 200; `__drizzle_migrations` = 17 |
| Rollback: stop target app, `dropdb --force`/`createdb`, `pg_restore --no-owner` pre-upgrade dump, start `994f1a1` | `/_health` 200; `__drizzle_migrations` = 10 (old schema) |
| Recover: re-deploy target `51282d1` | `/_health` 200; `__drizzle_migrations` = 17 |
| Cleanup | drill containers/volumes/network/image and temp source removed |

Not executed: rollback on a production deployment (none exists), and image-only rollback without a DB restore (not valid: migrations are forward-only).

Rollback runbook: keep the pre-change DB backup and the current image tag (`docker tag <image> lolobase-staging:51282d1`); on failure, stop the app, restore the backup into a fresh staging DB as the admin role (`dropdb --force`, `createdb`, `pg_restore --no-owner`), start the previous release image/compose, verify `/_health` 200 and the expected migration count, then re-deploy the target when ready. Operator commands are in `README.operator.txt`. A rollback implies downtime and loss of writes made after the backup.

## Known risks / NOT TESTED (carried from QA)

- GitHub-hosted CI; clean native Linux with zero overrides; native amd64; real Chrome; AWS S3/R2. See `company/QA-GATE2-REPORT.md` for the QA matrix.
- Staging caveats above (single local host, Podman VM, no external TLS/domain, local-only backup, no S3/Redis profiles).
- Pre-Gate-3 mandatory items: `G2-M-04`, `G2-M-11`, `G2-M-12`, `G2-L-01`, `G2-L-02`, `G2-L-03`.

## Deployment status

- **Staging**: Deployed & healthy (`T-20261223-12` Completed) at `http://localhost:3000`.
- **Production**: **NOT DEPLOYED** — Gate 3 approval is required. No push and no public publish were performed for this release.
