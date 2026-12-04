# Load newsletter images so senders see an open

## Why

Morning Brew paused delivery to the Archie ingest address on 2026-12-01 ("☕ We're Going on a Break": "Since you
haven't engaged with our newsletter in a while…"). Senders measure engagement by open-tracking pixels: a per-recipient
image URL that registers an open when a mail client loads it. Archie reduces each email's HTML to text and never loads
its images, so every subscription looks dead and engagement-pruning senders eventually stop sending. The owner's
Problems list flagged it three days later as "Morning Brew has gone quiet".

Fix: do what Apple Mail Privacy Protection does — load every image in each newsletter from an allowed sender once,
discarding the bytes. No pixel detection: there is no standard marker for which image is the pixel.

## Behavior

- Applies only to a newsletter whose sender is **allowed** and which is **not a signup confirmation**: exactly the
  ingest branch that today queues `fetch_content`. Pending senders, blocked senders and confirmations never learn the
  address is live. An unreadable email (no text) still gets its images loaded if it has any: the sender should see the
  open either way.
- Mail waiting on a pending sender doesn't get its images loaded when the owner later allows the sender (its HTML isn't
  kept); the next issue covers it.
- Best effort, invisible: no UI, no source state change, never on the Problems list.

## Design

### Ingest (API)

- `email_message.ParsedEmail` gains `image_urls: list[str]`: every `<img src>` in the HTML part whose value (stripped)
  starts with `https://`, de-duplicated, in document order, at most `MAX_IMAGE_URLS = 40`, each at most
  `MAX_IMAGE_URL_LENGTH = 2048` chars (longer ones skipped). Relative, `http:`, `data:` and `cid:` sources are
  skipped. Parsed with the stdlib `html.parser` like `_LinkFinder`; never raises.
- `ingest/routes._insert_newsletter`: in the same branch that queues `fetch_content` (sender allowed, not a
  confirmation), when `parsed.image_urls` is non-empty, `jobs.enqueue(kind=models.JobKind.LOAD_IMAGES,
  user_id=user.id, payload={"urls": [...]}, max_attempts=1)`. The payload key is a constant (`IMAGE_URLS_KEY = "urls"`)
  shared by API and worker — put it in `archie_db` next to the job kind's other shared keys (e.g. `archie_db/pipeline.py`
  or a small `archie_db/images.py`; follow where similar payload keys live). An unreadable allowed email returns
  early today before the `fetch_content` enqueue; the image job must still be queued for it.
- `models.JobKind.LOAD_IMAGES = "load_images"`. `jobs.kind` is a string column; no migration.
- The module docstring of `email_message.py` ("nothing in it is ever executed or followed") is updated: links are never
  followed, but image URLs from allowed senders are loaded once by the worker, and why.

### Worker

- `archie_worker/handlers/load_images.py`, registered as `HandlerSpec(run=load_images.handle)` with a comment
  (no failure hook: a missed open only matters if it keeps happening).
- For each URL, in order: GET through the guarded client, read at most `MAX_IMAGE_BYTES = 256_000` bytes (stream and stop),
  discard. Timeout 10 s per request; follow redirects, at most 5. Header `User-Agent` set to a plain mail-client-like
  string constant (e.g. `"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"`,
  which is what Apple Mail sends). One client per job.
- Any per-URL failure (HTTP status error, `httpx.HTTPError`, a refused address) is logged at info with the host only
  (never the full URL: it carries the subscriber id) and skipped. The job always completes; it raises only on a bug.
- At the end, one info log: how many of how many images loaded.

### URL guard

- `archie_worker/public_fetch.py` (or similar name): a function that builds an `httpx.Client` whose `request` event hook
  refuses any request (the first and every redirect hop) unless the scheme is `https` and **every** address
  `socket.getaddrinfo` returns for the host is global (`ipaddress.ip_address(...).is_global`). A refusal raises a
  dedicated exception (subclass of `httpx.HTTPError` or its own class the handler catches). An IP-literal host is checked
  the same way.
- Known limit, accepted: checks happen at resolve time, so DNS rebinding could slip past. Only allowed senders trigger
  fetches and responses are discarded.

### Docs

- Product scope doc (`docs/superpowers/specs/2026-10-26-product-scope.md`), in the newsletter section: one line saying
  Archie loads each allowed newsletter's images once so senders see the subscription as read.

## Testing

- Unit (`services/api/tests/test_email_message.py`): image URL extraction — https kept in order; relative, `http:`,
  `data:`, `cid:` skipped; duplicates dropped; cap at 40; an email with no HTML yields `[]`.
- Unit (worker): the guard refuses `https://127.0.0.1/`, `https://10.0.0.1/`, `https://169.254.169.254/`,
  `https://[::1]/`, an `http://` URL, and a redirect from a public URL to a private address. Use `httpx.MockTransport`
  for the redirect case only (it stands in for the network, not a recorded third-party body); `getaddrinfo` on IP
  literals needs no network.
- E2E ingest (`services/api/tests/e2e/test_ingest_e2e.py`, postgres): an allowed sender's email with images queues one
  `load_images` job with the expected URLs and `max_attempts == 1`; a pending sender, a blocked sender and a signup
  confirmation queue none; an allowed email with no images queues none.
- E2E worker (postgres): running a `load_images` job against a real image URL replayed from a pytest-recording cassette
  marks it done; a job whose list also holds a refused address (e.g. `https://127.0.0.1/x.gif`) still ends done.

## Build plan

One chunk.

### Chunk 1: image loading end to end

Depends on: none.

- Files: `packages/archie-db/archie_db/models.py` (JobKind), the shared payload-key constant in `archie_db`,
  `services/api/archie_api/ingest/email_message.py`, `services/api/archie_api/ingest/routes.py`,
  `services/worker/archie_worker/public_fetch.py` (new), `services/worker/archie_worker/handlers/load_images.py` (new),
  `services/worker/archie_worker/handlers/__init__.py`, the product scope doc, and tests listed above.
- Interfaces: `ParsedEmail.image_urls: list[str]`; `JobKind.LOAD_IMAGES`; payload `{IMAGE_URLS_KEY: list[str]}`.
- Key decisions: every image, not pixel detection; allowed senders only; one attempt; per-URL failures swallowed and
  logged by host only; guard on every redirect hop.
- Tests: as in Testing. Re-record nothing existing; the new worker cassette is recorded once against a stable public
  https image (no API keys needed).
