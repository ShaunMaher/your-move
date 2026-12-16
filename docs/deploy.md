# Deploying

This page grows with the milestones; today it covers the Docker image, the `gmail` email provider and the Cloudflare Tunnel deployment (the proof of concept). The specification is
[`docs/spec/09-operations.md`](spec/09-operations.md).

## Configuration

Every variable is listed, with its rules, in [`.env.example`](../.env.example) and
[09 §1](spec/09-operations.md). The server refuses to start on invalid configuration, naming each
variable and rule but never a secret's value.

**On Docker, give secrets as files:** `NAME_FILE=/run/secrets/name` (Docker secrets) wins over
`NAME`, so secrets don't show up in `docker inspect`. The server also removes secrets from
`process.env` after reading them, before any game code loads. That guards against accidental
leaks (a library logging its environment, say), **not** against code that goes looking for
secrets: the process's original environment stays readable from `/proc/self/environ`. Secrets
given as files never enter the environment at all, which is why `*_FILE` is the recommended way.

Generate `APP_SECRET` with `openssl rand -base64 32`. **Rotating `APP_SECRET` is unsupported**
until the re-keying job described in 09 §1.1 exists: changing it silently empties the email
suppression list.

If you remove an installed game, also remove its `GAMES_<TYPE>_*` variables: a variable for a
game type that isn't installed refuses to start the server (09 §1.3).

## Docker

Images are built by CI for `linux/amd64` and `linux/arm64` and pushed to this project's container
registry from `main` and `v*` tags only. **Deploy by digest**, never by tag:

```yaml
image: registry.example.org/group/your-move/server@sha256:<digest from the pipeline>
```

Tags (`<commit>`, `v*`) are for humans; images aren't signed yet (08 §6), so the digest is what
ties a deployment to the pipeline that built it. Each image's labels name the commit
(`org.opencontainers.image.revision`) and the pipeline (`com.gitlab.ci.pipeline.id`,
`com.gitlab.ci.pipeline.url`), and a CycloneDX SBOM of each image is kept with the pipeline's
artifacts. Release notes recording digests arrive in M1.

The container runs as an unprivileged user, serves on port 8080, keeps its data in `/data`, and
works with a read-only root filesystem (`read_only: true` in compose, or `docker run --read-only`).
It starts with `node --disallow-code-generation-from-strings` and refuses to start if code
generation from strings turns out to be allowed. Its health check calls `/api/health`.

The database is one SQLite file, `DATABASE_PATH` (default `/data/app.sqlite`; an absolute path), in WAL
mode. At every start the server first validates its whole configuration, then takes the
single-instance lock, applies any new migrations (all in one transaction), and refuses to start if
a `lobby` or `active` game needs a game type or rules version this image doesn't install (02 §7.3).
Finish or cancel those games first; or, to accept that exactly those games become orphaned, start
with `ALLOW_ORPHAN_GAMES` set to the 12-character digest the refusal printed (a value left set
matches no later set, so it is safe to leave, though you should remove it). **Until M3 nothing
cancels an orphaned game**: it keeps its state, and M3 adds the `409 GAME_UNAVAILABLE` answer and the
sweep that cancels it. The server also refuses a database that a newer image has migrated (or
whose applied migration was edited): roll forward, or restore a backup.

Run one container per database file: a second one on the same file refuses to start (it finds the
first one's lock on `<DATABASE_PATH>.lock`, which the operating system releases when that process
exits, even after a crash).

The database, its `-wal`/`-shm` files and the lock file are created readable by the server's user
only (0600), and the image makes `/data` 0700. A named Docker volume inherits that. With a **bind
mount** the host directory's own permissions apply: make it owned by the image's `node` user (UID 1000) and mode 0700, and don't put it where other host users can read it. The server logs a warning at startup while the database directory has any group or other permission bits.

To build and try it locally:

```sh
docker build -f apps/node/Dockerfile -t your-move-server .
docker run --rm --read-only -p 127.0.0.1:8080:8080 \
  -e PUBLIC_URL=https://play.example.org -e APP_SECRET="$(openssl rand -base64 32)" \
  -e EMAIL_PROVIDER=smtp -e SMTP_URL=smtp://mail.example.org:587 \
  -e EMAIL_FROM=no-reply@example.org -e OPERATOR_CONTACT=ops@example.org \
  your-move-server
curl http://127.0.0.1:8080/api/health
```

The server also runs the scheduled sweep itself, every 15 minutes (03 §8). It expires lobbies
nobody started within 14 days (clearing the addresses typed into them), gives an emailed invitation
to anyone who finished signing up with that address while the game was being created, and sends
the "It's your turn" email nudges: off by default, each person turns them on in Settings, and every
nudge carries a one-click unsubscribe link (05 §Email links). It sends at most 100 per run, 150 a
day across the instance (`LIMIT_NUDGE_EMAILS_PER_DAY`, so nudges can't use up the sender's daily
quota that sign-in codes need) and 10 a day to any one person
(`LIMIT_NUDGE_EMAILS_PER_USER_PER_DAY`); at the instance cap it stops with one
`NUDGE_EMAILS_PER_DAY` alert in the log per day and the rest wait.

The sweep also finishes account deletions a request couldn't (a child profile's games, an adult
whose children go first; 04 §Account deletion). While any account is still waiting a day after its
deletion started, the log carries one `account_deletion_stalled` alert a day with how many are
waiting: a game whose step keeps failing is the usual cause, and the `warn` lines "account
deletion's game step failed" name the error's class.

Inviting an address with no account sends it an invitation email from the configured provider,
with a one-click unsubscribe. Those emails are capped too (06 §6.6, 08 §4): per inviter 5 a day
and 20 in 30 days (2 a day for an account under a week old with no finished game against anyone),
where every typed address counts, existing players' included; 3 in 30 days to any one address; and
100 a day across the instance (`LIMIT_INVITE_EMAILS_*`). Over a cap the seat is still created and
nothing is sent, and the instance cap logs one `INVITE_EMAILS_GLOBAL_DAY` alert a day while it is
reached.

