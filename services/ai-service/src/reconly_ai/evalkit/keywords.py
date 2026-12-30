from __future__ import annotations

# Checked-in keyword table mapping allowedCauseCategories to deterministic narrative signals.
CAUSE_KEYWORDS: dict[str, tuple[str, ...]] = {
    "fee_or_tax_deduction": (
        "fee",
        "tax",
        "deduct",
        "net",
        "gross",
        "fee_or_tax_difference",
    ),
    "settlement_delay": (
        "delay",
        "pending",
        "cut-off",
        "cutoff",
        "settlement window",
        "pending_or_delayed",
        "timing",
    ),
    "missing_bank_entry": (
        "missing in bank",
        "no bank",
        "missing_in_bank",
        "unmatched gateway",
        "bank credit",
        "not settled",
    ),
    "duplicate_record": (
        "duplicate",
        "twice",
        "repeated",
        "same reference",
    ),
    "ambiguous_candidates": (
        "ambiguous",
        "multiple",
        "more than one",
        "tie",
        "cannot pick",
    ),
    "amount_discrepancy": (
        "amount mismatch",
        "amount_mismatch",
        "amount differ",
        "discrepancy",
        "differs from",
        "shortfall",
        "overpayment",
    ),
    "candidate_match_requires_review": (
        "requires_review",
        "requires review",
        "candidate",
        "score",
        "similar",
        "manual review",
    ),
    "missing_gateway_entry": (
        "missing in gateway",
        "missing_in_gateway",
        "no gateway",
        "unmatched bank",
    ),
}

