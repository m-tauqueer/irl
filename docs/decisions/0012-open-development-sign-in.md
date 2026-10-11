# 0012 — Open Google sign-in during local development

Date: 2026-10-08. Status: temporary owner instruction. Company-domain login in decision 0002 remains the product rule.

## Context

The local installation has a real Google OAuth client, but the account used for testing is not limited to one Workspace hosted domain. Requiring `hd` blocks that sign-in before the company domain is chosen.

## Decision

`GOOGLE_ALLOWED_HOSTED_DOMAINS=*` accepts any verified Google account. A missing hosted-domain claim uses the email domain only as the local session label. Signature, audience, expiry, nonce and verified email still apply. A listed company domain restores the hosted-domain requirement. Production must not use `*`.