A lobby's creator can also make a join link, `PUBLIC_URL/join#<token>`, to share in a group chat
(06 §6.8). The token is in the URL's fragment, which browsers never send, so it reaches no proxy,
tunnel or server log; the server stores only its SHA-256, and the sweep deletes links once they
expire (7 days at most). Nothing needs configuring. Lookups and joins are limited to 30 an hour per
person and 60 an hour per client address (`LIMIT_JOIN_LINK_USER_HOUR`, `LIMIT_JOIN_LINK_IP_HOUR`),
and a creator makes at most 20 links a day (`LIMIT_JOIN_LINKS_CREATED_USER_DAY`). The per-address
limit needs the real client address, as sign-in does (`TRUST_PROXY`, 08 §4.1).
An operator whose people share an address (a school, a carrier's NAT) should raise
`LIMIT_JOIN_LINK_IP_HOUR`: families joining one game from one network can reach 60 an hour. A wrong
`TRUST_PROXY` makes every request come from the proxy's address, which turns this limit into an
instance-wide cap of 60 an hour for everyone. The default stays 60.

The Cloudflare Tunnel compose file is below; the Caddy one arrives in M4 (09 §4).

## Email through Gmail

The proof of concept sends sign-in codes with the `gmail` provider (09 §2, Q2): a dedicated user
in your Google Workspace domain, an OAuth client that is **Internal** to the domain, and a refresh
token that can do one thing, send mail as that user. There is no domain-wide delegation and no app
password. You do the steps below once. `<your Workspace domain>` stands for your domain; use your
own wherever you see `example.org`.

1. **The sender user.** In the Google Admin console create a user such as
   `no-reply@example.org`, used for nothing else and never signed in to after step 3. Turn on
   2-Step Verification for it, turn off IMAP and POP for it, and set up a regular purge of its
   _Sent_ folder (Gmail keeps a copy of every message it sends; purged messages stay in Trash for
   30 days, and a Vault hold keeps them longer, so the privacy page's retention statement,
   `PRIVACY_RETENTION`, must allow for both, 08 §5).
2. **DNS.** The sending domain must have SPF, DKIM and DMARC. For a Workspace domain they usually
   exist; check them before go-live (an Admin console "Authenticate email" page, or
   `dig TXT example.org`, `dig TXT google._domainkey.example.org`, `dig TXT _dmarc.example.org`).
   Without them sign-in codes land in spam.
3. **The OAuth client.** In a Google Cloud project owned by the Workspace organisation, enable the
   **Gmail API**. Under _Google Auth platform_ set the audience to **Internal**, and add the single
   scope `https://www.googleapis.com/auth/gmail.send` (plus the default `openid` and `email`). Create an
   OAuth client of type **Desktop app**: a Web client wants every redirect address registered in
   advance, and the helper in the next step listens on a random loopback port. Download its client
   id and client secret.
4. **Keep the secrets in files.** Choose a directory only you can enter, outside the repository
   (the same one the tunnel deployment uses, `SECRETS_DIR` below), and put the client id and
   secret in their own files. Create the directory as yourself, mode 0700 (with `sudo`, make it
   yours, never root's):

   ```sh
   umask 077
   sudo install -d -o "$USER" -m 0700 /srv/secrets   # or: install -d -m 0700 "$HOME/secrets"
   printf '%s' '<client id>' > /srv/secrets/gmail_client_id
   printf '%s' '<client secret>' > /srv/secrets/gmail_client_secret
   ```

5. **Get the refresh token** with the helper, on a machine that has this repository checked out
   (`mise install`, `pnpm install`) and a browser:

   ```sh
   GMAIL_SENDER=no-reply@example.org \
   GMAIL_CLIENT_ID_FILE=/srv/secrets/gmail_client_id \
   GMAIL_CLIENT_SECRET_FILE=/srv/secrets/gmail_client_secret \
   pnpm gmail:authorize --out /srv/secrets/gmail_refresh_token
   ```

   It prints an address. Open it in a browser and **sign in as the sender user** (not as an
   administrator: the helper refuses a token for any other account, and revokes it). Accept the
   request to send email. The browser is redirected to `http://127.0.0.1:<port>/callback`, which the
   helper is listening on, so run it on the machine where you open the browser. It then checks
   that the granted scopes are exactly `openid`, `email` and `gmail.send` and that the sign-in
   was the sender's own, and writes the refresh token to the `--out` file (mode 0600, which must not
   exist yet and must be outside the repository and any Git working tree). It never prints the token. If it fails,
   nothing is written and the token is revoked; if the revocation itself fails it says so, and you must
   remove the app's access in the sender account's security settings.

6. **Give the server the values** as the secrets `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`
   and `GMAIL_REFRESH_TOKEN` (files, below), and set `GMAIL_SENDER` (the sender's address) and
   `EMAIL_FROM` (`"Example Games" <no-reply@example.org>`; the address must be the same one as
   `GMAIL_SENDER`, or the server refuses to start). On Cloudflare Workers the three
   secrets go up with a deploy (`--secrets-dir`, "Cloudflare Workers" below).

To **revoke** (a leaked file, a retired instance), remove the app's access in the sender user's
Google account (Security, _Third-party apps with account access_) or delete the OAuth client, then
repeat steps 5 and 6. A stolen refresh token can only send mail as the sender user: it can't read
any mailbox and it can't act as anyone else. A stolen client secret additionally lets someone start
consent flows for users in your domain, so keep it as secret as the token.

At startup the Node server refreshes the token once and refuses to start if its scope is anything
but `gmail.send` or it belongs to another account. It still starts when Google is unreachable or
has revoked the token (sign-in can't succeed then, but the rest of the app works), and says so in
the log. The logs name these alerts (each an `error`-level line with an `alert` field; none ever
holds an address, a code or a token):

| `alert`                      | Meaning and what to do                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `email_credentials_rejected` | Google refused the refresh token (revoked, or the OAuth client was deleted): redo steps 5 and 6                                |
| `email_token_failed`         | Google couldn't be reached or answered unexpectedly: check outbound access and Google's status                                 |
| `email_token_scope`          | The token's scopes aren't exactly `openid`, `email` and `gmail.send`: revoke it and redo step 5                                |
| `email_token_account`        | The token isn't `GMAIL_SENDER`'s verified account for this client (or has no `id_token`): revoke it, redo step 5 as the sender |
| `email_send_failed`          | One message wasn't sent (`status` is Gmail's HTTP status where there is one)                                                   |
| `email_provider_unavailable` | `EMAIL_PROVIDER` names a provider that isn't built: nothing is sent                                                            |

Gmail allows a paid Workspace user 2,000 messages in any 24 hours (500 on a trial). The instance's
email caps (sign-in codes 500 a day, invite emails 100, nudges 150, household notices 100) can each
send up to twice their figure in the 24 hours around midnight UTC, so together at most 1,700, and
the server refuses to start if `LIMIT_*` overrides could take that past `EMAIL_DAILY_QUOTA` (2,000
for `gmail`). On a trial set `EMAIL_DAILY_QUOTA=500` and lower the caps to fit, e.g.
`LIMIT_OTP_EMAIL_GLOBAL_DAY=150`, `LIMIT_INVITE_EMAILS_GLOBAL_DAY=50`,
`LIMIT_NUDGE_EMAILS_PER_DAY=40` and `LIMIT_HOUSEHOLD_NOTICE_EMAILS_GLOBAL_DAY=10` (2 × 250 = 500);
the tunnel compose file passes these five through from its env file, empty meaning the defaults.
The household notices' cap counts whether or not `CHILD_PROFILES` is on (alpha A33), so an
instance that set the other three for a trial must lower it too, or it won't start. Use the sender
user for this instance only. The `smtp` provider pointed at Google's SMTP relay with the same
Workspace user shares its quota but has no default one, so set `EMAIL_DAILY_QUOTA` there too. Move
to a transactional provider before the instance grows beyond friends and family.

## Web Push

"It's your turn" notifications on phones and browsers (Web Push, [03 §7](spec/03-architecture.md))
need a VAPID key pair, made once with

```sh
pnpm gen:vapid --out /srv/secrets
```

It writes `vapid_public_key` and `vapid_private_key` as new 0600 files in that directory, which
must be outside the repository and any Git working tree; it never overwrites a file and never
prints the private key. Give them to the server as `VAPID_PUBLIC_KEY_FILE` and
`VAPID_PRIVATE_KEY_FILE`, with `VAPID_SUBJECT` set to a `mailto:` address (or `https://` URL) push
services can use to reach you. Without all three the server sends no pushes and the app says
so in Settings. The Node server refuses to start if the private key isn't the public key's.

**Keep the pair.** A new one makes every device's subscription unusable until the app replaces it
on its next launch. Outbound pushes go only to the browsers' push services (Apple, Google,
Microsoft, Mozilla), over the `egress` network.

On iPhone and iPad, notifications work only for the app added to the Home Screen (iOS 16.4 or
later); the app's Settings explain this and link to the install guide.

## Behind a Cloudflare Tunnel

[`apps/node/docker-compose.tunnel.yml`](../apps/node/docker-compose.tunnel.yml) is the
proof-of-concept deployment (09 §4, Q6): the app and `cloudflared`, with nothing published on the
host and no inbound firewall rule. TLS ends at Cloudflare, which forwards `CF-Connecting-IP`, and
the app trusts it only from the tunnel's own address.

- `front` is an **internal** network (no route out) holding only the app and `cloudflared`; its
  subnet is pinned to `172.30.99.0/28`, `cloudflared` has the pinned address `172.30.99.2` and the
  app `172.30.99.3`. The Docker host has an address on `front` too (the bridge gateway,
  `172.30.99.1`), so the app's `TRUST_PROXY_PEERS` is exactly `172.30.99.2/32` (the
  container's own health check needs no client address, so loopback is not trusted), not the subnet. A request from any other address, or without a
  valid `CF-Connecting-IP`, is answered `400` on every route that needs the client's address, and
  `X-Forwarded-For` is never read. If you change an address, change `TRUST_PROXY_PEERS` and the
  tunnel's route to match.
- The app is reachable on `front` as **`app-front`**, an alias that exists only there. The
  tunnel's route must use it (`http://app-front:8080`): Docker also resolves the service name
  `app` to the app's `egress` address, so `cloudflared` would reach the app from an address
  outside `TRUST_PROXY_PEERS`, and every request would be answered `400` (the health check still
  passes, since it needs no client address).
- Each container's log is capped (`json-file`, 3 files of 10 MB) and each has a process and memory
  limit, so a fault can't fill the host's disk or take the host down.
- Keep `cloudflared` at its default log level: at `debug` it logs request URLs, and the unsubscribe
  link's `?t=` token (which never expires) would land in its log (09 §5). The same goes for any
  log in front of the server: it must not keep the query string of `/api/v1/email/unsubscribe`.
  The server itself logs the route pattern only.
- `egress` is an ordinary bridge for outbound calls: Gmail, and the tunnel to Cloudflare.
- Every secret is a Docker secret read through `<NAME>_FILE`; the tunnel token is read with
  `--token-file`. None appears in `docker inspect`.

**Prepare**

1. **The tunnel.** In the Cloudflare dashboard (_Zero Trust_, _Networks_, _Tunnels_) create a
   tunnel of type Cloudflared and copy its token (the long string after `--token` in the command
   the page shows; keep only the token). Add one **public hostname**, `<hostname>` on a domain in
   your account, with service type HTTP and URL `app-front:8080` (not `app:8080`, see above). Add nothing else: no other hostname
   and no catch-all rule, so the tunnel can reach only the app.
2. **Pseudo IPv4.** In the zone's _Network_ settings turn **Pseudo IPv4 off**, or set it to "Add
   header" (never "Overwrite", which puts made-up addresses in `CF-Connecting-IP` and ruins the
   per-address limits, 08 §4.1). Optionally put a Cloudflare Access policy in front of the whole
   hostname while you test.
