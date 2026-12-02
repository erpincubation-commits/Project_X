# CRM-01: CRM scope and shared-party decision record

**Prepared:** 20 November 2026  
**Status:** Approved for development of the first CRM increment on 2 December 2026 by a single approver holding all reviewer roles (see the register). Approval covers the decisions in [Recorded decisions](#recorded-decisions-2-december-2026); items listed there as open still block the stories that depend on them. This is not a release, deployment or production-data approval.  
**Baseline:** Reviewed against source application 0.2.0 / schema 16 (commit a034821); deployed versions and data are unverified.  
**Trace:** [CRM-01](CRM_EPIC_AND_USER_STORIES.md#crm-01--approve-crm-scope-and-shared-party-rules), [CF-17](CORE_FINANCE_EPIC_AND_STORIES.md#cf-17--design-shared-parties-and-access), [MOD-PLT-01 and MOD-CRM-01](ERP_MODULE_ROADMAP.md#5-candidate-backlog-and-acceptance), [FR-CRM-01/02](SMB_ERP_DESKTOP_PRD.md).

This record translates repository requirements into a decision set and synthetic review cases. The sections after the register keep the original proposals; [Recorded decisions](#recorded-decisions-2-december-2026) states what was approved, which engineering defaults were adopted and what remains open. The record is not evidence of a lawful basis, a deployment or acceptance. Unresolved decisions block the relevant implementation and release rather than being silently adopted. Existing user instructions are in the [user guide](USER_GUIDE.md).

## Review and decision register

Record each person's name, decision, date, reviewed revision and evidence before describing this record as reviewed; record disagreements and their resolution rather than overwriting them. On 2 December 2026 one person, the repository owner, took every role. Because no reviewer was independent, separation-of-duties assurance for this record is limited. Before release (CRM-14), reconsider independent privacy/security and Finance review.

| Required reviewer | Review responsibility | Person / decision / evidence |
| --- | --- | --- |
| Product owner | Candidate scope, boundaries, priorities and unresolved trade-offs | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |
| Sales operations owner | Qualification, owners, stages, reasons, activities and handoff | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |
| Customer-data owner / steward | Identity, required fields, duplicates, conversion and data quality | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |
| Privacy and security lead | Purpose, lawful basis, retention, access, threat and privacy review | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |
| IT / release owner | Compatibility, migration, operations, backup and recovery | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |
| Engineering lead | Contracts, invariants, concurrency and implementation feasibility | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |
| Finance owner | Existing customer/supplier references, financial history and boundaries | parithossh-tech (repository owner); approved for increment 1 with the open items listed below; 2 Dec 2026; revision a034821 |

| Decision | Candidate for review | Owner and outstanding decision |
| --- | --- | --- |
| Use cases | Capture and qualify leads; maintain contacts and links; manage opportunities and follow-ups; manually review duplicates; link or create a customer; pending/manual Sales handoff; scoped pipeline and privacy workflows. | Product and Sales: select/defer each item and its release boundary. |
| Shared identity | Retain current customer and supplier records and their financial references; explicit reviewed relationships, no automatic merge. | Customer-data, Finance and engineering: approve CF-17 identity and link contract, including any shared-party representation. |
| Data and communications | Collect only fields needed for a documented business purpose. Source is descriptive and does not itself authorise contact. | Privacy and Sales: select each purpose, applicable lawful basis and communication rules for the actual jurisdiction; no basis, consent or contact permission is assumed here. |
| Retention | Apply approved schedules and holds across records, histories, exports and backups; replay restrictions after restore. | Privacy, Finance and IT: select periods, triggers, owners, holds, deletion/minimisation and restore handling for every data class. No duration has been approved. |
| Roles, transitions and release | Use the proposed matrices and cases below as review material. | Product, Sales, customer-data, security and IT: resolve the open questions and record approvals against a versioned candidate. |

## Recorded decisions (2 December 2026)

**Approved:**

- **Scope:** Candidate stories CRM-02 to CRM-11, CRM-13 and CRM-14. CRM-12 import is not selected. The first build increment is CRM-02 (access), CRM-03 (contacts and addresses) and CRM-04 (lead capture and qualification).
- **Shared identity:** As proposed. Explicit, reviewed links only; no automatic merge; existing customer codes, supplier IDs and financial references are unchanged.
- **Access model:** New, distinct CRM roles and permissions. Existing roles, including admin and auditor, receive no CRM access by upgrade; accounts are given CRM access only by an identity administrator assigning a new role.
- **Lead requires a contact:** Every lead has at least one associated contact from creation, and its last contact cannot be removed.
- **Reopening:** A sales manager may reopen a Disqualified lead (to New) or a Won/Lost opportunity (to Open), with a reason. Treatment of an existing Sales handoff on reopening is still open (CRM-10).
- **Lists:** The candidate win/loss reasons, activity types/states and source values in this record are the initial lists.

**Engineering defaults adopted for increment 1** (the approver may change them; each change needs a recorded revision):

- **Roles:** `sales_representative` (own records), `sales_manager` (all CRM leads and contacts; a single organisation-wide team until team boundaries are designed) and `customer_data_steward` (contacts, and links to customers/suppliers). An account still holds one role.
- **Contact visibility:** A representative sees contacts linked to leads they own. Managers and stewards see all CRM contacts. Only stewards link contacts to customers or suppliers.
- **Qualification checklist:** Owner confirms identity, records a business need and has a next action.
- **Ownership at creation:** A representative creates leads owned by themself; a manager may choose any active eligible owner.
- **Transfer (CRM-05):** Only a manager (the `crm.leads.assign` permission) transfers a lead, to a different active sales representative or manager, with a required reason recorded in history. The previous owner loses access immediately. Leads whose owner is inactive or ineligible stay visible to managers, flagged, via a "needs a new owner" filter. Opportunities and activities do not exist yet, so transfer moves only the lead; CRM-07/08 must define how those follow a transfer. No notifications are sent until an in-app notification policy is selected.
- **Hidden records:** A record outside the caller's scope returns "not found", and the denial is audited without record contents.

- **Duplicate review (CRM-06), defaults adopted for increment 1:** Candidates are existing customers only, matched on (a) the lead name normalised (lower case, company-form words such as Ltd/Inc removed, punctuation ignored) as an exact or contained name, and (b) a lead contact's email or digits-only phone (7+ digits) also held by a contact linked to that customer. At most 10 candidates, deterministically ordered. Only a customer-data steward reviews, deciding link-existing, create-new or escalate with a rationale, recorded append-only. A review is current only while the lead's matching inputs and every candidate are unchanged; otherwise a fresh review is required. An escalation must be decided by a different steward. Reviews do not link, merge or convert anything. Customers have no privacy-restriction mechanism today, so "restricted candidates" cannot occur; escalation is the safe path until one exists. Matching does not normalise country codes or accents.

- **Opportunities (CRM-07), defaults adopted for increment 1:** Estimated value is optional, in INR (the books' only currency), up to 12 digits and 2 decimals, and is a forecast, never revenue. An opportunity links to exactly one Qualified lead or one existing customer; a lead or customer may have many. Customer-linked opportunities and choosing another owner are manager-only. Stages are Open, Won and Lost with the record's candidate reasons (Other needs an explanation); a manager may reopen Won/Lost with a reason; there is no cancellation state. Editing is allowed only while Open. The expected close date cannot be in the past at creation (database date; the business timezone remains open). **Lead interaction:** transferring a lead also moves its Open opportunities held by the previous owner (Won/Lost and others' stay), and a lead with an Open opportunity cannot be disqualified. Managers can also transfer a single Open opportunity. No stage change creates a quotation, order, invoice, journal or stock movement.

- **Activities (CRM-08), defaults adopted for increment 1:** Types are Task, Call, Meeting and Interaction note; states Open, Completed (optional note) and Cancelled (reason required); each has a subject, a calendar due date and brief notes. An activity links to exactly one lead (New or Qualified) or Open opportunity. **Business timezone:** server setting `BUSINESS_TIMEZONE`, default `Asia/Kolkata`; overdue means Open and due before today's date in that zone. Visibility: the assignee, the owner of the linked record, and managers; changes: the assignee or a manager; reassignment and choosing another assignee: managers. Transfer policy (closes the CRM-05 open item): a lead transfer moves its Open opportunities and the Open activities on the lead and those opportunities that the previous owner held; a single opportunity transfer moves that opportunity's Open activities; closed activities and other people's activities stay. Closing an opportunity or disqualifying a lead does not cancel its activities. Notifications and reminders are not provided; no email or calendar integration.

- **Conversion (CRM-09), defaults adopted for increment 1:** Only a Qualified lead with an active sales owner and a *current* steward duplicate review can convert, and the path must match the review's decision: a LINK_EXISTING review allows linking only the confirmed customer; a CREATE_NEW review allows creating a new customer only. Separate grants: `crm.leads.convert` (representatives and managers), `crm.leads.link_customer` (managers) and the existing `customers.create` (administrators). A user who can convert but not create customers submits a new-customer request; a holder of `customers.create`, who cannot be the requester, approves (creating the customer and converting the lead atomically, using their own authority) or rejects with a reason. A newer request supersedes an older one, and a request is void if the lead changes. Customers are not privacy-restrictable today, so no restricted customer can be selected. Converted is terminal; correction policy is open. The lead's contacts are not auto-linked to the customer. Conversion creates no quotation, order, invoice, journal or stock movement.

- **Sales handoff (CRM-10), defaults adopted for increment 1:** Eligible: a Won opportunity whose customer is resolved (linked directly, or via a Converted lead); one active (Pending or Acknowledged) handoff per opportunity. Sender: the opportunity owner or a manager, with the opportunity's version checked. The frozen payload holds source identifiers (opportunity, lead, customer code), customer code and name, opportunity description, expected close date, INR estimate, outcome reason, owner, the lead's active contacts by name and job title only (no email, phone or address), and a sender-entered next action. Because no Sales module exists, the receiver is the label "Sales (manual handoff)" and acknowledgement is by a manager other than the sender; a Pending handoff can be withdrawn by its sender or a manager, an Acknowledged one cannot. A Won opportunity with an active handoff cannot be reopened. Handoffs are visible to the sender, the opportunity owner and managers. Customer name is included in the payload for the opportunity's own staff even though representatives lack customer-register access. Nothing is sent to another system; MOD-SLS-01 must approve any integration contract.

- **Pipeline report (CRM-11), defaults adopted for increment 1:** Dates and "today" use `BUSINESS_TIMEZONE`; the period (default: the current month, at most 366 days) applies to closing dates (Won/Lost, completed/cancelled work) and to lead creation dates, while open items are as of the report time. The report is computed live in one repeatable-read snapshot and shows its time (no stored or cached figures). Value: INR estimates summed only over opportunities that carry one, with the covered count shown; never revenue. Win rate = Won ÷ (Won + Lost closed in the period) by count; lead conversion rate = Converted ÷ leads created in the period, by current status; open past expected close = Open with an expected close date before today; activity overdue = Open and due before today; upcoming = Open and due today or later. Included: all statuses shown separately; reopening moves an opportunity out of won/lost (closing time is recorded when closed). Scope: each metric is computed only over records the caller can already read (representatives: own; managers: all), so aggregates, owner and assignee breakdowns disclose nothing a drill-through list would not; there is no minimum-group suppression because of that. Drill-through lists use the same definitions and their totals equal the figures. No export is provided (an export would need its own grant). No weighting of values by stage or probability. Large-data responsiveness has not been measured against an agreed workload.

**Still open, and what each blocks:**

- **Lawful basis, jurisdiction and communication rules:** Development and tests use synthetic data only. Collecting real personal data is blocked until these are recorded (CRM-14 gate).
- **Retention periods, triggers and holds:** Blocks CRM-13 and release.
- **Team boundaries and manager coverage:** Blocks team-scoped access beyond the single organisation-wide team.
- **Activity refinements** (type and state changes, reminders and the in-app notification policy, notes restrictions, per-user timezones): defaults above stand until changed.
- **Opportunity refinements** (forecast definitions, foreign currency, business timezone, cancellation, win/loss taxonomy changes): defaults above stand until changed.
- **Duplicate matching refinements** (thresholds, extra fields, country-code and accent handling, restricted-candidate handling): defaults above stand until changed.
- **Report refinements** (forecast weighting and categories, targets, exports, per-team scopes once teams exist, an agreed workload and responsiveness target): defaults above stand until changed.
- **Handoff refinements** (a named Sales recipient or team, acknowledgement authority, retry rules for re-sending after changes, treatment on reopening, an integration contract with MOD-SLS-01): defaults above stand until changed.
- **Conversion refinements** (customer-create authority beyond `customers.create`, correction of a Converted lead, contact-to-customer linking on conversion, restricted-customer handling): defaults above stand until changed.

## Candidate scope, data and ownership

Candidate release scope is CRM-02–11, CRM-13 and CRM-14 in the [story map](CRM_EPIC_AND_USER_STORIES.md#story-map-and-dependencies), subject to the decisions and dependencies here; CRM-01 is the prerequisite decision work. CRM-12 contact/lead import is **undecided**, not implicitly selected. Selection, scheduling and delivery are open. Out of scope: email/calendar sync, telephony, automated or bulk outreach, external lead capture, mobile/offline operation, campaigns, support, attachments and automatic party merges. A manually recorded activity does not send a message. Quotations, orders, stock, invoices, collections and credit decisions belong to separate Sales/Finance scope; direct existing service invoicing remains available under current permissions.

Proposed domain authority: Platform owns authentication, access and audit controls; customer-data stewardship governs customer identity and approved links; Supply Chain owns supplier masters; CRM owns its leads, opportunities, activities and their links; Finance owns financial records, credit and settlement. Exact authority for shared contacts/addresses, corrections and relationship disputes is **open**. These are business responsibilities, not current system grants.

| Record | Candidate required data at creation / transition | Optional or conditional data and open decisions |
| --- | --- | --- |
| Customer | Existing customer code and name, using current code validation; an authorised creator is required. | No CRM-derived customer field is approved. Authority and any additional minimum data for new-customer conversion are open. |
| Contact / address | Contact: display name and at least one approved, authorised association to a lead, customer or supplier; address: structured value and its permitted association. | Email, phone, title and address components only where purpose and access are approved. Country-specific fields, validation, standalone contacts and shared ownership remain open. Do not require email as identity proof. |
| Lead | Prospect display name, eligible assigned owner and next action; state defaults to New. | Organisation/person distinction, contact details and source are optional candidates; next-action format and whether a lead needs an associated contact are open. Qualification requires the criteria below. |
| Opportunity | Eligible lead or authorised customer link, owner, description and expected close date; stage defaults to Open. | Estimated value is optional; currency/precision, forecast definitions and lead/customer cardinality are open. Value is not revenue. |
| Activity | Authorised lead/opportunity link, eligible assignee, type, due date and state; minimal notes only as needed. | Completion/cancellation reason and business timezone are open. No provider integration. |
| Audit and decisions | Actor, time, prior/new state, record reference and version; reason where a proposed rule requires it. | Event contents, redaction and retention require security/privacy review. All records need stable identifiers and access-scoped history. |

Required fields here are proposed minimums, not approval to collect personal data. Before collection, privacy must document purposes, legal basis, retention/holds, access, discovery, correction, minimisation and backup/export treatment for contacts, addresses, leads, opportunities, activities and audit data. Unnecessary sensitive data and credentials must not be entered in notes or examples.

## Existing identities and proposed relationships

The source defines `erp_customers.code` as the customer primary key (uppercase letters/numbers, hyphen or underscore, maximum 32 characters) and customer name; AR invoices and collections reference that code. Suppliers have a UUID primary key and unique code; purchasing and AP records reference the UUID and some documents snapshot supplier code/name. Items have their own UUID and unique code and are not parties. See [customer and supplier schema](../apps/server/src/database/migrate.ts) and [trade schema](../apps/server/src/database/trade-migration.ts). These are source observations, not a claim about a live database. The repository's CF-17 and MOD-PLT-01 describe required design work; they do not record an approved shared-party model.

```mermaid
erDiagram
    CUSTOMER ||--o{ AR_INVOICE : "existing code reference"
    CUSTOMER ||--o{ COLLECTION : "existing code reference"
    SUPPLIER ||--o{ AP_INVOICE : "existing UUID reference"
    SUPPLIER ||--o{ PURCHASE_ORDER : "existing UUID and snapshots"
    CONTACT }o--o{ CUSTOMER : "proposed explicit link"
    CONTACT }o--o{ SUPPLIER : "proposed explicit link"
    LEAD }o--o| CUSTOMER : "proposed conversion association"
    LEAD ||--o{ OPPORTUNITY : "proposed; cardinality open"
    CUSTOMER o|--o{ OPPORTUNITY : "proposed direct link"
    LEAD ||--o{ ACTIVITY : "proposed"
    OPPORTUNITY ||--o{ ACTIVITY : "proposed"
```

Diagram links are conceptual, not schema or a claim that contacts identify a legal entity. A contact may relate to multiple organisations; supplier and customer records may represent the same organisation only through an explicitly authorised, reviewed link. A lead can have at most one durable customer association after conversion; a customer can be associated with multiple leads. Contact/lead and address relationships and opportunity cardinality need further design. No automatic identity merge, deletion or rewriting of financial history is authorised, including on matching email, phone, name or code.

For duplicate review, propose bounded, explainable matching on permitted normalised names and approved contact fields. An authorised steward reviews visible candidates and chooses link existing, create new with recorded rationale, or escalate. Hidden candidates must not leak identifiers, counts or fields; a restricted match routes to an authorised steward without forcing a new record. Recheck candidates at decision time; if data or a candidate changed, require fresh review. Candidate scoring, thresholds, allowed comparisons, evidence and restricted-review procedure remain open. Retain decisions according to the approved privacy schedule; link changes do not merge records.

Proposed conversion: only a Qualified lead with eligible owner, required fields, resolved duplicate review, permission for the selected action and an unrestricted eligible customer can be linked or converted. Existing-customer linking and new-customer creation are distinct grants; missing create authority sends the request to an authorised reviewer. A new customer uses the existing code rules and must not silently confer customer-create authority. Atomically commit the unique lead/customer link, optional authorised customer creation, state/history/audit and idempotent result; conflicting retries, stale versions and competing conversions fail safely or return the original exact-retry result. A match never grants access to financial data. Qualification and conversion do not create opportunities, quotes, invoices, stock movements or journals.

For an eventual migration, preserve every existing customer code, supplier UUID/code, item identity, AR/AP references and historical snapshots. Any proposed shared IDs or links must be additive and reconciled, never inferred as legal equivalence from a matching field. Capture pre/post counts and reference integrity, compare synthetic populated-database invoice/collection and supplier examples, and exercise conflict and rollback/recovery. Version contracts and migration; verify client/server compatibility and reject unsupported combinations. Preserve current access with no silent privilege elevation, review role/session migration, and rehearse protected backup and isolated restore with privacy restrictions replayed. CF-17, CF-12 and IT/security must approve the actual migration and recovery plan; no schema number is reserved and no migration has been performed.

## Proposed permissions and ownership

This is a requirements matrix for review, not an implementation or a mapping to current fixed roles. **Own** means an eligible active assignee's authorised records; **team** means only a separately approved team boundary. All unspecified access is denied. Security must determine field-level grants, team membership and separation of duties before CRM-02 implementation. An owner is an active account explicitly granted the relevant CRM assignment scope; a job title or existing role alone is insufficient. Disabled, restricted or ineligible accounts cannot receive assignments; a manager must arrange an authorised reassignment, with open activities and opportunities handled by explicit decision and audited history. Coverage, team ownership and revocation/session handling remain open.

| Action / data | Representative | Manager | Customer-data steward | Auditor |
| --- | --- | --- | --- | --- |
| Read lead, opportunity, activities and permitted fields/history | Own | Approved team | Only records needed for stewardship | Specifically granted audit scope, read-only |
| Create and edit lead, activity or opportunity; progress stage | Own within granted action | Approved team within granted action | No general grant | Deny |
| Assign / transfer and resolve inactive owners | Deny by default | Approved team, with history | Only if separately granted | Deny |
| Review duplicate candidates / link identity | Only if separately granted | Only if separately granted | Approved candidate and field scope | Read decision history only if granted |
| Convert lead; link existing customer | Separate explicit grants, own scope | Separate explicit grants, team scope | Separate explicit grants | Deny |
| Create customer | Separate customer-create authority; otherwise request review | Same | Same | Deny |
| Reports, searches, history and export | Scoped read; export only by separate grant | Scoped team; export only by separate grant | Stewardship scope; export only by separate grant | Granted audit scope; export only by separate grant |
| Import, privacy action, user/role administration or Finance data | Separate explicitly approved grants only | Separate explicitly approved grants only | Separate explicitly approved grants only | Separate explicitly approved grants only |

Apply checks on the server to list/detail, direct identifiers, related links, fields, search, candidate matches, counts, history, reports, imports and exports. Do not reveal hidden records through errors or aggregates. Test denied direct API requests, changed identifiers, revoked sessions, transfers and field masking, not merely hidden UI controls. Privacy actions, access administration and financial duties require separately reviewed authority and separation of duties.

## Proposed workflow and transition requirements

Every transition checks actor/action and record scope, eligible ownership, current version, required information and restrictions; records actor/time, prior/new state and reason where required. Reject unlisted transitions and stale/conflicting writes; exact retries return the prior result without another event. These states are proposals requiring Product and Sales approval.

| Lead transition | Preconditions / result |
| --- | --- |
| Create → New | Proposed required fields and eligible owner; duplicate candidates are presented within scope. |
| New → Qualified | Owner records that identity and business need are sufficiently understood and a next action exists; exact qualification checklist is **open**. Creates no customer or opportunity. |
| New or Qualified → Disqualified | Authorised actor supplies a reason; preserve history. |
| Disqualified → New | Manager or other explicitly granted actor supplies a reason; recheck ownership/restrictions. Whether reopening is allowed is **open**. |
| Qualified → Converted | Only the reviewed link/create operation above; one durable association. Converted is terminal pending an approved correction policy. |

| Opportunity transition | Preconditions / result |
| --- | --- |
| Create → Open | Eligible qualified lead or authorised existing customer, owner, description and expected close date. |
| Open → Won or Lost | Authorised actor supplies a reason and preserves history. A win is a CRM outcome, not an order or revenue. |
| Won or Lost → Open | Proposed manager-only reopening with reason; whether allowed and treatment of existing handoff are **open**. |
| Cancellation | No cancellation state is selected; Sales must decide whether it is needed and define its reason/history. |

Candidate reason lists for review: win — fit/value, existing relationship, other; loss — price, no fit, timing, competitor, other. Require an explanation for other; these are illustrative, not approved taxonomies. Candidate activity types: task, call, meeting and interaction note; states open, completed or cancelled, with actor/time and authorised reassignment. Source is optional, with candidate values referral, direct enquiry and other; it conveys neither consent nor permission to contact. Sales and privacy must approve lists, changes, sensitive-note restrictions and communication rules.

Proposed Sales handoff requires an authorised actor, an eligible linked customer, an opportunity in an agreed handoff-eligible state and permitted recipient/field scope. The exact state (including whether Won is required), recipient and acknowledgement are **open**. The minimal candidate payload is stable customer code, opportunity reference/description, owner, permitted contact reference and next action, filtered by recipient access. Record sender, receiving responsibility, time, version and pending/manual status; exact retry returns the same handoff reference, while a changed payload or stale version requires a new reviewed action. If quoting is unavailable, retain pending/manual status; no quote action, order, invoice, cash receipt or revenue posting is implied. MOD-SLS-01 must separately approve an integration contract.

## Synthetic review cases and expected outcomes

These are invented inputs and proposed expected results, not executed tests or stakeholder sign-off. Names, codes and actors are illustrative; no contact details are real. All actions assume the above draft permissions and policy have been approved and implemented.

| Case | Input / action | Proposed expected result |
| --- | --- | --- |
| New lead | Representative A, eligible for Team A, creates `LEAD-EX1`, “Example Prospect”, owner A and next action “review requirements”; no source. | New lead remains assigned to A; source is blank. Qualification requires the eventual approved checklist; neither creation nor qualification creates a customer or opportunity. |
| Existing customer | Qualified `LEAD-EX2` matches authorised customer `CUST-EX1`; steward confirms identity, and an actor with link and conversion grants selects it. | One association to `CUST-EX1`, state Converted and decision history; customer code and pre-existing invoice/collection references remain unchanged. Repeating the same request returns the same result. No journal is created. |
| Duplicate candidates | Two distinct organisations, `CUST-EX2` and `CUST-EX3`, share a contact field; another candidate is restricted from A. | Matching proposes review, never automatic merge. A sees only permitted information; a safe escalation reaches a steward for the restricted possibility. Steward records link, justified create-new or escalation; stale candidate review is repeated. No protected identity or hidden count is exposed. |
| Won and lost | Owner A marks eligible `OPP-EX1` Won with candidate reason “fit/value”; marks `OPP-EX2` Lost with “timing”. | Each has a distinct transition and reason/history; neither creates a sale, invoice or journal. Handoff is available only when its still-open eligibility and permissions are approved; reopening follows an approved policy. |
| Denied access | Representative B, assigned only to Team B, requests A's lead directly by identifier and tries to export its history or convert it. | Server denies every operation without returning record fields, related identity or restricted counts; no association, transition or audit disclosure occurs. An authorised security audit may record the denial without exposing personal data. |
| Conversion conflict | Two authorised actors try to create different customers for the same qualified lead concurrently; another retries the successful request after losing its response. | At most one association and customer creation commit; the losing conflicting request fails safely, and an exact retry returns the original result. No partial customer or financial side effect remains. |

## Release dependencies and review exit

Before selecting or releasing a candidate, obtain named reviewer decisions on all open items above; reviewed CF-17/MOD-PLT-01 shared identity, CF-12 access/SoD and CF-14/15 privacy dependencies; and the applicable phase 1 gates and findings. Select or defer CRM-12 with import format, privacy and duplicate policy; approve report definitions and Sales handoff independently. Validate implementation with allowed/denied API and UI cases, state/history and concurrency/idempotency tests, scoped reports/exports, synthetic data, accessibility and representative workload. Rehearse populated upgrade and isolated restore, reconcile identities/references and verify no CRM event creates stock or GL effects. Record actual versions, environment, defects, backup/recovery and named product, Sales, privacy/security, Finance and IT release decisions under [CRM-14](CRM_EPIC_AND_USER_STORIES.md#crm-14--release-and-recover-the-crm-increment). Missing evidence holds the relevant gate. Neither this draft nor a future review of it alone accepts phase 1 or CRM.
