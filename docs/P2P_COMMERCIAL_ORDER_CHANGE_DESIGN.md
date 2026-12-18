# Commercial purchase-order changes: implementation contract

Status: linked-replacement workflow implemented in source on 30 November 2026; deployment and business acceptance remain separate. The user selected changes applying only to unreceived quantities, and approved closing the old PO and issuing a linked replacement with a new number. Previous receipts, service acceptances and invoices retain their original values.

Purchasing proposes remaining quantities and prices with a reason. An independent business approver reviews and decides; the proposer, original order creator and requester cannot decide. Approval rechecks the order version, supplier and items, and available approved request quantities under the financial transaction lock. It cancels the old PO, releases its unreceived allocation and issues a linked replacement for the approved remaining balance. Rejection leaves the order unchanged. Intervening order activity makes the proposal stale. Approval and retry use existing idempotency controls and history records. A replacement has no quotation or supplier acknowledgement carried forward.

The immutable original lines continue to govern matching and valuation of their accepted goods and services. The replacement lines govern future acceptance and invoices at the revised prices. No existing posted receipt, service acceptance, journal or invoice is rewritten. Draft invoices need review; drafts for quantities that are no longer receivable on the old order must be voided and recreated against the correct order. The supplier must be notified manually of the old cancellation and replacement number. Changes of supplier, substitutions, automatic transmission and a configurable authority matrix are outside this workflow. Proposed quantities cannot exceed the old unreceived allocation plus currently unallocated approved request quantities. Tax remains governed by invoice tax rules.

The separate per-line estimate uses recorded acceptance values and prospective terms; it is read-only and does not submit or approve a proposal. Values exclude tax and separately rounded receipt differences.

## Verification and rollout

Isolated API integration covers a partial goods receipt at the original price and later receipt at the replacement price, matching and posting both invoices, independent rejection and approval, stale versions, idempotent retries and allocation limits. A service scenario checks original and replacement acceptance and invoice matching, including rounding. Synthetic testing does not establish deployment or business acceptance. Further staging should cover split-award interactions, outstanding drafts, concurrent receipt and approval, repeated changes and operational reconciliation.

No additional migration is introduced by this feature; it uses the existing schema 17 and order history. Install matching desktop and server versions together only after an appropriate backup, upgrade rehearsal and acceptance. The existence of source code or test evidence does not establish that the running installation has been upgraded.

## Earlier design alternative

An earlier proposal considered migrating receipts and invoices to immutable fulfilment segments. The linked-replacement approach selected by the user preserves the existing immutable order lines instead, so that segment migration and backfill are not part of this implementation.
