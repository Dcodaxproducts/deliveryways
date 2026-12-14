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

`payoutPeriod` and `payoutPeriodSummary` are canonical. `billingPeriod` and
`billingPeriodSummary` remain deprecated compatibility aliases with equivalent
values. Existing wallet aliases remain available, but new integrations should
use the explicit `serviceFee*`, `currentNetAmount`, and payout-period fields.

This contract changes presentation and settlement arithmetic only. It does not
change payout scheduling, manual payout orchestration, database schema, or
historical backfills.
