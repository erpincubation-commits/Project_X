# Split purchasing awards: implementation design

Status: initial allocation scope and independently approved release of unaccepted cancelled quantities implemented in source at schema 17, 30 November 2026. This document preserves the initial design and acceptance cases; it does not establish deployment, migration, business acceptance or commercial price changes. The initial conservative cancellation rule below has been superseded by the explicit independently approved release workflow.

## Problem and boundaries

Before schema 17, `erp_purchase_orders.request_id` was unique and issuing an order copied every approved request line, preventing split sourcing. Receipt and service acceptance lines point to immutable order-line IDs; invoice matching and GRNI use those same IDs and prices. Changing existing order-line snapshots would break that chain.

The first implementation should support several orders for one approved INR request, with one or more selected request lines and positive partial quantities, at the approved request-line price. A supplier quote may be linked only when it is current, belongs to that request/version and supplier, and its unit price matches each awarded request line. A quote remains a full-request quotation; this feature does not introduce partial quotes, combined requests or price reapproval. Each resulting order has immutable lines and continues through the existing receipt, service, invoice and payment paths.

## Proposed integrity rules

- Bind each new order line to the original request-line ID. For existing orders, backfill using request ID and item ID only after validating a unique match for every line; abort migration rather than guessing. Keep all existing order-line IDs, receipt/invoice links and historical prices unchanged.
- Replace the one-order-per-request uniqueness rule with an allocation constraint under the existing financial write lock and a `FOR UPDATE` lock on the approved request. For each request line, the sum of quantities already allocated to all orders plus the new award must not exceed the approved quantity. Use exact fixed-point arithmetic. Require the current approved request version and active supplier/item/qualification checks at issuance.
- Conservative cancellation rule: quantities allocated to a cancelled order remain counted, including its unreceived portion. This prevents a cancelled, partially received order from enabling duplicate purchasing or invoicing. Releasing and re-awarding an unreceived allocation needs a separate approved policy and explicit audited workflow; do not silently infer it.
- Store request-line linkage and awarded quantity in immutable order-line data. Issue, cancel and retry use existing audit/history, idempotency and version checks. Concurrent awards must serialize, and their combined quantity must never exceed approval.
- Existing API callers that omit allocation fields may issue the entire request only when no quantity has previously been allocated. New clients must show approved, already allocated and remaining allocatable quantity per line. Server checks remain authoritative. Do not silently turn a legacy full-order request into a partial award.
- Keep commercial price changes, substitutions, amendments to existing line quantities, bank details and supplier communication outside this first increment. They require additional authority, accounting and integration decisions.

## Migration and deployment work

Add a forward-only schema migration with preflight checks, request-line linkage/backfill, appropriate foreign keys and removal of the order-header uniqueness constraint. Review all joins and reports that assume one order per request, especially quotation eligibility, request completion, operational order value, cancellation and invoice/receipt references. Add migration tests for existing issued, cancelled, partially received, invoiced and service orders; compare history and reconciliation before/after. Verify backup/restore and rollback procedures against a disposable copy before changing any installation. Client, server and schema must be deployed as one compatible release; source changes alone do not establish migration or deployment.

## Acceptance cases

1. Award 4 of 10 units to supplier A and 6 to supplier B; verify two orders, unchanged approved prices, and no remaining allocatable quantity. Reject a seventh unit.
2. Race two awards of 6 against 10; at most one succeeds. A retry with the same key returns its original order, without a second allocation. Changed data with the same key conflicts.
3. Partially receive A, cancel its remainder, and verify A's allocation is not silently released; invoice accepted units and reconcile stock, GRNI and AP. Verify B's receipt and invoice chain independently.
4. Test multiple request lines, service and mixed orders, quote expiry/withdrawal, wrong request or supplier, changed prices, inactive suppliers/items, missing mandatory qualification, role denial, stale version, malformed/duplicate allocations and rollback on history failure.
5. Upgrade a schema-16 fixture with posted goods/service receipts and invoices; retain all identifiers, history, valuation and reconciliation. An unmatched or ambiguous backfill must abort atomically.
6. Run independent Purchasing, warehouse, Finance and approval-user desktop workflows; verify quantities, price snapshots and user-facing remaining allocations. Check deployed client/server/schema versions and migration/backup evidence separately from test results.

## Release policy and remaining decisions

Purchasing may propose releasing all unaccepted quantities on a cancelled order; an independent business approver decides, excluding the proposer, order creator and requester. Accepted quantities remain allocated. The user selected this approach based on industry practice: [GAO internal controls](https://www.gao.gov/assets/a76457.html) describe segregation of authorisation and processing, and [Oracle Purchasing](https://docs.oracle.com/cd/E18727-01/doc.121/e13410/T446883T443951.htm) describes returning unfilled cancelled requisition quantities while retaining prior receipts. This is a product default, subject to organisational authority policy. Substitutions, price changes and Finance-approved return/credit/valuation postings remain separate.

## Additional isolated migration evidence

On 30 November 2026, integration tests exercised schema 17 against a schema-16-shaped synthetic fixture containing posted goods and service acceptances, supplier invoices and journals, stock balances and a partially received cancelled order. The test constructs the fixture through current workflows, reverses only the schema-17 allocation table and uniqueness change inside its disposable schema, then migrates forward. It compares the full selected records, history, stock and journals before and after, checks allocation links and financial subledgers, and repeats migration. A separate legacy fixture with an unmatched order line confirms the migration aborts atomically, retains schema 16 and preserves the old uniqueness constraint. The deliberately malformed fixture is cleaned only inside its isolated test schema. This evidence is synthetic and does not establish a representative production upgrade, live deployment, or business acceptance.
