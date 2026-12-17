# Argos

![Argos panoptis](assets/argos-panoptis.webp)

The giant with multiple eyes. Watches a fixed list of Brazilian stocks across
RSS feeds and pushes WhatsApp messages.

- Sources: InfoMoney, Investing.com BR, and a Google News search per ticker.
- Matching: accent/case-insensitive aliases with word boundaries (`PETR4`, `Petrobras`, ...).
- Delivery: one message per stock per run, grouping that stock's articles.
- No duplicates: sent links are recorded in database.
- Runs on a configurable cron (suggested: 08:00, 14:00, 20:00).

---

## How it works

```
load config
  -> for each feed: fetch + parse RSS
  -> normalize (title, link, description -> plain text, publishedAt, source)
  -> drop duplicate links returned by several feeds
  -> drop items older than WINDOW_HOURS (default 5)
  -> drop items already sent (SQLite, keyed by link hash)
  -> match the first ticker whose alias appears in title + description
  -> group articles by stock, format one message per stock
  -> send to WHATSAPP_GROUP_JID
  -> record sent links
```

A run happens once at startup and then on the cron schedule. `.env.example`
suggests three runs a day (08:00, 14:00, 20:00 in `TZ`) with a 9-hour window, so
each run covers the gap since the previous one; SQLite dedup prevents reposts.
Use a shorter window and a more frequent cron for fresher but noisier alerts. If
the variables are omitted, the built-in defaults are 5 hours and `0 */4 * * *`.

---

## Requirements

