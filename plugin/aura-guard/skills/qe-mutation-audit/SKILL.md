---
name: qe-mutation-audit
description: Estimate test coverage of risky branches on high-churn files via qe_mutation_score. No mutants are run, so this is an estimate, not a mutation score.
---

# QE: Scoped Mutation Site Estimate

1. Identify churn hotspots using `qe_commit_trajectory` so the estimate focuses on volatile business logic rather than stable boilerplate.
2. Run `qe_mutation_score` on those hotspot files to list relational (`<`, `<=`, `===`), logical (`&&`, `||`), and early-return sites. The result has `mutationScorePct: null` and `status: "estimate"` (or `"not_measured"`). Report `assertionEstimatePct` only as an estimate, never as a mutation score.
3. Compare surviving risk sites against test assertions (`assert.*`, `expect(...)`).
4. Recommend concrete edge-case unit tests specifically targeting uncovered boundary branches rather than generic test padding.
