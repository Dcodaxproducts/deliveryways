# Payout API accounting contract

## Canonical payout settlement

For newly calculated wallet summaries and newly persisted payout snapshots,

each eligible subscription commission is the **service fee**. The configured
commission is calculated under the persisted subscription/plan snapshot,
restaurant-local calendar month, and monthly commission cap. Configured VAT is
then added once. The resulting tax-inclusive service fee is deducted once from
funds collected by DeliveryWay.

The canonical fields are:

- `platformCollectedAmount`: refundable payment-provider funds held for payout;
  restaurant/direct-collected payments are never added to it.
- `restaurantTransactionFeeAmount`: only persisted, tax-inclusive transaction
  fees whose payer is the restaurant. Customer-paid fees are not deducted.
- `serviceFeeDeductedNetAmount`: eligible commission actually withheld.
- `serviceFeeDeductedAmount`: that withheld commission including configured VAT.
- `previousPayoutAmount`: amounts already paid through a special/manual payout.
- `totalDeductionsAmount`: the sum of those three deductions.
- `restaurantPayoutAmount`: the resulting non-negative payout.

`platformCommissionAmount` remains a compatibility view of accrued commission
including VAT. `platformCommissionDeductedAmount` equals
`serviceFeeDeductedAmount`, and `platformCommissionTreatment` is
`DEDUCTED_AS_SERVICE_FEE`. Integrations must not subtract both commission and
service fee: they are the same charge.

The reconciliation invariant is:

```text
platformCollectedAmount - totalDeductionsAmount
  = restaurantPayoutAmount + reconciliationDifferenceAmount
```

VAT and transaction fees are never recomputed from an aggregate rate. Refunds
reduce provider-collected funds and the commissionable amount. Direct payments
may accrue commission under the subscription snapshot, but are never treated as
platform-held customer funds; a service fee is withheld only up to the available
platform-collected payout. Payout calculation remains bounded, tenant-scoped,
and idempotent under the existing payout source key and finalization lock.

### Screenshot acceptance example

With EUR 91.80 collected by the platform, EUR 3.68 restaurant-paid transaction
fees, and EUR 15.47 accrued tax-inclusive service fee:

```text
totalDeductionsAmount = 3.68 + 15.47 = 19.15
restaurantPayoutAmount = 91.80 - 19.15 = 72.65
reconciliationDifferenceAmount = 0.00
```

Customer-paid charges and any transaction fee already included in the persisted
EUR 3.68 are not deducted again.

## Compatibility and historical snapshots

`serviceFeeNetAmount` and `serviceFeeAmount` describe accrued/eligible
commission; the `serviceFeeDeducted*` fields are authoritative for settlement.
`monthlyFee*` payout fields are deprecated. Subscription plan prices are billed
through subscription invoicing and are not a second payout deduction.

`payoutPeriod` and `payoutPeriodSummary` are canonical. `billingPeriod` and
`billingPeriodSummary` remain deprecated aliases.

Stored snapshots are immutable accounting evidence. Snapshots marked
`BILLED_SEPARATELY_NOT_DEDUCTED` retain their original payout, deduction total,
and zero canonical deducted service fee when read; they are not silently
reinterpreted under the new rule. Their historical monthly commission values
continue to consume the recorded monthly cap. New snapshots additionally record
`commissionAccruedThisPayout` so cap consumption remains distinct from the
amount that available platform funds allowed the payout to withhold.

This change does not alter payout scheduling, manual payout orchestration,
database schema, tenant scope, or historical records.
