# Suppliers, items and purchase requests

## Historical approval cycles

Supplier renewal follow-up is available in **Suppliers → Qualification status → Approved — expires within 30 days → Apply supplier filters** to existing master-history roles. The query selects current approved records whose validity end is between database current date and current date plus 30 inclusive. It runs before count/pagination and combines with search, contact completeness and active-only. Expired and non-approved records are excluded; no-record and rejected/pending queues remain separate. Refresh is required to reflect current dates/data. Qualification submission and independent review retain their existing eligibility effects, so renewal must account for the pending-review order gate. No schema change or automatic notification.

**Approver holding times** shares `requests.read.all` access. It orders retained submission, reassignment, handoff, approval, rejection and withdrawal history by request/version. An assignment-start event is paired with its next lifecycle event; completed intervals are selected by inclusive UTC end date and paged newest end first. Rows show the start snapshot's assigned-approver email, start/end timestamps, end event and elapsed hours rounded to two decimals. Open intervals are excluded and remain in the current workload view. Earlier approvers retain their own intervals after handoff; retries produce no extra histories. Elapsed time includes weekends and non-working time and is not an SLA assessment. No schema migration; deploy matching client/server.

**Purchase requests → Historical approval cycles** is paged and requires `requests.read.all`. It reads immutable purchase-request approval/rejection history using snapshotted submission/decision timestamps and final-approver email. Inclusive dates filter the decision timestamp in UTC; rows sort newest decision first with history ID as tie-breaker. Earlier rejected cycles remain after later revision/approval. Retry-safe decisions count once. Pending and withdrawn cycles without decisions are excluded. Elapsed hours cover the whole submission cycle including handoffs/weekends, rather than individual approver holding time. Matching client/server update only; no schema migration. Current workload reporting retains its latest-cycle definition.

## Activate the update

Stop the old desktop/server, back up the database using the approved procedure, then run from the project root:

```powershell
npm run db:migrate
npm start
```

Migration **4** adds supplier/item masters, request headers/lines, immutable history, procurement retry records and new role values. It preserves existing customers, users and MFA configuration. Update client and server together; the current server requires schema version 16 (see the [operations runbook](OPERATIONS_RUNBOOK.md)). See [orders and invoice workflows](TRADE_WORKFLOWS.md) for the implemented downstream processes. The code change alone does not migrate the main database.

## Roles

Provision users through **Account security and access**. Every account must complete MFA.

| Role | Purchasing access |
| --- | --- |
| `admin` | Maintain masters/history, create requests, read all requests. No approval permission. |
| `purchasing` | Maintain masters/history, create requests, read all requests. No approval permission. |
| `requester` | Read master selection data; create/revise/submit/read own requests and history. |
| `business_approver` | Create own requests; read own/assigned requests and decide assigned submissions from other users. |
| `auditor` | Read masters/history and all requests/history; no mutations. |
| `reader` / `identity_admin` | Existing customer/identity access; no purchasing access by default. |

Supplier contact email/phone are returned only to users with master-history access: administrator, purchasing and auditor. Requesters/approvers receive the supplier selection fields without contacts. Supplier bank details are not collected in this release.

When a master manager saves a supplier in the desktop, the client checks names ignoring case and repeated spaces, emails ignoring case, and phone digits ignoring formatting (at least seven digits), including inactive records and excluding the record being edited. It shows the count and up to 20 codes/names/statuses. The user corrects the details or records a 3–100-character **Duplicate review reference** and selects **Save with review reference**. Editing a checked field clears the reference. Direct API saves and JSON import commits use the same server check under a transaction lock; competing application saves are serialized. Identity edits and reactivation are reviewed, while an unrelated edit to an already duplicated supplier does not require another reference. A deliberate override retains the reference, matching codes and count in supplier history/audit. It is not a legal-identity check, fuzzy match, automatic merge or database constraint against privileged writes. Shared contacts can match. Use a review ticket, never bank or identity data, as the reference.

The supplier register's **Supplier contact completeness** filter finds records missing either email or phone, or missing both. Select **Apply supplier filters**; search, active-only selection and pagination still apply. Inactive suppliers are included unless **Active only** is selected. The filter requires `masters.history`; it checks for blank fields only, not whether contact details are valid or verified.

