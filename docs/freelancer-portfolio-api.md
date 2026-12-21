# Freelancer Portfolio API

Portfolio entries are owned by a freelancer account and contain a title, description, technologies, external media references, external links, publication state, and a display position. User IDs and entry IDs are UUIDs.

## Endpoints

- `POST /api/portfolio` — authenticated freelancer creates an entry. `isPublished` defaults to `false`; order is assigned at the end.
- `GET /api/portfolio/:id?page=1&limit=20` — public listing for a freelancer UUID. Returns only published entries to anonymous users. The owning freelancer and authenticated admins can also view drafts/private entries. Pagination is stable by display order, creation time, then UUID.
- `PATCH /api/portfolio/:id` — authenticated owner updates supplied fields. Setting `isPublished` publishes or unpublishes the entry.
- `DELETE /api/portfolio/:id` — authenticated owner permanently deletes the entry.
- `POST /api/portfolio/reorder` — authenticated owner provides `{ "ids": ["<entry UUID>", ...] }` in the desired order. The list must contain every entry owned by the caller exactly once; updates commit atomically.

The shared `:id` route uses the freelancer UUID for GET and the entry UUID for PATCH/DELETE. Authenticated mutations derive the owner exclusively from the verified session wallet; a client-supplied owner ID is never accepted. Unauthorized/missing mutation targets return 404 to avoid exposing entry existence.

All responses use `{ data, meta }` for reads and `{ error, code }` for errors. Public responses are edge-cacheable; owner/admin listings and mutations use `Cache-Control: private, no-store`.

## Validation and media lifecycle

- Title: 1–120 characters. Description: 1–5000 characters.
- Technologies: up to 20 unique values, 1–40 characters each.
- Media: up to 8 references. Only `http`/`https` URLs to non-local hosts are accepted; embedded URL credentials are rejected. Each reference is `image` or `video`, with optional title, MIME type, file size, and dimensions. Images require alt text. Image/video MIME types are allow-listed, dimensions are capped at 8192px, and declared `sizeBytes` at 20 MiB.
- External links: up to 10 labeled HTTP(S) URLs, with labels up to 80 characters.
- Page size: 1–100 entries.

This API stores references and metadata; it does not fetch, proxy, upload, or own remote media. Media availability is deliberately not checked during reads, so expired or deleted third-party files do not make a portfolio record unreadable. Clients should render unavailable references gracefully. Deleting a portfolio entry permanently removes its database record and references; it never deletes content from an external host.
