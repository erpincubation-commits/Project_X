# CRM increment: release candidate record

**Prepared:** 3 December 2026 (CRM-14)  
**Status:** Development candidate. **Not approved, not released and not deployed.** No reviewer decision is recorded below.  
**Decision requested:** whether this candidate may proceed, and what must close first. The engineering recommendation is **do not release yet**: see [blocking items](#open-items-and-limitations). Use with synthetic data only.

## 1. Candidate

| Item | Value |
| --- | --- |
| Selected stories | CRM-01 (approved for development with open items), CRM-02 to CRM-11, CRM-12 (selected), CRM-13, CRM-14 |
| Source | Branch `crm_capabilities`, base commit `687a3ca1d2cff61e68eef337c95d1c6b4dc9d1d5` **plus uncommitted changes** (CRM-12 to CRM-14) |
| Source digest | SHA-256 `dca2a51ddf674bee5dc81b897b260e78004f7754f444976645f32e1e82a7c6bf` over 183 files in `apps`, `packages`, `tools`, `package.json` and the lock file (line endings normalised; documents excluded) |
| Versions | Application, server, desktop and contracts `0.2.0`; Electron 45.3.2 |
| Database | Schema 25 (migrations 17–25 are CRM) |
| Desktop installer | Local build `SMB-ERP-0.2.0-x64-setup.exe`, **unsigned**, SHA-256 `2dadbb7483224ebe2e74a4c6d3b8e9c403b1569e579d4786bb4687d73879f180`; packaged startup check passed. It is a development artefact under ignored `.local/crm-release/package/`; rebuild from a committed revision before review |
| Configuration | Optional `BUSINESS_TIMEZONE` (default `Asia/Kolkata`) is the only CRM setting. No new service, port or dependency |
| Attachments and integrations | None. CRM has no file attachments, outbound jobs, email, calendar or Sales-system connection, so there is no external dependency to enable. The Sales handoff is manual |

### Supported environment

| | Exercised for this candidate | Declared or intended, not exercised here |
| --- | --- | --- |
| Operating system | Windows 11 x64, single computer (8 logical CPUs, 10 GB) | Separate server and client computers; Windows Server |
| Node.js | 26.13.1 | `>=22.12.0`; CI uses 24 (CI has not run this candidate) |
| PostgreSQL | 18.6 | Other versions |
| Network | Loopback HTTP | HTTPS reverse proxy, certificates, firewall |
| Install | Packaged application launch | Signed install, upgrade-in-place and uninstall on a clean computer |

## 2. Upgrade, compatibility and recovery plan

### Compatibility

- Server and database must match exactly: the schema 25 server refuses to start on an older schema.
- Server and desktop must be built from the same revision and upgraded together. **There is no version handshake, and the version number is still 0.2.0**, so identify builds by installer checksum. Mixed old/new client and server use was not tested and is unsupported.
- Schema 17–25 add objects and columns and widen constraints; schema 23 backfills the closing time of already closed opportunities. No pre-CRM row is rewritten.

### Access after upgrade

The nine pre-CRM roles have exactly the permissions they had at the schema 8 revision (`36ca8d5`) and gain no CRM access. CRM requires an administrator to assign one of the three new roles (one role per account), which is a change of that person's other access. Administrators handle CRM privacy cases through `privacy.manage` without CRM workspace access. Migrations do not end existing sessions; stop the API for the upgrade and revoke sessions if the plan requires fresh sign-in.

### Upgrade procedure

Follow [upgrade and release](OPERATIONS_RUNBOOK.md#upgrade-and-release): stop clients and writers, take an encrypted backup and prove it restores, run `db:status` and `db:dry-run`, run `db:migrate`, verify, then start the matching server and desktop.

### Rollback and forward repair

| Situation | Action |
| --- | --- |
| Migration fails | All pending migrations run in one transaction and roll back together. Keep access closed, find the cause, repair with a corrected release and rerun. Never edit applied migrations or stored checksums |
| Upgrade succeeded, release must be withdrawn before reopening | Restore the pre-upgrade backup into a **new** database, deploy the matching older server and desktop, switch the connection |
| Withdrawal after CRM or other work was entered | The older backup loses it. Prefer forward repair. If rolling back, the incident owner must accept the loss, export the CRM privacy register first, and arrange re-entry. There is no down-migration |
| Defect without data damage | Ship a forward fix as a new release; add a new migration if the schema must change |

## 3. Results

All runs: 3 December 2026, one development computer, disposable databases, synthetic data.

| Check | Command | Result |
| --- | --- | --- |
| Type check | `npm run check` | Passed |
| Unit and contract tests | `npm test` | Passed (3 and 9) |
| Desktop unit tests | `npm run test:desktop-unit` | Passed (4) |
| API, permission, concurrency, retry, upgrade, import and privacy tests | `npm run test:integration` | Passed (19 of 19) |
| Real desktop multi-role flows including CRM | `npm run test:desktop` | Passed |
| Automated accessibility and keyboard focus | `npm run test:accessibility`, desktop run | Passed: no automated violation on 21 sampled screens; items needing manual review listed below |
| Encrypted backup and restore | `npm run test:recovery` | Passed |
| CRM release rehearsal | `npm run release:crm-rehearsal` | Passed (below) |
| Load, customer baseline | `npm run test:load` | Passed: p95 67 ms, no failures |
| Load, CRM | `npm run test:load:crm` | Passed (below) |
| Repository security assertions | `npm run security:check` | Passed |
| Runtime dependency advisories | `npm run security:dependencies` | No known vulnerabilities reported on the run date |
| Packaged startup | `node tools/packaged-smoke.mjs <path>` | Passed |
| Hosted CI | GitHub workflow | **Not run** |

### Populated schema 8 rehearsal

A schema 8 database was built with the schema 8 migrations (checksums identical to revision `36ca8d5`) and populated with five customers including duplicate names and boundary codes, all nine roles and an inactive account, a supplier, item, purchase request, books, posted stock, a posted customer invoice and part collection, history, audit and a privacy case.

| Verification | Result |
| --- | --- |
| Dry run, and an upgrade made to fail at its last step | Schema 8 and data unchanged |
| Upgrade to 25 | All 41 pre-upgrade tables identical on their original columns; AR/AP/GRNI reconcile; no CRM rows created; rerun does nothing |
| Pre-CRM roles on CRM routes | Refused |
| Conversion: five simultaneous attempts plus exact retry; request approved twice at once | One conversion each; 2 converted leads; customers 5 → 6 (one linked existing, one created); legacy customer rows unchanged |
| CRM events and finance | 24 finance and stock tables identical after leads, opportunity, win, handoff, acknowledgement and activity: nothing posted |
| Rollback | Pre-upgrade backup restored as schema 8 with original data and no CRM objects. Running the older application against it was **not** exercised |

The rehearsal data is synthetic and small. **No copy of an actual installation was rehearsed.** The development database on the build computer is at schema 20 and was not migrated.

### CRM workload

Assumed volumes, not agreed with the business: 20 representatives, 5,000 contacts, 3,000 leads, 4,000 opportunities, 8,000 activities; 800 operations at concurrency 10; p95 budget 2,000 ms.

| Operation | p95 | Operation | p95 |
| --- | --- | --- | --- |
| Lead list (own) | 54 ms | Overdue activities (all) | 211 ms |
| Lead search (all) | 69 ms | Pipeline report (own / all) | 177 / 205 ms |
| Lead detail | 63 ms | Duplicate review queue | 168 ms |
| Contact search (all) | 475 ms | Create lead / exact retry | 163 / 57 ms |
| Open opportunities (own) | 77 ms | | |

880 requests, no failures, about 89 requests/second; retries created no duplicates and nothing reached finance. This does not establish production capacity. Contact search is the slowest and should be watched as volumes grow.

### Backup, restore and privacy replay

| Verification | Result |
| --- | --- |
| Coverage | All 11 CRM tables are inside the encrypted logical backup, with privacy cases, history, audit and retry records |
| Isolated restore | Every table equals the backup point; converted lead keeps its customer; old sessions refused; new CRM work accepted |
| Restricted exports | After restore, manager, steward, representative and auditor are refused the access extract; administrator receives it |
| Post-backup minimisation | Absent from the restored copy until the register was replayed (dry run, then apply); contact and history then show no email |
| Data entered after the backup | Lost, as expected; re-entered manually |

| Measure (270 KB synthetic archive) | Observed |
| --- | --- |
| Backup | 0.9 s |
| Restore with verification | 2.9 s |
| Restore to API ready, including replay | 4.4 s |
| Upgrade 8 → 25 / rollback restore | 0.4 s / 2.2 s |

**RPO and RTO are not agreed, so none is met or demonstrated.** The recovery point is the last good backup (plus the last privacy register for CRM privacy decisions). The timings exclude detection, decisions, key retrieval, infrastructure, MFA sign-in, reconciliation and realistic data size. The business must set targets and rehearse on representative infrastructure.

## 4. Operator responsibilities

| Responsibility | Named person | Frequency or trigger |
| --- | --- | --- |
| Release operator and rollback owner | Not assigned | Each release |
| Encrypted backups, off-host copies, monitoring of age and failure | Not assigned | To meet the agreed RPO |
| Backup key and MFA key custody and escrow, tested access | Not assigned | Continuous |
| CRM privacy register export, stored apart from backups | Not assigned | After every CRM privacy action and on schedule |
| Restore rehearsal and RPO/RTO measurement | Not assigned | Before release, then periodically |
| Restricted runtime database role, TLS, firewall, service supervision | Not assigned | Before release |
| `ops:cleanup -- --apply` (expired previews and sessions) | Not assigned | Daily |
| CRM role assignment and removal; reassignment of work for departing owners | Not assigned | On staff change |
| Duplicate reviews, new-customer requests, handoff acknowledgement | Not assigned | Business queue targets not set |

## 5. Instructions and support handover

- Users and administrators: [user guide, CRM](USER_GUIDE.md#crm-leads-and-contacts) and [privacy requests](USER_GUIDE.md#privacy-requests).
- Operators: [runbook](OPERATIONS_RUNBOOK.md), [backup and recovery](BACKUP_RESTORE.md), [privacy inventory and replay](CRM_PRIVACY_INVENTORY.md).
- Collect for a support case: time, role, screen, the on-screen message and request reference, record number (`LEAD-`, `OPP-`, `ACT-`, `HND-`). Do not collect names, contact details, note text, passwords or codes.

| Report | First response |
| --- | --- |
| No CRM menu or records | Check the assigned role; pre-CRM roles have no CRM access. Representatives see their own records only |
| "Changed by another user" | Refresh and repeat. Do not edit the database |
| Save timed out | Retry the same action; refresh before entering it again |
| Lead cannot be converted | Read the listed blockers: status, owner eligibility, current duplicate review, privacy restriction |
| Wrong conversion or imported batch | No correction or reversal function. Escalate to the data owner; do not edit tables |
| Privacy restriction message | Refer to the privacy officer; do not work around it |
| Import rejected | Correct the file and preview again; the batch is all-or-nothing |
| Server will not start after upgrade | Check `db:status`; use the matching release; do not alter migration records |
| Suspected exposure, or finance figures changed by CRM use | Incident process: restrict access, preserve evidence, escalate immediately |

Support contacts, hours, severity targets and the escalation chain are **not defined**.

## Open items and limitations

No automated test failed on the final source. The items below remain.

| # | Item | Blocks release? | Needs |
| --- | --- | --- | --- |
| 1 | Candidate includes uncommitted changes | Yes | Commit, rebuild and rerun the checks on that revision |
| 2 | Lawful basis, communication rules, retention periods and the privacy review are open; no automatic deletion | Yes, for any real personal data | Privacy, Finance, IT |
| 3 | CRM defaults adopted without separate owner confirmation (CRM-05 to CRM-13); one person holds all CRM-01 reviewer roles | Yes | Named reviewers confirm |
| 4 | Phase 1 and controlled-pilot gates are not recorded as accepted | Yes | Product owner |
| 5 | No rehearsal on a copy of a real installation or representative infrastructure; RPO/RTO unagreed; operator roles unassigned | Yes | IT and business owner |
| 6 | Version number unchanged across schema 8 → 25 and no client/server handshake | Yes, before distribution | Release owner picks a version; consider an enforced check |
| 7 | Installer unsigned; clean-computer install not tested; hosted CI not run | Yes, before distribution | IT/release |
| 8 | Manual accessibility (screen reader, 200–400% scaling, high contrast) not performed; automated "needs review" results: table header cells (customers, privacy register) and colour contrast (4 elements, purchasing journey) | Reviewer decision | Tester |
| 9 | Workload volumes and budgets are assumptions | Reviewer decision | Sales operations, IT |
| 10 | No correction for converted leads, no import batch reversal, no teams, notifications or pipeline export; Sales handoff is manual with no Sales module | Reviewer decision | Sales/product |
| 11 | Privacy gaps: retained history and other copies; restricted leads leave opportunity and activity text readable until minimised; manual re-entry is not screened; customers cannot be restricted; register replay covers CRM only | Reviewer decision | Privacy |

## 6. Review decisions

To be completed by the reviewers for the actual candidate and environment. A blank row is not approval.

| Review | Reviewer | Candidate revision reviewed | Decision (approve / reject / conditions) | Date |
| --- | --- | --- | --- | --- |
| Sales / product | | | Not reviewed | |
| Privacy / security | | | Not reviewed | |
| IT / release | | | Not reviewed | |

## Repeating the evidence

Development account with CREATE DATABASE and matching PostgreSQL dump/restore tools:

```powershell
npm run test:integration
npm run test:desktop
npm run test:recovery
npm run release:crm-rehearsal
npm run test:load:crm
```

Reports are written under ignored `.local/` (`crm-release/report.json`, `crm-load-report.json`, `accessibility/`) and are overwritten by later runs; attach reviewed copies to the release evidence. The rehearsal deletes its archives and register because their key is never saved.