An administrator can create a service item with an active non-control expense account in **Items**. The item type is fixed after creation; service items cannot be created by import. Requests and orders snapshot the type and expense account, and order issuance checks that the master still matches the approved snapshot. Service acceptance and invoice posting use the workflow described in [trade workflows](TRADE_WORKFLOWS.md); Finance must review its expense-at-acceptance treatment before production use.

## Desktop walkthrough

The Purchasing **Overview** presents request counts, workflow shortcuts and links to master data. Select **Purchase requests** for the register. The **From request to payment** guide links to the order, receipt, supplier invoice and payment sections available to the signed-in role. On the register it is hidden while a request or draft is open; close the request or save/cancel the draft first. The links navigate only, without selecting a record or transferring unsaved data. Accounts that can read masters but not requests open Purchasing on Suppliers.

1. As administrator or purchasing user, open **Purchasing → Suppliers**. Create a supplier with a unique code and name, optional contact details and payment terms. Edit/deactivate it from the register. Codes remain fixed.
2. Open **Items** and create an item with code, name, unit and optional description. Items may be edited/deactivated; codes remain fixed.
3. Provision a separate active `business_approver`. Requester and approver must be different accounts.
4. Open **Purchase requests → New purchase request**. Enter title, justification, a three-letter currency code and item lines. Preferred supplier and needed-by date are optional. Search master data if the needed option is not in the first 20 matches.
5. Enter decimal quantities and estimated unit prices; select **Save draft** and review the server-calculated total.
6. Select an independent approver and **Submit for approval**. Submitted requests cannot be edited.
7. The assigned approver signs in, opens the request and reviews the saved version. Select **Approve request**, or enter a reason and **Reject request**.
8. The requester can revise a rejected request. Saving creates a new draft and clears the current assignment/decision from the live header; the earlier rejection remains in history. Select an approver and submit again.

Registers provide search, pagination and filters. Master records have a **History** action for authorised roles. Request details show the latest 200 history versions with expandable snapshots; the database retains all versions until an approved retention process is added.

The request overview counts all records visible under the same request scope as the register, independent of search and status filters. Status buttons apply that status while retaining the current search. **Assigned to me** filters to submitted requests currently assigned to the signed-in approver; status buttons clear that filter. Refresh updates the counts and register, and no notification is sent.

The assigned queue is ordered by submission time, oldest first, with a stable record identifier as a tie-breaker. Reassignment keeps the original submission time. Other request-register views retain their newest-created-first ordering; neither view automatically refreshes or escalates requests.

For submitted rows, **Pending with** identifies the current approver and **Submitted** displays the server submission timestamp in the desktop's local time. Reassignment leaves the original submission time intact; withdrawal clears it and resubmission sets a new one. These columns do not change the request scope, create an SLA or send notifications.

**Pending for** displays elapsed days and hours from submission based on the desktop clock at render time. Refresh to update it; a future or invalid timestamp shows **Check clock**. It is not a business-hours SLA, automatic escalation or reminder.

**Pending for at least** filters submitted requests at 24 hours, 72 hours or seven days using server elapsed time since submission. Search, status, assigned-to-me and existing permissions still apply, while overview counts remain unfiltered. Reassignment retains the submission time; withdrawal and resubmission restart it. This does not create an SLA, send reminders or escalate requests.

**Current assignment for at least** separately filters by the latest recorded submission, reassignment or approval handoff for the current approver. The register shows **Assigned since** in local time; missing or inconsistent history displays **Unknown** and cannot satisfy an assignment-age filter. Filters combine and server elapsed time includes weekends. This is not an SLA, automatic escalation or notification. Update the server and desktop together; no migration is required.

Administrators, purchasing users and auditors can load the **Approval workload** table below the request register. It groups current pending requests by assigned approver and reports 24/72-hour ageing, oldest submission, past-30-day decisions and average elapsed decision hours. It is paged, refreshed manually, and includes inactive approvers with relevant requests. The calculation uses each request's latest submission cycle only; older withdrawn/revised cycles are excluded and all handoff time is attributed to the final approver. It is not an SLA or a per-approver hold-time measure. The endpoint requires `requests.read.all` and accepts `page` only.