3. **The secrets files** (`SECRETS_DIR`, outside the repository). Create the directory as
   yourself with mode 0700 (the directory's mode is what keeps other users out). Docker mounts each
   file with its host permissions, and the app runs as UID 1000 and `cloudflared` as 65532,
   neither of whom is you, so the files must be world-readable (0444): the `chmod` is the **last**
   step, after every file exists, including `gmail_refresh_token` from the Gmail section and the
   two VAPID key files from `pnpm gen:vapid`.

   ```sh
   umask 077
   sudo install -d -o "$USER" -m 0700 /srv/secrets   # or: install -d -m 0700 "$HOME/secrets"
   openssl rand -base64 32 > /srv/secrets/app_secret      # never rotate it (below)
   printf '%s' '<tunnel token>' > /srv/secrets/tunnel_token
   # gmail_client_id, gmail_client_secret and gmail_refresh_token: "Email through Gmail" above
   pnpm gen:vapid --out /srv/secrets    # vapid_public_key, vapid_private_key ("Web Push" below)
   chmod 0444 /srv/secrets/*    # last step before `up`; run it again after adding or replacing a file
   ```

4. **The settings.** Copy [`apps/node/tunnel.env.example`](../apps/node/tunnel.env.example) to a
   file outside the repository and fill it in: `PUBLIC_URL=https://<hostname>`, `SECRETS_DIR`,
   `OPERATOR_CONTACT`, `EMAIL_FROM`, `GMAIL_SENDER`, `VAPID_SUBJECT`, `PRIVACY_RETENTION` (the
   privacy page's statement of how long logs, backups and the _Sent_ folder's copies are kept;
   allow for the 30 days purged mail stays in Trash) and optionally `APP_NAME`, `ADMIN_EMAILS` and
   `SOURCE_URL` (an https URL such as `https://example.org/you/repo`, with no credentials, query or
   fragment: it shows a "Fork me" ribbon on the landing page and a source link in the menus; unset,
   neither appears).
5. **The image**, by digest: the `publish:image` job of the pipeline that built the commit you
   want prints it. Put it in the settings file as `APP_IMAGE=<registry>/<project>/server@sha256:<digest>`,
   and `docker login` to the registry first if it is private.

**Upgrading a deployment from before Web Push** (alpha A8): run `pnpm gen:vapid --out <your
SECRETS_DIR>`, run `chmod 0444` on the secret files again, add `VAPID_SUBJECT` to your settings
file, then `docker compose … up -d`; the compose file refuses to start without them.

**Run**

```sh
docker compose -f apps/node/docker-compose.tunnel.yml --env-file /path/to/tunnel.env up -d
docker compose -f apps/node/docker-compose.tunnel.yml --env-file /path/to/tunnel.env ps    # both healthy
docker compose -f apps/node/docker-compose.tunnel.yml --env-file /path/to/tunnel.env logs app
```

The log shows `listening` and, with the gmail provider, no `email_*` alert. Then open
`https://<hostname>/api/health` from another machine, and sign in. To update, change `APP_IMAGE`
to the new digest and run `up -d` again; the app applies new migrations at start (and refuses to
start on a database a newer image has migrated, so keep a backup before an update).

**Measuring usage.** To see how many requests a game costs (the input to the Workers cost model,
roadmap "Workers cost model"), feed the app's request log to the usage report. It reads only the
JSON request lines (route, method, status, time; no personal data) and prints requests per route
and estimates per move, per game and per player per day, with its assumptions, and a comparison
with the Workers Free plan's daily request limit. It fetches nothing and logs nothing:

```sh
docker compose -f apps/node/docker-compose.tunnel.yml --env-file /path/to/tunnel.env logs --no-log-prefix app \
  | pnpm ops:usage --players 2        # or: pnpm ops:usage app.log; add --json for machine output
```

`--players` is the number of active players, which the log cannot tell. Retention is whatever
Docker keeps, so a short log gives rough rates.

**Reading feedback.** What players send from the app's _Send feedback_ screen (problems and ideas,
alpha A28) is stored in the database's `feedback` table. Read it from a **fresh copy** of the
database, taken just before you read it, never the live file and never an old backup: an old
backup can bring back feedback from people who have deleted their accounts since. Take the copy
with SQLite's backup API or `VACUUM INTO`, which give a consistent file even while the app runs;
don't copy the files by hand (the command warns if it finds a non-empty `-wal` file beside the
copy, whose last writes it would not read). With the Docker deployment, the app container's own
Node can do it, into its `/tmp`, and you stream the copy out:

