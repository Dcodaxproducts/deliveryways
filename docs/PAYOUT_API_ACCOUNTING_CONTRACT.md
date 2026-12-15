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

Transaction fees are never recomputed from an aggregate rate. Service-fee VAT
is calculated once on the capped aggregate net service fee, never by summing
rounded per-order VAT. Monetary outputs use decimal minor-unit arithmetic and
commercial half-up rounding (positive half-cent values round up) only at that
aggregate boundary. The exact gross fee is then allocated back to order lines;
line allocations must sum to the aggregate without changing payout totals.
Refunds reduce provider-collected funds and the commissionable amount. Direct
payments may accrue commission under the subscription snapshot, but are never
treated as
platform-held customer funds; a service fee is withheld only up to the available
platform-collected payout. Payout calculation remains bounded, tenant-scoped,
and idempotent under the existing payout source key and finalization lock.

### Screenshot acceptance example

With EUR 91.80 collected by the platform, EUR 3.68 restaurant-paid transaction
fees, and EUR 15.48 accrued tax-inclusive service fee:

```text
totalDeductionsAmount = 3.68 + 15.48 = 19.16
restaurantPayoutAmount = 91.80 - 19.16 = 72.64
reconciliationDifferenceAmount = 0.00
```

Customer-paid charges and any transaction fee already included in the persisted
EUR 3.68 are not deducted again. Therefore the canonical value for this dataset
is EUR 15.48 service fee, EUR 19.16 total deductions, and EUR 72.64 payout.

For the 01.12.2026–15.12.2026 acceptance dataset (85 orders, EUR 1,835.25
platform-collected), the calendar-month commission cap is applied to net
commission before VAT. No elapsed-day proration is applied because the payout
contract defines a calendar-month cap, not a prorated subscription charge:

```text
capped net service fee = min(accrued commission, 99.00) = 99.00
VAT = round-half-up(99.00 × 19%, 2) = 18.81
gross service fee = 99.00 + 18.81 = 117.81
payout before other deductions = 1,835.25 - 117.81 = 1,717.44
```

Wallet and payout-invoice calculations use this same aggregate minor-unit rule.
Equivalent restaurant, order set, calendar period, cap history, and snapshot
inputs must therefore produce identical canonical totals and a zero
reconciliation difference.

## Compatibility and historical snapshots

`serviceFeeNetAmount` and `serviceFeeAmount` describe accrued/eligible
commission; the `serviceFeeDeducted*` fields are authoritative for settlement.
`monthlyFee*` payout fields are deprecated. Subscription plan prices are billed
through subscription invoicing and are not a second payout deduction.

`payoutPeriod` and `payoutPeriodSummary` are canonical. `billingPeriod` and
`billingPeriodSummary` remain deprecated aliases.

Live wallet and invoice previews both call the canonical payout settlement builder
with the same restaurant-local calendar-month, half-open `[from, to)` period.
`paidAt` is the canonical occurrence timestamp; orders without
a payment timestamp use `createdAt`. A finalized invoice returns its immutable
stored snapshot, so it is comparable to a wallet calculation only when restaurant,
order set, period boundaries, plan snapshot, and prior monthly-cap history are the
same. The API does not silently rewrite historical evidence to match current data.

Stored snapshots are immutable accounting evidence. Snapshots marked
`BILLED_SEPARATELY_NOT_DEDUCTED` retain their original payout, deduction total,
and zero canonical deducted service fee when read; they are not silently
reinterpreted under the new rule. Their historical monthly commission values
continue to consume the recorded monthly cap. New snapshots additionally record
`commissionAccruedThisPayout` so cap consumption remains distinct from the
amount that available platform funds allowed the payout to withhold.

This change does not alter payout scheduling, manual payout orchestration,
database schema, tenant scope, or historical records.
