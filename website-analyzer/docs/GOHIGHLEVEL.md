# GoHighLevel (HighLevel) hand-off

**State: engine and adapter built and tested against a mock server. Disabled. No route, no screen, no live account, and the API details below are unverified.** Nothing in this repository can contact a business, and nothing here can send a message. The hand-off only creates or updates a contact record.

## What the engine does

`pushProspectToCrm` (`src/engine/integrations/crm.ts`) hands one approved lead to a CRM client. In order, it refuses unless:

1. The integration exists and is enabled, and the `crm_push` kill switch is off.
2. The lead is in `approved` or `queued` status and carries the name of the person who approved it. Moving a lead to `approved` is a human decision; viewers cannot do it.
3. The lead is not suppressed, checked again at push time against the domain, the email supplied for this push and the phone.
4. If a campaign is named, it exists and is active.

Then it writes a pending row to `gi_crm_sync_log` under an **idempotency key** (integration, lead, campaign, snapshot). The same push twice has the effect of one: the second returns `duplicate`. A failed attempt may be retried.

The contact it sends has the lead's name and website, these **tags**: `kija-growth-intelligence`, `industry:<industry>`, `campaign:<key>`, and, only when the campaign names an approved workflow, that workflow's tag. And these **custom fields** (a field with no mapped HighLevel id is dropped, never guessed): `lead_key`, `growth_score`, `score_band`, `industry`, `top_weaknesses`, `report_url`, `campaign_ref`, `utm_source`, `utm_medium`, `utm_campaign`, `gap_priority`.

Email and phone are supplied by an authorised person at push time. They are sent and **never stored** by this engine; the database keeps a hash of the request without them.

On success the lead moves to `in_crm`. Only a completed sync can do that.

### Workflows

The engine never starts a workflow. Enrolment happens inside HighLevel, by a person-built workflow that triggers on a tag. The engine adds that tag only when **a human has put the workflow's tag on an active campaign**. No campaign, an inactive campaign, or a campaign with no workflow reference means the contact is created and nothing is triggered. Do not build a HighLevel workflow that triggers on `kija-growth-intelligence` alone.

### Inbound webhooks

`handleCrmWebhook` records each event in `gi_webhook_events` and then acts on two kinds:

- `ContactDndUpdate` with `dnd: true`: the lead's domain is added to the suppression list at once (or the lead is marked suppressed if it has no domain).
- `OpportunityStatusUpdate` with `won` or `lost`: the lead moves to that status if the move is allowed.

Anything else is recorded and ignored. A duplicate event id is ignored. A request whose signature failed is recorded under an id derived from its body, so a forged event can never use up the id of a real one.

`verifyGhlSignature` accepts the current Ed25519 scheme (`X-GHL-Signature`, over the exact raw bytes). The legacy RSA scheme (`X-WH-Signature`) is accepted only if a key is configured **and** legacy support is switched on. A request that carries the current header is judged by it alone; a bad Ed25519 signature is never rescued by the legacy header.

## What is not built

- The webhook route (it needs the raw request body for the signature check).
- Any screen: approving leads, creating campaigns, connecting an account, viewing the sync log.
- Storing the connection's secret (the table holds a reference; the environment variable names are reserved in `.env.example` and no code reads them).

## UNVERIFIED: confirm before enabling

The documentation host was not reachable from the build sandbox, so each of these follows the public v2 API as recalled and as confirmed by search results, and has not been checked against the live reference or an account.

| Item | Value used | To confirm |
| --- | --- | --- |
| API base | `https://services.leadconnectorhq.com` | Current base address |
| Version header | `2021-07-28` | Current value and whether it is still required |
| Upsert | `POST /contacts/upsert`, body `locationId`, `name`, `companyName`, `tags`, `source`, `website`, `email`, `phone`, `customFields[{id, field_value}]`; reads `contact.id` and `new` | Path, body shape, response shape, and how duplicates are matched (this depends on the location's duplicate settings) |
| Auth | `Authorization: Bearer <token>` | Whether to use a private integration token or OAuth, and the minimum scopes (contact write is the intent) |
| Custom fields | Values sent as strings | Accepted formats for each field type |
| Webhook signing | `X-GHL-Signature` Ed25519 over the raw body, base64; legacy `X-WH-Signature` RSA-SHA256 | Header names, algorithm, how the public key is published |
| Event types | `ContactDndUpdate` (`dnd`), `OpportunityStatusUpdate` (`status`) | Real event names and payload fields |
| Limits | none handled beyond a 20 second timeout | Rate limits and retry guidance |

## Enabling it, once the above is confirmed

1. In a **sandbox sub-account**, create a private integration with the minimum scopes and note the location id.
2. Create the custom fields listed above and note each id.
3. Build the HighLevel workflow that should run, triggered by one dedicated tag. Review its messages with whoever owns consent and sending.
4. Add the credentials as environment variables on the server. Never in the browser, the repository or a database row.
5. Insert the `gi_crm_integrations` row with `enabled = false`, the location id and the field-id map. Enable it only for the test.
6. Push **one fake lead** that you approved yourself, with no workflow tag. Confirm the contact, tags and fields. Push it again and confirm it is a duplicate.
7. Put the workflow tag on a test campaign, push a second fake lead, and confirm the workflow starts for it alone.
8. Send a test webhook signed by HighLevel and confirm suppression takes effect.
9. Only then connect the production account. Keep the `crm_push` kill switch in reach.