```sh
COMPOSE="docker compose -f apps/node/docker-compose.tunnel.yml --env-file /path/to/tunnel.env"
$COMPOSE exec -T app node -e 'const { DatabaseSync } = require("node:sqlite"); new DatabaseSync("/data/app.sqlite", { readOnly: true }).prepare("VACUUM INTO ?").run("/tmp/feedback-copy.sqlite")'
umask 077   # the copy holds the whole database: readable by you alone
$COMPOSE exec -T app cat /tmp/feedback-copy.sqlite > feedback-copy.sqlite
$COMPOSE exec -T app rm /tmp/feedback-copy.sqlite
```

The command names each sender by a **reporter reference** made with a key that only you hold, so
nobody who reads your issue tracker can work out who sent what, even someone who plays with them
and knows their user id. Make the key once and keep it outside the repository and the deployment
(the server never needs it), for as long as references should keep matching:

```sh
openssl rand -base64 32 > ~/.config/your-move/reporter.key
chmod 600 ~/.config/your-move/reporter.key
```

The command refuses to run without it, with a key shorter than 32 bytes, or with a key file that
anyone but you can read. Then:

```sh
export FEEDBACK_REPORTER_KEY_FILE=~/.config/your-move/reporter.key   # or --reporter-key-file <path>
pnpm ops:feedback /path/to/feedback-copy.sqlite                    # everything, oldest first
pnpm ops:feedback /path/to/feedback-copy.sqlite --since 2026-11-28T00:00:00Z
pnpm ops:feedback /path/to/feedback-copy.sqlite --since <feedback id> --json   # one JSON object a line
```

