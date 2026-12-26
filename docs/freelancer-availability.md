# Freelancer Availability API

Implements [issue #287](https://github.com/Lumina-eX/TaskChain/issues/287):
backend support for freelancer availability, workload preferences and
availability-based discovery.

## Storage model

Availability lives in the `freelancer_availability` table, one row per
freelancer keyed by `users.id` (see
`lib/db/migrations/013_freelancer_availability.sql` and the follow-up
`014_freelancer_availability_timezone.sql` for databases that had already
recorded the earlier migration):

| column                  | type       | constraints                       | default     |
| ----------------------- | ---------- | --------------------------------- | ----------- |
| `user_id`               | INTEGER PK | references `users(id)`            | —           |
| `status`                | VARCHAR    | `available` \| `busy` \| `unavailable` | `available` |
| `weekly_hours`          | INTEGER    | 0–168 inclusive                   | 40          |
| `next_available_date`   | DATE       | calendar date, nullable           | NULL        |
| `timezone`              | TEXT       | IANA identifier, validated via `Intl.DateTimeFormat` | `UTC` |
| `max_concurrent_projects` | INTEGER  | 1–20 inclusive                    | 3          |

Date and timezone comparison model:

* `next_available_date` is a plain calendar `DATE` with no time component and
  no implicit timezone. API payloads carry it as `YYYY-MM-DD`.
* It is interpreted in the freelancer's `timezone` when compared against
  "today"; the API rejects dates earlier than today (UTC start-of-day) at
  validation time.
* `timezone` accepts any identifier `Intl.DateTimeFormat` can resolve
  (`UTC`, `America/New_York`, …); anything else is a 400.

Defaults for existing freelancer accounts: freelancers without an
availability row are reported as `available`, 40 weekly hours, no
next-available date, `UTC` timezone and 3 concurrent projects. The migrations
perform no backfill; reads apply these defaults via `COALESCE`/mapping code,
and the first update writes the row.

## Shared validation schema

All schemas live in `lib/validations/index.ts` and are the single source of
truth used by every endpoint:

* `AvailabilityStatusSchema` — enum of `available` / `busy` / `unavailable`.
* `WeeklyWorkingHoursSchema` — integer, 0–168 (0 means "not accepting work
  right now").
* `MaxConcurrentProjectsSchema` — integer, 1–20.
* `NextAvailableDateSchema` — `YYYY-MM-DD`, must be a real calendar date and
  must not be in the past.
* `TimezoneSchema` — non-empty IANA identifier validated with
  `Intl.DateTimeFormat`.
* `UpdateAvailabilitySchema` — optional `status`, `weeklyWorkingHours`,
  `nextAvailableDate`, `timezone`, `maxConcurrentProjects` and `freelancerId`
  (target check only).
* `AvailabilityFilterSchema` — the status enum reused by discovery filtering.

`lib/freelancerAvailability.ts` is the service layer: `getAvailability`,
`updateAvailability` (ownership-checked), `saveFreelancerAvailability`,
`getFreelancerAvailability`, `parseAvailabilityPayload`,
`parseAvailabilityUpdate`, `mapAvailabilityRow` and `DEFAULT_AVAILABILITY`.

## Endpoints

### `GET /api/freelancers/:id/availability` — public

Returns the approved public availability payload for a freelancer. Unknown ids
and client-only accounts answer `404 FREELANCER_NOT_FOUND`; malformed ids
answer `400 INVALID_FREELANCER_ID`.

```json
{
  "availability": {
    "status": "busy",
    "weeklyHours": 32,
    "nextAvailableDate": "2026-12-31",
    "timezone": "America/New_York",
    "maxConcurrentProjects": 4
  }
}
```

### `PATCH /api/freelancers/availability` — authenticated freelancer

Partial update of the caller's own availability. All fields are optional; only
provided fields change. `freelancerId` may be included and must equal the
caller's own user id — any other value is rejected server-side with
`403 FORBIDDEN` before a write runs. Client-only accounts also receive `403`;
a wallet without a profile receives `404`. Invalid values receive
`400 INVALID_AVAILABILITY` with per-field `details`. Database failures answer
`503 AVAILABILITY_UPDATE_FAILED` and never present a failed update as saved.

### `GET/PATCH /api/freelancer/availability` — authenticated freelancer

Full-object self-service endpoint used by the settings screen. `PATCH` requires
`status`, `weeklyHours` and `maxConcurrentProjects`; `nextAvailableDate` and
`timezone` fall back to their current/default values. Validation failures
return `400` with codes such as `INVALID_WEEKLYHOURS`,
`INVALID_MAXCONCURRENTPROJECTS`, `INVALID_NEXTAVAILABLEDATE` and
`INVALID_TIMEZONE` before the database is touched.

### Discovery integration

`GET /api/freelancers?availability=available|busy|unavailable` filters
listings by availability; any other value answers
`400 INVALID_AVAILABILITY_FILTER`. Freelancers without a stored row count as
`available`. The filter composes with `q`, `skills`, `minRating`, `sort`,
`order`, `page` and `limit` without altering pagination or sorting behaviour:
`pagination` continues to report `page`, `pageSize`, `totalItems` and
`totalPages` over the filtered set.

Every listing item carries `availability` (status shorthand, kept for existing
UI consumers) and `availabilityDetails`, the full public availability object.
`GET /api/freelancers/:id` returns the same fields on the freelancer payload,
and `GET /api/public/freelancers/:id` exposes them under `availability` along
with the derived `activeEngagements` count.

## Public/private field rules

Public availability payloads contain exactly: `status`, `weeklyHours`,
`nextAvailableDate`, `timezone`, `maxConcurrentProjects` (plus
`activeEngagements` on the public profile). They never include the underlying
`user_id`, wallet linkage, e-mail, account type or any other private schedule
detail; see `SENSITIVE_FIELDS` in `lib/publicFreelancerProfile.ts`.

## Authorization summary

* Only an authenticated freelancer (or dual-role `both` account) can update
  availability, and only for their own record.
* Updates targeting another freelancer's record are rejected server-side in
  `lib/freelancerAvailability.updateAvailability` (403), independent of the
  route-level payload check.
* Availability reads are public and limited to the approved fields.

## Tests

`__tests__/api/freelancer-availability.test.ts` and
`__tests__/api/freelancers-availability.test.ts` cover authorization (401/403),
every status value, hour and project boundaries (0/168 and 1/20), timezone and
past-date validation, defaults for legacy accounts, discovery filtering with
preserved pagination, and public/private field exposure.