- Node.js 20+ (or Docker)
- A WhatsApp account (personal account works; see [Risks](#risks))
- The group JID of the destination group

---

## Configuration

### Environment (`.env`)

Copy `.env.example` to `.env` and fill it in:

| Variable                | Required | Default             | Meaning                                         |
| ----------------------- | -------- | ------------------- | ----------------------------------------------- |
| `WHATSAPP_GROUP_JID`    | yes      | —                   | Destination group, e.g. `1203630xxxxxxxxx@g.us` |
| `WINDOW_HOURS`          | no       | `9`                 | Only articles newer than this are sent          |
| `CRON`                  | no       | `0 8,14,20 * * *`   | Run schedule (three times a day)                |
| `DRY_RUN`               | no       | `false`             | `true` logs messages instead of sending         |
| `DATA_DIR`              | no       | `/data`             | Holds the WhatsApp session and `sent.db`        |
| `LOG_LEVEL`             | no       | `info`              | `pino` level (`silent`, `info`, `debug`, ...)   |
| `TZ`                    | no       | `America/Sao_Paulo` | Timezone for the cron schedule                  |
| `CONFIG_DIR`            | no       | `config`            | Folder holding the YAML files                   |
| `ALERT_ENABLED`         | no       | `false`             | `true` enables urgent session-recovery alerts   |
| `NTFY_SERVER_URL`       | no       | `https://ntfy.sh`   | ntfy server base URL                            |
| `NTFY_TOPIC`            | alerts   | —                   | Private, hard-to-guess topic name               |
| `NTFY_REPEAT_MINUTES`   | no       | `15`                | Alert repeat interval until reconnected         |
| `WHATSAPP_PHONE_NUMBER` | alerts   | —                   | Bot number with country code, digits only       |

Values above are the suggestions in `.env.example`. When a variable is absent,
the built-in defaults are 5 hours and `0 */4 * * *`.

### `config/tickers.yaml`

Your stock list. `aliases` are what gets matched against article text.

```yaml
tickers:
  - ticker: PETR4
    name: Petrobras
    aliases: [Petrobras, Petrobrás, PETR4, PETR3]
```

### `config/feeds.yaml`

RSS sources. With `perTicker: true`, the `{ticker}` placeholder is replaced once
per configured ticker, producing one feed per ticker.

```yaml
feeds:
  - name: InfoMoney
    url: https://www.infomoney.com.br/feed/
    perTicker: false
  - name: Google News
    url: https://news.google.com/rss/search?q={ticker}&hl=pt-BR&gl=BR&ceid=BR:pt-419
    perTicker: true
```

---

## Running with Docker

```bash
cp .env.example .env
# edit .env, then:
docker compose up -d
docker compose logs -f argos
```

The first run prints a QR code in the logs (see below). `./data` is mounted into
the container and keeps the session plus `sent.db` across restarts.

## Running locally

```bash
npm install
cp .env.example .env
npm run dev          # tsx watch
# or
npm run build && npm start
```

Dry-run mode is the fastest way to validate config without WhatsApp:

```bash
DRY_RUN=true DATA_DIR=./data CONFIG_DIR=config npm run dev
```

---

## First-time WhatsApp authentication

Baileys links to WhatsApp through a QR code. The session is stored in
`$DATA_DIR/session`, so this is done **once**.

1. Start the service (`docker compose up` or `npm start`).
2. In the logs you will see a QR code and:
   `Scan the QR code above to link the WhatsApp account`.
3. On your phone: **WhatsApp → Settings → Linked devices → Link a device** and
   scan the code.
4. The logs then show `Connected to WhatsApp`. The session is now persisted.

The bot account must already be a member of the destination group.

---

## Checking WhatsApp health (do I need to authenticate again?)

Use the health probe to know whether the stored session is still valid:

```bash
# Docker
docker compose run --rm argos node dist/health.js

# Local (built) or dev
DATA_DIR=./data npm run health
DATA_DIR=./data npm run health:dev
```

It prints one of these and exits with a matching code:

| Status       | Exit | Meaning                                    | Action                          |
| ------------ | ---- | ------------------------------------------ | ------------------------------- |
| `connected`  | `0`  | Session is valid and linked                | None                            |
| `needs-auth` | `2`  | QR prompt or server-side logout            | Re-authenticate (below)         |
| `no-session` | `2`  | No session on disk yet                     | Authenticate for the first time |
| `unknown`    | `1`  | No `open`/QR within the timeout (network?) | Retry; check connectivity       |

> Run the probe **while the service is stopped**. Two sockets sharing the same
> session will disconnect each other (WhatsApp code `440`, connection replaced).
> For a running service, watch the logs instead — a server-side logout is logged
> as `WhatsApp session logged out; a new QR scan is required`.

### Re-authenticating

When the probe reports `needs-auth` (or the service logs a logout), the stored
session is dead and must be relinked:

```bash
# stop the service
docker compose down

# remove the stale session (keep sent.db so no articles are reposted)
rm -rf ./data/session

# start again and scan the QR shown in the logs
docker compose up -d && docker compose logs -f argos
```

Locally, the equivalent is deleting `$DATA_DIR/session` and restarting.

You can also use the health probe as a scheduled/CI check: exit code `2` means a
human needs to relink the account.

---

## Urgent session recovery

With `ALERT_ENABLED=true`, a logged-out session is recovered automatically:
Argos archives the stale session to `data/session-logged-out-<timestamp>`,
opens a fresh session and asks Baileys for an 8-digit pairing code. The code is
sent to your phone via [ntfy](https://ntfy.sh/) with urgent priority and repeated
every `NTFY_REPEAT_MINUTES` until the socket reconnects. In WhatsApp, open
**Linked devices → Link with phone number** and enter the code — no QR scan and
no second screen needed. If **requesting** a code fails repeatedly, Argos falls
back to the QR: it generates an SVG, saves it as `data/qr.svg`, and sends it as
an urgent ntfy attachment on every repeat. A QR must be scanned from the
already-linked phone using another screen/device; the SVG attachment makes that
possible on a server with no monitor. If a code was delivered but you could not
use it in time, follow the manual recovery procedure below instead.

Install the ntfy app (Android/iOS) or use its web app, subscribe to your
`NTFY_TOPIC`, and keep the topic secret: on the public server the topic name is
effectively the password, so use a long random value. The pairing code and the QR
SVG are themselves link credentials — anyone who sees them can link the account,
so treat the topic as a secret and do not forward these alerts. `NTFY_TOPIC` and
`WHATSAPP_PHONE_NUMBER` are required when alerts are enabled.

### Manual recovery (if you could not link in time)

You can do the same steps by hand later; nothing is lost because `sent.db` is kept:

```bash
docker compose stop
mv data/session "data/session-manual-$(date +%Y%m%d-%H%M%S)"
docker compose up -d
```

Wait for the pairing-code alert in ntfy, then in WhatsApp open
**Linked devices → Link with phone number** and enter the code. The log should
then show `Connected to WhatsApp`, and the alerts stop. If no code arrives, check
`docker compose logs --tail=80 argos` and the QR SVG at `data/qr.svg` (a QR must
be scanned from the already-linked phone using another screen or device).

Do **not** delete `data/sent.db` or you will repost old articles. Never leave two
sockets sharing the same session: stop the service before any manual probe or
re-link, otherwise WhatsApp will disconnect both with code `440`.

---

## Message format

One message is sent per stock per run. Articles for that stock are separated by `---`:

```
[PETR4 · Petrobras]
<article title>

<summary from the RSS description, when present>

<article link>

---

<another article title>

<another link>
```

Groups larger than 10 articles are split into additional messages for that stock.
An article mentioning several stocks is assigned to the first matching ticker in
config order. No emojis, plain WhatsApp text. When the RSS item has no description (common on Investing.com),
the summary block is omitted.

---

## Commands

| Command                 | What it does                          |
| ----------------------- | ------------------------------------- |
| `npm run dev`           | Run with `tsx watch`                  |
| `npm run build`         | Compile TypeScript to `dist/`         |
| `npm start`             | Run the compiled service              |
| `npm run health`        | Check the WhatsApp session (compiled) |
| `npm run health:dev`    | Check the WhatsApp session (`tsx`)    |
| `npm test`              | Run unit tests (vitest)               |
| `npm run test:watch`    | Tests in watch mode                   |
| `npm run test:coverage` | Tests with coverage                   |
| `npm run typecheck`     | `tsc --noEmit`                        |
| `npm run lint`          | ESLint                                |
| `npm run format`        | Prettier write                        |
| `npm run format:check`  | Prettier check                        |
| `npm run spellcheck`    | cspell (English + pt-BR)              |
| `npm run secrets:check` | Secret-pattern scan of repository     |
| `npm run verify`        | All checks above, plus tests          |

---

## Project structure

```
src/
  domain/     Article and Ticker types
  text/       HTML stripping, accent/case normalization, truncation
  time/       Feed date parsing (RFC-822 and timezone-less formats)
  config/     YAML + env loading and validation (zod)
  feeds/      FeedSource interface, RssFeedSource, FeedSourceFactory
  pipeline/   Matcher, formatter, sent-article store, NewsPipeline
  notify/     Notifier interface, ConsoleNotifier, BaileysNotifier, health checker
  scheduler/  Cron scheduler with overlap guard
  logging/    pino logger
  index.ts    Composition root
  health.ts   WhatsApp health probe entrypoint
test/         Unit tests and RSS fixtures
config/       tickers.yaml, feeds.yaml
data/         Runtime volume: WhatsApp session + sent.db
```

Design and conventions are documented in [`PLAN.md`](PLAN.md) and
[`CODE_SPEC.md`](CODE_SPEC.md).

---

## Contributing and security

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report security
issues privately as described in [SECURITY.md](SECURITY.md). Release notes are in
[CHANGELOG.md](CHANGELOG.md).

---

## Risks

- **Account ban.** Automating a personal WhatsApp account with Baileys is
  against WhatsApp's Terms of Service and can get the number banned. Keep volume
  low and consider a dedicated number.
- **Google News links** are redirect URLs (`news.google.com/rss/articles/...`).
- **Feed drift.** Feeds change or break. A failing feed is logged and skipped; it
  never aborts the run.

---

## License

MIT — see [LICENSE](LICENSE).
