# Payout API accounting contract

## Corrected PDF Issues 1–4 invariant

Issues 1–2 define the authoritative accounting invariant where Issue 3 can be
read inconsistently: configured service fees are net amounts, VAT is added once,
and the resulting gross service fee is deducted once. VAT is not exposed or
deducted as a second independent charge.

For example, a EUR 99.00 net service fee at 19% VAT is EUR 117.81 gross. If the
platform holds EUR 4,059.00 and tax-inclusive restaurant transaction fees are
EUR 160.05, the current net payout is exactly EUR 3,781.14:

```text
4,059.00 - 117.81 - 160.05 = 3,781.14
```

The API therefore reports `serviceFeeNetAmount: 99`,
`serviceFeeAmount: 117.81`, `serviceFeeDeductedNetAmount: 99`,
`serviceFeeDeductedAmount: 117.81`, `serviceFeeTaxIncluded: true`, and
`reconciliationDifferenceAmount: 0`. Compatibility VAT fields remain zero so
clients cannot subtract VAT twice.

For payout invoices, `serviceFeeDeductedNetAmount` and
`serviceFeeDeductedAmount` are the canonical display and reconciliation fields.
`serviceFeeAmount` remains a compatibility alias for the tax-inclusive amount
actually allocated to that payout. Stored snapshots that already carry the
explicit reconciliation contract are hydrated with the canonical aliases.
Ambiguous legacy snapshots are not reinterpreted or backfilled at read time.

`payoutPeriod` and `payoutPeriodSummary` are canonical. `billingPeriod` and
`billingPeriodSummary` remain deprecated compatibility aliases with equivalent
values. Existing wallet aliases remain available, but new integrations should
use the explicit `serviceFee*`, `currentNetAmount`, and payout-period fields.

This contract changes presentation and settlement arithmetic only. It does not
change payout scheduling, manual payout orchestration, database schema, or
historical backfills.

## Weekly payout preview semantics

For weekly payout previews and newly persisted payout snapshots,
`grossAmount` and its explicit alias `platformCollectedAmount` mean funds
collected by DeliveryWay for the selected payout period. They are not total
restaurant sales, because restaurant-collected orders are not held for payout.

`platformCommissionAmount` is the tax-inclusive commission accrued for the
period under the restaurant's monthly commission cap. It is billed separately
and is not subtracted from this payout; `platformCommissionDeductedAmount` is
therefore zero and `platformCommissionTreatment` is
`BILLED_SEPARATELY_NOT_DEDUCTED`. This field must not be presented as a payout
deduction or confused with the cumulative monthly commission fields under
`monthlyBilling.months`.

The payout deductions are the tax-inclusive
`restaurantTransactionFeeAmount`, `serviceFeeAmount`, and
`previousPayoutAmount`. `totalDeductionsAmount` is their sum, and the snapshot
must reconcile exactly as follows:

```text
platformCollectedAmount - totalDeductionsAmount
  = restaurantPayoutAmount + reconciliationDifferenceAmount
```

`restaurantTransactionFeesTaxIncluded` and `serviceFeeTaxIncluded` state the
tax treatment without exposing a second tax amount to subtract. New line-item
snapshots carry the same explicit deduction total and reconciliation difference.
