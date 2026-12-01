# Design

Reuse `PackagePlansController -> PackagePlansService -> PackagePlansRepository`. The existing canonical payout builder remains the only calculator. Manual finalization decorates the immutable snapshot with generation audit metadata and supplies a stable manual source key to the existing serializable finalizer. No schema change is required: `GeneratedInvoice.generatedById`, snapshot JSON, and `GeneratedInvoiceEvent.metadata` already represent source/audit metadata without changing old rows.

Root-cause hypotheses to verify: (1) a 2026-11-27 regression explicitly admitted paid `PLACED` orders; (2) report status composition also included `PLACED`; (3) the screenshot's two-day display can be a partial first/manual payout or current subscription service-period UI, while automation already derives weekly restaurant-local boundaries; (4) payout PDF hard-coded English and set restaurant name as colored-header brand.
