# CRM personal-data inventory and privacy handling

Reviewed 3 December 2026 against schema 25 source (CRM-13). **This is an engineering inventory for privacy review, not an approved record of processing.** No lawful basis, jurisdiction, communication rule or retention period has been approved ([CRM-01 open decisions](CRM01_SCOPE_DECISION_RECORD.md#recorded-decisions-2-december-2026)), so only synthetic data may be entered. The purposes below are proposed and need an owner's confirmation.

## Fields, purpose and access

| Records | Personal or potentially personal fields | Proposed purpose | Who can read in the application | Retention |
| --- | --- | --- | --- | --- |
| Contacts, addresses | Name, job title, work email and phone, address | Reach the people involved in a lead or party relationship | Representatives (contacts on own leads); managers and stewards (all) | Not approved; no automatic deletion |
| Customer/supplier links | Association of a person with an organisation | Know whom the contact represents | Stewards | Not approved |
| Leads | Prospect name (may be a person), business need, next action, status reason | Qualify a potential customer | Owner; managers | Not approved |
| Opportunities | Description, outcome note | Track a potential sale | Owner; managers | Not approved |
| Activities and notes | Subject, notes, completion or cancellation note | Plan and record follow-up | Assignee, linked-record owner; managers | Not approved |
| Duplicate reviews | Rationale, customer candidate | Avoid duplicate customers | Stewards; append-only | Not approved |
| Conversion requests | Proposed customer name, rationale, decision note | Approve a new customer | Requester (own lead context); holders of `customers.create` | Not approved; customer records are also financial identities |
| Sales handoffs | Frozen contact names and job titles, next action, notes, customer and owner | Pass a Won opportunity to a manual Sales process | Sender, opportunity owner, managers | Retained business record; not approved |
| Import staging | The rows of a pending CSV | Review before commit | The previewing steward | 30 minutes; emptied on commit, discard or expiry |
| Record history | Full earlier snapshots of the records above | Accountability | Same scope as the record; hidden while restricted | Immutable; not approved |
| Retry records (`erp_operations`) | Earlier write requests and responses, which can contain record content | Safe retry | Not browsable in the application | Not approved; only expired import previews are cleaned |
| Audit events | Actor, record ID, action, version; ticket references for privacy actions | Accountability | Holders of `audit.read` | Not approved |
| Privacy cases | Subject ID, request type, dates, ticket references | Handle requests | Administrators (`privacy.manage`) | Not approved |
| Pipeline report | Aggregates and staff emails; computed live | Planning | `crm.pipeline.read`, own scope | Not stored |
| Backups and privacy register | Backups hold all of the above; the register holds record IDs, case states and ticket references | Recovery | Operator and recovery custodians | Operator's schedule; not approved |

There is no CRM export file and no outbound integration, email or calendar sync, so the application has no automatic external recipient. **External and manual copies** that the application cannot find or change: CSV files prepared for import, access extracts copied from the screen, handoff information re-entered into another Sales process, screenshots, correspondence, identity evidence and case systems, backups and archived exports. The operator must list and handle these for each request.

## Handling a request

Administrators use **Operations & privacy → Privacy requests** ([steps](USER_GUIDE.md#privacy-requests)). This authority does not grant CRM workspace access.

- **Matching:** search by exact email, phone digits (7 or more), part of a name or a lead number. Results are suggestions, limited to 20; nothing is merged. For a disputed or shared match, resolve identity outside the ERP before choosing a record. The term and results are not stored; the ticket reference and match count are audited.
- **Access:** the extract contains the subject record, its history, and related addresses, links, leads, opportunities, activities, handoffs, reviews and conversion requests. Other people's contact records are not included, but linked text may describe them; review it. Free text elsewhere that mentions the person is not found automatically.
- **Correction:** use ordinary authorised editing (contacts; unconverted, undisqualified leads), then record the review. Converted leads, closed activities, append-only reviews, history and frozen handoffs have no correction function; record the decision externally.
- **Restriction:** enforced in the database. A restricted contact is inactive; its job title, email, phone and addresses are hidden and its record, links and lead membership cannot change. A lead with a restricted contact cannot be converted. A restricted lead hides its business need and next action and refuses edits, transfer, new or changed opportunities, activities, reviews, handoffs and conversion; open activities can still be cancelled and pending handoffs withdrawn. History snapshots are hidden. Imports refuse rows matching a restricted contact's email or phone, without saying why. Release leaves a contact inactive.
- **Hold:** a hold on any case for that subject blocks release and minimisation. Holds are per record: check related contacts and leads separately.
- **Minimisation (erasure cases):** replaces a contact's name, clears job title, email, phone and addresses; or replaces a lead's name and free text and that of its opportunities and activities. The record stays restricted permanently. Handle each person (contact) and lead as separate subjects.

## What remains after minimisation

Record history, retry records, audit events, duplicate-review rationales, conversion-request text, handoff payloads (hidden in the application for restricted subjects but still stored), customer and supplier records, financial history, backups and external copies. The case therefore closes as `APPLIED_WITH_RETENTION`. Typing the same person's details into a new record manually is **not** screened; after minimisation, imports cannot recognise the person either.

## Backups and restore

Decisions made after a backup are lost in a restore unless kept separately. After every CRM privacy action, and on the operator's schedule, export the register to protected storage apart from backups:

```powershell
npm run build:server
npm run ops:privacy-register -- export D:\ProtectedPrivacy\crm-register-<date>.json
```

On a restored database, before admitting users, point `DATABASE_URL` at it, run the replay as a dry run, check the counts, then apply:

```powershell
npm run ops:privacy-register -- replay D:\ProtectedPrivacy\crm-register-<date>.json
npm run ops:privacy-register -- replay D:\ProtectedPrivacy\crm-register-<date>.json --apply
```

Replay restores CRM case records and re-applies restrictions and minimisations. It never lifts a restriction that exists only in the restored copy (`restrictedOnlyInRestore`); review those. `absentSubjects` were created after the backup. It stops without changes if a case officer's account does not exist or the file is damaged; the checksum detects damage, not deliberate tampering. User, supplier and customer decisions are **not** in this register and still need manual replay.

## Decisions still needed

Lawful basis and purposes; jurisdiction and communication rules; retention periods, triggers and owners for every row above; treatment of history, retry records and handoff payloads; a suppression policy for manual re-entry; who may handle privacy requests and whether a second approver is required; register custody and frequency; and the privacy review of this inventory.