**Purchase request approval authority** is an optional administrator-managed INR limit per business approver, disabled when first introduced; schema 22 preserves existing settings and limits. An administrator proposes a limit, limit removal or mode change with a reason. A different administrator approves or rejects it with a reason; the proposer may cancel with a reason. One pending proposal is allowed at a time. Only approval changes the policy and increments its version. Proposals, terminal decisions and audit records are retained. Existing limits stay effective while review is pending. Two active administrators are needed for policy changes; there are no automatic notifications. When enabled, submission, reassignment, handoff, recovery and approval recheck the active independent approver against the request's exact pre-tax estimated INR total; an absent limit fails closed. Non-INR requests cannot be submitted or approved. Existing pending requests are checked when approved under current settings; rejection remains possible. A requester can either choose manually or explicitly select **Assign eligible approver and submit**. With enforcement enabled, the server selects the active independent business approver with the lowest sufficient INR limit, then email and ID as tie-breaks. It locks the policy and selected account while checking sources and submitting, and records the policy version and selection method in request history. No match, disabled enforcement or non-INR currency leaves the draft unchanged. It does not consider department, category, workload, leave or request splitting, and does not enforce PO, commercial-change or payment authority. The policy is based on the organisation's documented limits, not hard-coded thresholds. Back up and rehearse schema 22 and deploy matching client/server. See [procurement authority guidance](https://ics.crs.org/sites/default/files/SolutionPackages/how-toguide_fin_procurement_general_en.pdf) for the need to define thresholds and segregate duties.

A business approver can record non-overlapping absence periods of up to 90 days under **My approver availability**; end time must be future. Desktop input is local time, stored as an instant. The exact interval is inclusive at the start and exclusive at the end, evaluated by the server clock. Cancellation is immediate and retained; the user sees up to 100 records, with current and upcoming periods first. At most 100 current or upcoming periods may be active. New manual or automatic assignments, reassignment, handoff and recovery targets exclude an active absence. Purchasing may explicitly recover an existing assignment during a recorded absence; existing assignments are not moved and can still be decided by their current approver. This does not delegate authority, notify users, consult external calendars or apply to payments/invoice exceptions. Assignment eligibility is rechecked in the write transaction. Back up and rehearse schema 23 and deploy matching desktop/server. [SAP distinguishes delegation from reassignment](https://help.sap.com/docs/ARIBA_PROCUREMENT/095db213a1b34a17b7acc7d625c6e337/08d3fd3aa3084a75ac58140edfe7f691.html); this is recorded unavailability plus explicit reassignment, not impersonation.

The currently assigned approver may hand off a submitted decision to another active approver who is independent of the requester. Select **Handoff approver**, enter a **Handoff reason**, then **Hand off request**. The assignment changes permanently, with history and version checks; the original submission time remains. Select **Refresh handoff approvers** to reload eligible approvers. The prior approver loses assigned access unless otherwise authorised. This is not timed delegation, automatic routing or escalation.

Purchasing can record manually received supplier quotations against an approved request, with a reference, optional validity date and a unit price for every request line. Exact totals use snapshotted approved quantities and the request currency. Supplier/reference pairs are unique ignoring case and whitespace. Quotes and their lines cannot be edited; enter a new reference for a correction. The latest 100 appear in the approved request detail for purchasing, administrators and auditors. Quotes past their validity date are marked expired using the database server's current date; validity is inclusive of the stated date. No external request is sent. Orders use approved request prices; an optional quote link requires equal prices. There is no split quote award, partial quote or RFQ.

Before an order exists, purchasing can **Recommend** an unexpired, unwithdrawn quote from an active supplier with a reason. The latest 100 append-only recommendation events show their actor, time and current quote/supplier eligibility. They are non-binding: repeated recommendations do not award a contract, select a PO supplier, change approved prices or quantities, or create an order. Administrators and auditors can read the history; purchasing records it. Recommendation remains available only before the first order for that request. Back up and migrate to schema 17 before deploying the current desktop and server versions.

When issuing an order, purchasing can optionally link a quote for the approved request. The quote must still be unexpired, unwithdrawn and from the selected active supplier; all quoted quantities and prices must equal the approved request. The link is retained on the order. Purchasing can allocate approved line quantities across several orders; initially issued unit prices use approved request prices; a separate independently approved commercial change can issue a linked replacement at revised prices for unreceived quantities. Cancelled orders continue to consume allocations until an independent business approver approves release of their unaccepted quantities; accepted quantities remain allocated. Unlinked orders remain supported. Quote repricing approval and automatic supplier transmission remain unsupported.

Purchasing can permanently withdraw an incorrect or obsolete quotation with a reason. The original quote, lines and withdrawal record are immutable and remain visible; the server commits withdrawal and audit in one transaction, serializes competing attempts and supports idempotent retries. It does not change a purchase order. Administrators and auditors may read but cannot perform withdrawal. Supplier privacy access extracts include the withdrawal reason and actor; quotation line detail still needs separate review.

## States and controls

```mermaid
stateDiagram-v2
  [*] --> DRAFT: Create
  DRAFT --> DRAFT: Requester edits
  DRAFT --> SUBMITTED: Assign independent approver and submit
  SUBMITTED --> SUBMITTED: Requester reassigns approver
  SUBMITTED --> DRAFT: Requester withdraws
  SUBMITTED --> APPROVED: Assigned approver approves
  SUBMITTED --> REJECTED: Assigned approver rejects with reason
  REJECTED --> DRAFT: Requester revises
```

Only the requester may edit/submit their own draft or revise a rejected request. Approved records have no edit/reopen action. Self-assignment and self-approval/rejection are refused, including for an approver's own requests. The server checks action permissions, record scope, state and expected version.

Requesters/approvers can read their own or currently assigned records. Administrator, purchasing and auditor have explicit broader read access. Submission requires active masters whose versions still match the draft; revise/save after a master change to capture current details. Approval uses the submitted snapshots and verifies referenced masters remain active. Later name/unit changes do not rewrite a submission; rejection remains possible for inactive references.

A disabled/demoted approver cannot decide requests. The requester can reassign a submitted request to a different active independent approver, or withdraw it to draft and resubmit it. Both actions preserve history. Delegation and threshold policies remain future work.

## Validation and exact arithmetic

- Codes contain 1–32 letters/numbers/hyphens/underscores, normalised to uppercase. Names are limited to 160 characters. Supplier contacts are validated; terms are whole days from 0–365. Item units have up to 16 supported letters/numbers/punctuation. Unknown input fields are rejected.
- A request contains 1–100 unique item lines. Quantity is a positive decimal string with at most nine whole digits and six decimal places. Estimated unit price is a nonnegative decimal string with at most ten whole digits and four decimal places. Use a decimal point and a leading zero (`0.5`).
- Totals use PostgreSQL exact numeric arithmetic and are returned as decimal strings, without binary floating-point calculation. Currency is explicitly entered as three letters; no country pack or currency conversion is implied.
- These are pre-tax estimates and create no stock or ledger entries. Downstream [orders, receiving, tax and invoice posting](TRADE_WORKFLOWS.md) are implemented as separate workflows; budget checks remain future work.

## History, concurrency and retries

Each successful creation, edit, submission, revision or decision increments the version and commits a full history snapshot, audit event and retry result in one transaction. A failure rolls back the event. History rejects ordinary modification/deletion, but database owners can bypass triggers; use appropriate production privileges.

Mutations require expected versions where applicable. The server locks records and related references. Stale edits or competing decisions return `409`; refresh and review the current version before deliberately making a new change. Submission also checks the draft's recorded master versions.

Every procurement mutation requires a UUID `Idempotency-Key`, bound to actor, operation/target and validated payload. Concurrent/later retries return the original successful response without another history entry. Reuse for different data or a different procurement operation returns `409`. Failed transactions do not consume a key. Successful retry records are retained indefinitely until an approved retention/reconciliation process is defined.

The desktop retains a key for an unchanged pending action while the purchasing workspace stays open. After an uncertain save, check the register or retry unchanged. Pending keys are not persisted across reload, workspace closure or sign-out; do not assume a lost response means the write failed. Refresh after a successful retry to see any later versions.

## API

All routes are under `/api/v1/procurement`, require a fully authenticated MFA session and enforce permissions/scope.

| Route | Purpose |
| --- | --- |
| `GET /suppliers`, `GET /items` | Master registers with `page`, `search`, `activeOnly`. |
| `POST /suppliers`, `POST /items` | Create with retry protection. |
| `PATCH /suppliers/:id`, `PATCH /items/:id` | Versioned edit/active-state change; codes immutable. |
| `GET /approvers` | Active business approvers excluding the requester. |
| `GET /requests`, `GET /requests/:id` | Scoped register/detail; register supports `page`, `search`, `status`, `pendingHours` (0, 24, 72 or 168) and `assignedOnly=true` for the caller's submitted approvals. |
| `GET /request-overview` | Permission-scoped status counts and submitted requests assigned to the caller. |
| `GET /approval-workload` | Cross-user approval workload for `requests.read.all`, with optional `page`. |
| `GET /requests/:id/quotes`, `POST /quotes` | Restricted quote comparison; purchasing records a complete quotation for an approved request with an idempotency key. |
| `POST /quotes/:id/withdraw` | Purchasing records an irreversible reasoned withdrawal with an idempotency key. |
| `POST /requests` | Create draft and validated lines. |
| `PATCH /requests/:id` | Revise own draft/rejected request with expected version. |
| `POST /requests/:id/submit` | Expected version and independent `approverId`. |
| `POST /requests/:id/withdraw` | Requester returns a submitted request to draft with its expected version. |
| `POST /requests/:id/reassign` | Requester assigns a different active independent approver with the expected version. |
| `POST /requests/:id/decide` | Expected version, decision and rejection reason where required. |
| `GET /history/:kind/:id` | Authorised supplier/item/request history. |

Contracts and validation are in `packages/contracts/src/procurement.ts`. Record IDs are UUIDs. Display numbers are sequence-generated `PR-...` values and may have gaps after rollback.

## Verification

`npm run test:integration` covers validation/redaction, scopes, competing changes, duplicate retries, self-approval restrictions, both decisions, revision, exact totals, stale/inactive references and rollback on history failure. `npm run test:desktop` exercises masters and independent rejection → revision → approval across actual Electron clients. Tests use disposable databases; see [test prerequisites](AUTHENTICATION.md#verification).

## Planned Supply Chain module

Procurement is the implemented buying foundation of the proposed [Supply Chain area](ERP_MODULE_ROADMAP.md). Manual quotation capture and comparison are now available; MOD-SCM-01 still needs reviewed replenishment suggestions, RFQs, quote award and controlled sourcing. MOD-SCM-02 adds supplier returns, quality/quarantine and independent count adjustment. Suggestions and quote comparisons do not create ledger entries or automatically place orders.

Current requests still follow the existing fixed approval rule. Schema 17 supports multiple order awards from one approved request with immutable request-line links and quantities capped by approval; cancelling an order does not automatically release its allocation; Purchasing may propose and an independent approver may release unaccepted quantities. Combining demand from multiple requests remains unsupported. Supplier returns require Finance credit/refund and valuation rules before implementation. Sales reservations/dispatch form a joint Sales/warehouse increment; manufacturing/MRP and provider logistics remain separately scoped. Update current user steps, labels, access and import templates when each increment is actually delivered.

Supplier qualification (schema 15): Purchasing or administrators open **Qualification** on a supplier row to enter registration and evidence references plus an expiry date. A different administrator approves or rejects with a note. The panel obtains supplier identity/contact and qualification in a single consistent server read. Reload clears unsaved fields and refreshes that snapshot; switching or closing also clears draft entries. The register reloads after submission or decision. While a submission is pending, changes to name, contact email or phone are refused. An independent administrator must reject it before correction and resubmission. Review submissions already pending at upgrade against the current name; the lock does not prove earlier evidence was associated with it. A name, contact email or phone change after approval returns the qualification to pending review, preserving old references and approval history; the reviewer must check the evidence against the current supplier and independently check changed contacts through an already trusted channel. New orders are blocked until independent approval. If the retained qualification is expired, submit fresh references and validity first. Previous name changes are not retroactively detected. The reviewer must still be an active administrator when the decision is written. The server checks expiry at submission and approval using the database server current date, inclusive of the validity end date. Approval also requires an active supplier; rejection is permitted while inactive. An expired pending submission may be replaced with fresh references and a current expiry; the new version requires independent review and the earlier submission remains in history. A current pending submission cannot be replaced. The supplier register shows current qualification state and expiry. Users with master-history access can filter the full permitted supplier register by qualification state, including not-recorded, pending, rejected and expired; filters combine with search, active-only and contact completeness. These are reference metadata only; no documents or bank details are stored. Once a qualification record exists, a new purchase order requires approved, unexpired qualification. The server-only REQUIRE_SUPPLIER_QUALIFICATION setting defaults to false, allowing suppliers without a record. Setting it to true requires approved, unexpired qualification for every new order; missing records are refused. Restart the API to apply a changed setting. Existing orders, receipts, invoices and payments are unaffected by later expiry. Upgrade client/server and migrate after backup.

Purchasing can recover a submitted request when its assigned approver is inactive, lacks request-decision permission or is in a recorded absence, even if the requester is unavailable. The recovery requires a reason, current version and a different active approver independent of requester; server checks eligibility at commit. History records the reason and prior assignee as a reassignment, preserving the original submission time and holding-time reporting. No approval or notification occurs. Follow the organisation's delegated authority policy; active eligible approvers outside a recorded absence still require the requester reassignment or approver handoff path. Matching client and server are required; no migration beyond schema 17.

**Supplier activity review:** The supplier register can load recorded open issued orders and damaged-delivery claims. Users with payable, accounting and payment read permissions also see posted outstanding invoice totals and submitted/approved unexecuted payment counts; other roles see no financial aggregates. Refresh to review current data before a status change. This is advisory only; it does not enforce offboarding, notify suppliers, verify delivery or settle balances. Update client/server together; no additional migration.

**Supplier deactivation control:** An active supplier can be deactivated by a master-data manager only with a reason and explicit activity/Finance review attestation. The server stores both in supplier history and records the deactivation in audit; retries and version checks remain in force. The review is an attestation and does not prove obligations were resolved or independently approved. Existing transactions remain governed by their existing controls; privacy restrictions remain separate. Use matching desktop/server versions; no new migration.

**Manual request escalation:** Purchasing can explicitly reassign a submitted request after a reviewed delay, with a reason and policy-review confirmation. The requester, current assignee and escalation actor cannot be the replacement; the actor must be independent of the requester and assignee. The replacement must be active, eligible, outside a recorded absence and within any enabled authority limit. The original submission time remains unchanged; a reassignment snapshot and escalation audit record retain the prior assignee, actor and reason. Approval remains a separate decision. This does not detect SLA breaches, notify anyone, or verify the attested review. Use matching desktop/server versions; no migration.

The request register and active request appear before expandable approver availability, authority settings, historical reports and workload sections. Expand the relevant heading to access its existing controls. This changes presentation only; the existing role and authority checks remain.

The **My approval work** overview refreshes on opening, every 60 seconds while visible, on return to visibility, and manually. Failed groups are shown as unavailable. This is a live on-screen aid, not guaranteed notification, delivery or escalation; a hidden or closed window does not run visible-page polling.

Purchasing overview work-queue register links open the assigned-request, pending-order-proposal, assigned-exception and pending-payment filters, subject to the signed-in role. Delivery attention links open overdue-promise or 30-day-outstanding order filters. These are live queries on navigation, not notifications or automatic escalation. The destination remains permission scoped; counts can change before it loads. Update desktop; no migration.

Supplier data follow-up on the purchasing overview shows separately queried permission-scoped counts for not-recorded, pending, expired and 30-day-expiring qualifications and missing contacts. Counts include inactive suppliers, overlap and may fail independently. Review buttons open page one of the matching server-filtered supplier register; refresh counts and records as needed. No external verification, automated reminders, schema migration or new permissions are added.

Supplier duplicate review also compares printable ASCII names after removing punctuation and spaces, requiring at least four letters or digits. Matches state whether the reason was name, normalized name, email or phone without exposing contact values. The same bounded rule is used for import preview (including within-batch matches), and transaction-time create/update/import review with an audited reference. This can flag distinct entities and misses transliterations, non-ASCII punctuation and spelling variations; it does not verify legal identity. Historical supplier data is not automatically rescanned. Matching desktop/server required; no migration.

Purchasing and administrators can use Review duplicates on an existing supplier row without editing it. The desktop reads current supplier details and then calls the permission-checked duplicate query, excluding the source record. Results are capped to 20 candidates with a total and include inactive matches and reasons. Refresh performs both reads again; concurrent edits between the two reads can change the outcome. It does not scan the full register automatically, verify identity, merge records or save a review decision. A compatible server and desktop are required; no migration.

Qualification review provides a permission-scoped history endpoint and a desktop disclosure to load the newest 200 immutable qualification events, with a truncation warning. The supplier master history can be loaded alongside it; it is a separate read and is limited to 200 events. History is a snapshot, can include sensitive references, notes and contact data, and does not prove evidence was independently verified. Reload after changes. Update desktop/server together; no migration.
