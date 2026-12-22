# Internal X release

Date: 2026-10-09. Result: BLOCKED. No X request was sent.

> 2026-12-22: still BLOCKED, and no X request was sent. What changed: the app can now check a saved login, collect and reconnect, behind the gate of [decision 0023](../decisions/0023-live-x-read-gate.md). The owner stated that the console shows free credits and auto-recharge off. The next step is the operator X runbook in [SECURITY_AND_OPERATIONS](../SECURITY_AND_OPERATIONS.md). An AI report needs a separate handwritten account, because an X account's data is never sent to a model.

The owner milestone is not met. There is no verified X connection, no eligible-post discovery from X, and no repeated live observations. A manual account and a fixture AI report do not pass this gate.

Outstanding before this milestone can run:

- X app owned by the measured account, read permission only, callback `http://localhost:3000/api/v1/oauth/callback`.
- `X_CLIENT_ID` and `X_CLIENT_SECRET` in `.env`, not in chat.
- Console evidence of a free-credit balance, an expiry that covers the test, auto-recharge off, and no card charge. Record yes or no and the date. Do not paste the balance.
- One operator AI provider, model, and key only if a permitted report is part of the same pass. Official X facts stay out of the model until that processing permission is recorded.

P08.S01.T01 stays blocked with P00.S02.T02 and P04.S02.T01.