It opens the file read-only and writes nothing beside it (it works on a read-only directory too),
so it can neither change nor migrate it, and prints each item's id, time, kind (`bug` or `idea`),
the screen pattern it was sent from (e.g. `/g/:id`), the app version, the browser's user agent,
the text, and the reporter reference: the same for every item one person sends, naming no one. It
never prints an email address or display name, and escapes control, direction-changing and
stacked combining characters so a message can't play tricks on your terminal. `--since` takes an
ISO time, or the id of the last item you have already handled (an id it doesn't know is an error).
Copy items into an issue tracker that only the people who run the instance can read, without
anything that identifies the sender; that is what the privacy page tells players. Delete the copy
when you're done: it holds the whole database.

**Check it** (the acceptance checks for this deployment; the settings they rely on are also tests in CI,
`apps/node/src/tunnel-compose.test.ts`):

- `docker compose ... config` shows no `ports:` on either service, and `docker inspect <app>`
  shows no port bindings;
- the routing, scripted: with the stack up, run
  `COMPOSE="docker compose -f apps/node/docker-compose.tunnel.yml --env-file /path/to/tunnel.env" PUBLIC_URL=https://<hostname> apps/node/scripts/check-tunnel-routing.sh`.
  It sends a sign-in request from `cloudflared`'s own network namespace to `http://app-front:8080`
  (must not be `400`), the same request to `http://app:8080` (must be `400`) and one from the
  Docker host (must be `400`). On rootless Docker the host cannot reach container networks
  directly (they live in rootlesskit's network namespace), so the host request goes through
  `nsenter -U --preserve-credentials -n -t <pid>`, the pid read from
  `$XDG_RUNTIME_DIR/dockerd-rootless/child_pid`; if that namespace cannot be entered the check
  fails, it is never skipped. It makes one email attempt, to an address that doesn't exist;
- a request to the app from any other address (for example from a container attached only to
  `egress`) gets `400` on `POST /api/v1/auth/otp/request`, and `200` on `GET /api/health`;
- a request on `front` without `CF-Connecting-IP`, or with only `X-Forwarded-For`, gets `400`;
- the container health check passes without `CF-Connecting-IP`;
- `docker inspect <app>` shows no secret value, and `docker exec <app> ls -l /run/secrets` lists
  the four files;
- the sign-in code arrives by email on a phone, with the code in the subject.

If every sign-in request is answered `400` while `/api/health` is fine, check that the tunnel's
route points at `app-front:8080`. If a container fails to start with a permission error on
`/run/secrets/...`, the final `chmod 0444` of step 3 was skipped, or a file was added after it.

**Things to know.** The app's port is reachable from the Docker host itself (a bridge network's
gateway is the host), but the host's address on `front` is not in `TRUST_PROXY_PEERS`, so a request
from it gets `400`. Anyone with Docker access on the host controls the whole stack anyway, so treat
the host as trusted and don't give other users Docker access: access to Docker on the host is
enough to impersonate the tunnel. Don't add private-network (CIDR) or WARP routes to this
tunnel: they would let other machines send requests from the tunnel's address, which the app
trusts to name the client. Data lives in the named volumes `data` and
`blobs`; backup documentation arrives with M4. Rotating `APP_SECRET` is unsupported (above).

## Cloudflare Workers

The app runs on Workers with a D1 database, on the Workers **Free** plan (09 §3 has its limits and
this build's headroom). Each environment (`beta`, `production`) is a Worker, a D1 database and a
hostname of its own. You set one up and deploy it the first time from your own machine. After that
you can go on by hand or let CI deploy it, which means trusting CI with a token that reaches your
whole Cloudflare account ("Later deploys by CI" below).

`<…>` marks what you fill in. Keep the real ids and hostnames out of the repository.

### Setting up an environment

You need the hostname's domain in the same Cloudflare account (an active zone), Node and pnpm
(`mise install`, `pnpm install`), and wrangler signed in: `pnpm --filter @your-move/worker exec
wrangler login`, or a `CLOUDFLARE_API_TOKEN` in the environment.

1. **Check the account.** It may have 5 Cron Triggers on the Free plan, over all its Workers, and each
   environment uses 2. Without 2 to spare the deploy fails at that step, with the Worker already
   live but no sweep.
2. **The database.** It prints the `database_id` you need below:

   ```sh
   pnpm --filter @your-move/worker exec wrangler d1 create your-move-beta
   ```

3. **The settings**, in a file outside the repository, one `NAME=value` a line. It takes the
   non-secret variables of [`.env.example`](../.env.example) that apply to Workers, and four that
   say where to deploy. A missing or unknown name, or a value the app wouldn't accept, is refused
   before anything happens; a game's own settings (`GAMES_*`) are checked by the rehearsal (step 5).

   ```sh
   CLOUDFLARE_ACCOUNT_ID=<account id>
   WORKER_NAME=your-move-beta
   D1_DATABASE=your-move-beta
   D1_DATABASE_ID=<database id>
   PUBLIC_URL=https://<hostname>
   OPERATOR_CONTACT=<address>
   EMAIL_PROVIDER=gmail
   EMAIL_FROM='"Your Games" <no-reply@example.org>'
   GMAIL_SENDER=no-reply@example.org
   VAPID_SUBJECT=mailto:<address>
   PRIVACY_RETENTION=<how long logs and backups are kept: 7 days each on the Free plan>
   ```

   The custom domain is `PUBLIC_URL`'s host. Put values holding double quotes in single quotes, as
   above. `EMAIL_PROVIDER` must be `gmail`, the only one that sends from Workers so far. Give each
   instance a Gmail sender of its own: the daily quota is the sender's, and each
   instance counts only its own mail ("Email through Gmail").

4. **The secrets**, one file each in a directory outside the repository, readable only by you. The
   names are the Docker secrets' names. Use new values, never another environment's:

   ```sh
   umask 077
   mkdir -p <secrets dir>
   openssl rand -base64 32 > <secrets dir>/app_secret   # never rotate it (above)
   pnpm gen:vapid --out <secrets dir>                   # vapid_public_key, vapid_private_key
   # gmail_client_id, gmail_client_secret, gmail_refresh_token: "Email through Gmail" above
   chmod 0600 <secrets dir>/*
   ```

   Keep a copy somewhere safe: Cloudflare never shows a secret again.

5. **Build and rehearse.** The rehearsal checks the settings and secrets, runs the orphan check and
   the migrations on a new local database, starts the built Worker on your machine with the settings
   (and made-up secrets) and checks what it answers, and stops before uploading anything. It sends
   nothing to Cloudflare, so do it again after every change of the settings:

   ```sh
   pnpm build
   pnpm cf:deploy --settings <settings file> --secrets-dir <secrets dir> --dry-run
   ```

   Build with `PUBLIC_URL` and `TURNSTILE_ENABLED` unset. The one build serves every environment;
   `pnpm dev:worker` replaces part of it, and `cf:deploy` then asks you to build again.

6. **The first deploy:**

   ```sh
   pnpm cf:deploy --settings <settings file> --secrets-dir <secrets dir>
   ```

   Before it changes anything, this deploy and every later one checks that the hostname, the Worker and
   the database are this environment's own, and stops if not:

   - **The hostname** belongs to another Worker, or isn't this Worker's and already resolves: the
     deploy would replace that DNS record, and with it whatever is served there (a tunnel, for
     example). A **wildcard** record (`*.<domain>`) also makes a free name resolve. To tell, look up a
     name nobody can be using: `getent ahosts <random letters>.<domain>`. If that answers, with the
     same addresses as your hostname, and the zone's DNS page in the dashboard lists no record for the
     hostname itself, the name is free. Addresses alone don't prove it: everything behind
     Cloudflare's proxy can have the same ones. Pass `--take-over-hostname` only when the name is
     free or is to be taken over. Once the Worker has the hostname, no deploy needs the flag.
   - **The Worker** named `WORKER_NAME` exists and doesn't use this database. Pass `--replace-worker`
     only if it is to be replaced.
   - **The database** the id belongs to isn't called `D1_DATABASE`, or holds another app's tables.
     Correct the settings; there is no flag for it.

   It ends with the smoke check, which waits up to about 5 minutes for a new hostname and its
   certificate. After a first deploy it can fail with `ENOTFOUND` although all is well: the name was
   looked up before it existed, and resolvers remember that for up to half an hour. If only the smoke
   check fails, run `pnpm cf:smoke --settings <settings file>` later: the deploy itself is done.

7. **Check what can't be checked from here:** sign in with an emailed code, play a move on two phones,
   and look at the Worker's logs in the dashboard. They must show only the app's own JSON lines, with
   no request headers, no query string and no raw path (a game's id in a URL, say, where the line's
   own `route` has `:id`) in anything Cloudflare adds to them, above all after opening an unsubscribe
   link and a game (09 §5). Open a line's full details to see. Do this before CI deploys. Note
   the "Worker Startup Time" the deploy printed.

### Later deploys by hand

`pnpm cf:deploy --settings <settings file>` deploys the current build. It keeps the Worker's secrets;
give `--secrets-dir` again, with only the files that changed, to replace some. It stops before
changing anything if live games would lose their engine (`--allow-orphans` lets the sweep cancel
them). `pnpm cf:migrate` applies the migrations alone. For any other wrangler command, write the
configuration out with `pnpm cf:config --settings <settings file> --out <file>` and pass it as
`--config`.

### Later deploys by CI

**Decide first whether you want this.** Cloudflare can't limit an API token to one Worker, database or
hostname. Whoever gets hold of the token CI uses can read and replace every Worker and D1 database of
the account, and probably (we haven't tried it) point any hostname in its zones at a Worker of theirs,
including one that serves a Docker instance through a tunnel. The runner that
deploys receives it, so runners shared with other jobs are the likely way to lose it (findings.md F-8, F-29). Your choices:

- accept that, as this project does for its beta, and give the token an expiry;
- give the environment a **Cloudflare account of its own**, with a domain that serves nothing else;
- or leave `DEPLOY_BETA` unset and keep deploying by hand.

CI does what you did by hand, with the settings as project variables. Set these up per environment,
and switch the beta on last, after the first deploy by hand and step 7's look at the logs. Removing
`DEPLOY_BETA` switches it off again:

| Variable                                                                                     | Environment                 | Protected | Masked |
| -------------------------------------------------------------------------------------------- | --------------------------- | --------- | ------ |
| `ENV_SCOPE_CANARY` = `beta` (below; **before** merging a change that adds the environment)   | `beta`                      | no        | no     |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `D1_DATABASE`, `D1_DATABASE_ID`             | `beta`, `production` (each) | yes       | yes    |
| `PUBLIC_URL`, `OPERATOR_CONTACT`, `GMAIL_SENDER`, `VAPID_SUBJECT`, and `ADMIN_EMAILS` if set | `beta`, `production` (each) | yes       | yes    |
| `WORKER_NAME`, `EMAIL_PROVIDER`, `EMAIL_FROM`, and any other setting in your settings file   | `beta`, `production` (each) | yes       | no     |
| `DEPLOY_BETA` = `true` (**last**: it makes `deploy:beta` exist)                              | All (`*`)                   | no        | no     |

Turn off _Expand variable reference_ for all of them, and write `EMAIL_FROM` without the single
quotes the file needs. `DEPLOY_BETA` can't be scoped to `beta`: GitLab decides whether a job exists
before the job has an environment. GitLab can mask a variable only from 8 characters of a limited
set, without spaces; if it refuses one marked _yes_, leave that one unmasked. The deploy command
keeps them all out of its own output and shows only a few harmless lines of wrangler's, so masking is
a second net. When a CI deploy fails and the log doesn't say why, run it by hand, where you see
wrangler's whole output.

- **The API token**: in the Cloudflare dashboard, _My Profile_, _API Tokens_, a custom token with
  exactly **Account · Workers Scripts · Edit** and **Account · D1 · Edit**, limited under _Account
  Resources_ to the one account, with a _TTL_ of at most a year. Make one per environment. To rotate
  it, create a new one, update the variable and revoke the old one.
- **`deploy:beta`** runs on every pipeline of `main` once all its gates are green. If `main` has moved
  on meanwhile it stops with a warning and leaves the deploy to the newer pipeline. Keep the project
  setting _Prevent outdated deployment jobs_ on as well, with _Allow job retries for rollback
  deployments_ under it, which rolling back needs.
- The job passes none of the flags above, so it stops when `PUBLIC_URL` or the database ids name
  something else's. To move an environment to another hostname, deploy it by hand once.
- **`deploy:production`** is started by hand on a `v*` tag's pipeline. Until `production` has its
  variables it fails and names them.
- The smoke check fails the job if the hostname doesn't serve the new build; the new version stays
  live, so look at once. Roll back if it is broken.

### Rolling back

Run an older tag's `deploy:production` job again (for the beta, revert on `main`, or check out the
older commit and deploy it by hand). It deploys that build's code and leaves the database as it is.
That works because migrations only ever add (09 §3), so a change that isn't additive has to be
spread over several releases. The limits:

- The job needs its pipeline's build artifacts, which expire after a week unless the project setting
  _Keep artifacts from most recent successful jobs_ is on (it keeps each tag's). Otherwise run the
  tag's `build:app` and `build:deployer` again first.
- The orphan check runs again: an older build that lacks a game installed since would orphan its live
  games, and stops.
- An older build refuses a setting it doesn't know: a `LIMIT_*` or `GAMES_*` variable added since
  stops it. Remove the variable first.
- _Prevent outdated deployment jobs_ also stops an older job that never ran: GitLab allows only the
  **retry** of a deployment that succeeded before, and only with the setting above. For any other
  tag, check it out, build and deploy it by hand.

To undo damage to the data itself, D1's Time Travel restores the database to any minute of the last 7
days (30 on Paid). It also undoes every move since:

```sh
pnpm --filter @your-move/worker exec wrangler d1 time-travel restore <database name> --timestamp <time, e.g. 2026-12-16T09:30:00Z>
```

## CI runners

The amd64 runner's CPU must offer **x86-64-v2 (SSE4.2)**: workerd's linux-64 build, which the
workerd tests run, fails at startup without it (an empty `jsg.Error` at isolate bootstrap). A VM
on the generic `qemu64` CPU model doesn't qualify; use the `host` CPU type (`host-passthrough`),
or at least an x86-64-v2 model. The shared runner's VM now does (2026-11-28), so the workerd tests
(the Worker contract suite, the D1 repository contract suite and the gmail redirect test) run in
the ordinary `test` job; the separate arm64 `test:worker` job they needed while it didn't is gone.
Caches are kept per architecture (`CACHE_ARCH`); `test:timing` writes the arm64 ones.

`test:timing` (the statistical sign-in timing suite, ADR 0006) measures on the arm64 runner, after
this pipeline's other arm64 job (the arm64 image build). Jobs of other pipelines can still share that runner while it
measures unless the runner's concurrency is 1; that is the operator's runner setting (`concurrent`
in its `config.toml`), and the repository doesn't record it. A shifted measurement on a busy runner
is a reason to re-measure, not to retry (ADR 0006).

The game kit's CPU budget (08 T25) is measured on the host running the kit, and the shared amd64
runner (a VM 2–3× slower than a developer laptop, often running several pipelines at
once) can't hold the 5 ms reference budget reliably. CI therefore sets one calibrated budget,
`KIT_CPU_BUDGET_MS` (20 ms, 4× the reference; a whole number from 1 to 50), in `.gitlab-ci.yml`'s
global variables, and every kit run in CI uses it: the testkit's `runKit` reads it whenever it
isn't given a budget, so the game packages' own kit tests in `pnpm test`, `games:verify` in
`pnpm build` (`build:app`) and the full kit in `test:games` all do, and the image build receives it
as a `--build-arg`. In CI, installed third-party games are checked at the calibrated budget too.
Developer machines keep the real 5 ms budget, enforced by every local `pnpm test` and
`pnpm games:verify` (and local Docker builds), so a slow engine still fails there. Measured on a
developer laptop (2026-11-24), the words engine's worst cases take 0.02 ms median and under 0.1 ms
at the 99th percentile; budget failures on the runner are pauses (garbage collection, a busy
host), not engine cost. Since 2026-11-28 every Node kit run times in the thread's CPU time and
takes the median of five runs per sample (02 §6.6), so a busy host no longer counts against a
game; half of the calibration's reason is gone. (That clock's resolution is the kernel's:
microseconds where it accounts CPU time precisely, otherwise one scheduler tick of 1–4 ms, coarse
against a 5 ms budget but not biased; on a 20 ms budget it hardly matters.) The other half stands: CPU time on the runner
is still 2–3× a laptop's (re-measured after its CPU model changed to `host-passthrough`, pipelines
82752 and 82775, 2026-11-28: the speed is unchanged), so the 5 ms reference doesn't fit it, and inside a VM a vCPU the
hypervisor takes away may still be charged to the running thread. The value stays 20 ms;
revisit it when the runner changes.

The `test` job has an explicit `timeout` of 55 minutes (ADR 0004). On the shared amd64 runner it
took 1414 s with the workerd tests and the words game's full kit, and 2048 s once the paths game's
full kit joined `games:verify` (2026-11-29). The full kit has since moved to `test:games`, so `test`
runs `pnpm test` alone: 1,951 s in pipeline 82926, and 1,454 s in 82932's retry, which ran largely
after the shards. With pairs installed it runs beside the eight shards, and under that contention the
runner stopped it at a 40-minute timeout twice (82932's first try and the first `main` pipeline after
it, 82946, both at 2,400 s and still passing). No run under that contention has completed, so 55
minutes (about 2.3 times 1,454 s) is provisional: set it from the first such run that finishes, or
re-measure it when the runner gains CPUs.
The job's first step fails at once with a clear message if the runner's CPU lacks SSE4.2.

**`test:games`** runs `pnpm games:verify` (the full game kit and every other check on each
installed game, 02 §6) in `parallel:` shards, `--shard "$CI_NODE_INDEX/$CI_NODE_TOTAL"`. Shard `i`
of `n` plays the option set and seat count combinations numbered `i-1`, `i-1+n`, … of every
installed game, with the seeds an unsharded run uses, so together the shards play exactly the
unsharded run's games; every check that plays no game runs in each shard. Each shard's log gives,
per package, the games and combinations it played, the whole run's number of combinations and a
fingerprint of their list, which is the same in every shard of one run. A newly installed game is
covered without a CI change, but re-measure the shards when one is installed and raise the count
if the slowest would take longer than about 20 minutes on the runner (the fit below).

Measured, with pairs installed (alpha A26, 2026-11-29; a 16-thread developer laptop, shards run one
after another): four shards took 276, 292, 283 and 286 s, and eight took 162, 189, 187, 208, 116, 98,
99 and 83 s (mean 143 s). The options and seat counts of each game fall unevenly on the shards (words
has two combinations, paths 35, pairs 20, the example game 16), so shards differ by 2×. The first real
run of the shards on the runner (pipeline 82926, without pairs, four shards at once) took 891, 880, 688
and 649 s against about 136, 134, 92–96 and 80–82 s locally. That fits **runner ≈ 303 s + 4.3 × local**
(it predicts 888, 879, 699 and 647 s): a fixed cost per shard (the workspace install and the builds)
plus kit work at about 4.3×, run beside `test`, the e2e jobs and the builds. The earlier 2.3× came from
one `test` job growing 634 s against 281 s locally, which was not concurrent kit work. On that fit,
four shards with pairs would take about 26 minutes each (303 + 4.3 × 292 s), so `test:games` runs
**8** shards, chosen because the split is uneven: the slowest, 208 s locally, is about 20 minutes on
the fit, and the shared `timeout` is 35 minutes, provisional until set from the first pipeline that
runs them (ADR 0004). Each shard also pays the fixed cost, so more shards give diminishing returns
(six would put the slowest nearer 25 minutes).
**Open:** only four shards were seen running together. Whether the runner runs eight at once is
unproven and is the operator's runner setting (`concurrent` in its `config.toml`); with fewer slots
the shards queue and the wall time grows to about 8 ÷ slots × 20 minutes. About 4 or more is advisable
for this 4-core VM. Re-measure when a game is installed: keep the slowest local shard near 200 s or
less. The jobs keep `TMPDIR` on tmpfs as `test` does, and the publish jobs need every shard.

The `test` job keeps its scratch files (temporary SQLite databases,
bundles) on tmpfs: `TMPDIR` points into `/dev/shm`. On the shared amd64 runner the disk is shared
with other jobs' image builds, and an fsync there can stall for hundreds of ms: tests that open a
real database file (each committing a dozen or more times while migrating) took 4–19 s instead of
milliseconds and hit Vitest's 5 s timeout. The test command's scratch files peak at about 7 MB
(measured 2026-11-25); the jobs refuse to start when `/dev/shm` has under 32 MB free (Docker's
default is 64 MB), so raise the runner's `shm_size` if they ever need more. Durability on a real
disk isn't what these tests check; the file modes, locks and migrations behave the same on tmpfs.

## CI settings and secrets

Our GitLab is Community Edition (no protected environments), so each secret is a variable that is
**masked, protected** (only `main` and protected `v*` tags receive it) **and scoped to one
environment**:

| Variable                                          | Environment  | Used by                                                                                                    |
| ------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| `RENOVATE_TOKEN`                                  | `renovate`   | the scheduled Renovate job (schedule variable `SCHEDULE_TASK=renovate`)                                    |
| `GITHUB_COM_TOKEN`                                | `renovate`   | Renovate's lookups of GitHub releases (mise tools, mise itself): a read-only token for public repositories |
| `RELEASE_DEPLOY_USER`, `RELEASE_DEPLOY_TOKEN`     | `release`    | `publish:packages`: a deploy token; it needs only `write_package_registry`                                 |
| `RELEASE_REGISTRY_USER`, `RELEASE_REGISTRY_TOKEN` | `release`    | `publish:image`: a Maintainer-role project access token for the container registry only (below)            |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`   | `beta`       | `deploy:beta`: the token, and the account it deploys to ("Cloudflare Workers" above)                       |
| `D1_DATABASE`, `D1_DATABASE_ID`                   | `beta`       | `deploy:beta`: the database's name and id                                                                  |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`   | `production` | `deploy:production`, once the environment is set up                                                        |
| `D1_DATABASE`, `D1_DATABASE_ID`                   | `production` | `deploy:production`, as for `beta`                                                                         |

**The release registry token** (`RELEASE_REGISTRY_TOKEN`, with the token's bot user name in
`RELEASE_REGISTRY_USER`) is a project access token with the **Maintainer** role and only the
`read_registry` and `write_registry` scopes (no `api`). It exists because the protected container
repository rule (`applications/your-move*`, push = Maintainer, delete = Owner) refuses deploy
tokens, which have no role. It can push or overwrite any image in this project's container registry
(including `v*` tags) and nothing else; deletion is reserved to Owner by the protection rule. It
can't call the API, push code or publish packages (findings.md F-9). Our CE version's npm package
protection rule takes no delete level. Both publish jobs share the `release` environment, so
`publish:packages` also receives this token until M1 gives them separate scopes (findings.md F-8).
To rotate it before the expiry date shown in the project's access-token settings, create a new token
with the same name, role and scopes, update both variables, then revoke the old one. The release
deploy token holds only `read_package_registry` and `write_package_registry`; rotate it the same
way.

`publish:packages` adds only the `@your-move` registry to the repository's `.npmrc`. pnpm ignores
credentials in a repository-controlled `.npmrc` that name an environment variable, so the job
writes the deploy token to a user-level npm config in the job container's `/tmp` (outside the
checkout, so no artifact or cache can include it) with the `printf` builtin and mode 0600, points
pnpm at it with `NPM_CONFIG_USERCONFIG`, and deletes it in `after_script`. A test
(`scripts/src/ci/npm-credentials.test.ts`) fails if any job writes a credential into the
repository's `.npmrc`.

**`publish:packages` is manual for now** (issue #12). GitLab's protected npm packages refuse the
deploy token (`Package protected`): deploy tokens have no role, and project access tokens can't be
scoped to the package registry. Nothing is published until the release-path decision in M1.

The nightly OSV scan is a schedule with `SCHEDULE_TASK=nightly`. Every merge request pipeline runs
one job per environment that declares that environment, prints whether each of these variables is
set, and fails if any is. Its list of variables and environments is kept equal to this table by a
test (`scripts/src/ci/no-secrets-on-mr.test.ts`), so add a new secret to both.

So that check can't pass just because a job never received its environment's variables, each
environment also has an **`ENV_SCOPE_CANARY`** variable: **not** protected, not secret, scoped to
that environment, with the environment's name as its value (`release`, `renovate`, `beta`,
`production`). Each job first requires `ENV_SCOPE_CANARY` to equal its environment's name, and
fails otherwise, on every merge request. Keep all four; add one for any new environment **before**
the change that adds it to the job is pushed.

The project setting **"Use separate caches for protected branches" must stay on**: it keeps caches
written by merge-request pipelines out of the pipelines that hold the release credentials.
