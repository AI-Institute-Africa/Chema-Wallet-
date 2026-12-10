# AI register

Required by docs/11 (governance) and the proposal's AI section. One row per AI feature. A feature may be switched on only when its row is complete, signed off by the named owner and recorded as a decision in docs/13 (flag change itself still needs the normal flag audit).

Code seams: `packages/core/src/ai/index.ts`. Every output is advisory (`assertAdvisory` refuses decision fields). Nothing in core reads AI output to move money or change wallet/claim state.

## Status at build time

| Feature | Flag | Interface | Implementation in production | Status |
|---|---|---|---|---|
| OCR / field extraction | `ai.ocr` | `DocumentExtractor` | `noopExtractor` | Not approved. Stub only. |
| Claim triage | `ai.claim_triage` | `ClaimTriage` | `noopClaimTriage` | Not approved. Stub only. |
| Assistant (WhatsApp/web) | `ai.assistant` | `Assistant` | `noopAssistant` | Not approved. Stub only. WhatsApp uses fixed menus and approved copy. |
| Fraud / anomaly flags | `ai.fraud_model` | n/a | Deterministic rules (`FraudRules`, AML rules) | Rules run regardless; no model. |
| Tribute moderation | `ai.moderation_model` | n/a | `DeterministicModerationRules` | Rules only; no model. |
| Target insights | `ai.insights` | n/a | none | Out of MVP. |

## Row template (fill before any flag is turned on)

| Field | Entry |
|---|---|
| Feature / flag | |
| Purpose (what it helps a person do) | |
| Prohibited use (from docs/11 "Must NOT") | |
| Data in (classes, personal data, retention) | |
| Lawful basis and DPIA reference | |
| Provider, model name, version | |
| Where it runs / data residency | |
| Accuracy tests (dataset, metrics, thresholds) | |
| Known failure modes and tests for them | |
| False-positive / drift monitoring (owner, cadence, alert) | |
| Human override (who, how, reason recorded where) | |
| Fallback when unsure, distressed, complaint or fraud | Hand to a person |
| Audit (what is logged per suggestion) | model name + version, input reference, output, the human's final action |
| Business owner / risk sign-off / date | |
