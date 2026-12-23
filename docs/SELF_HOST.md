# Install and run irl yourself

For one operator with one Linux server and Docker. The steps were followed on 2026-12-22 in a clean copy with invented secrets; only the project name, ports, image name and the backup and passphrase paths differed ([what was checked](evidence/p08.md)). Not checked: a real Google sign-in, a real domain with TLS, another processor type, or a second computer.

## What you get, and what you do not

- Works without any paid service: Google sign-in, private and shared scopes, hand-entered and CSV counts, all analytics, export, backup.
- **Automatic collection from X does not work yet.** You can save an X login; nothing is read with it. LinkedIn and Instagram are not available.
- AI reports are optional and off. They cost money at the provider you choose, and are refused for data collected from a platform.
- irl never buys credits and never tops up a balance.
- No license has been published for this repository yet. See [distribution status](DISTRIBUTION.md) before you pass it on.

## You need

- Docker with Compose 2.24 or newer, 2 GB of free memory and 8 GB of free disk for the build.
- A Google Workspace domain. Private `@gmail.com` accounts have no hosted domain and cannot sign in.
- For anything but `http://localhost`: a domain name and a TLS proxy.

## Install

1. Get the source and create the settings file:

~~~sh
cd irl/deploy
cp .env.example .env
chmod 600 .env
~~~

2. Fill in the secrets and the time. This writes the empty ones for you and leaves filled ones alone. Never change `POSTGRES_PASSWORD` or the credential key here once the installation has started: the database keeps its first password, and saved logins need their key.

~~~sh
sed -i "s|^POSTGRES_PASSWORD=$|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^SESSION_SECRET=$|SESSION_SECRET=$(openssl rand -base64 48 | tr -d '\n')|; s|^CREDENTIAL_ENCRYPTION_KEY=$|CREDENTIAL_ENCRYPTION_KEY=$(openssl rand -base64 32)|; s|^INSTALLATION_DEPLOYED_AT=$|INSTALLATION_DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)|" .env
~~~

3. **Set up Google sign-in.** In the Google Cloud console of your Workspace organisation, create an OAuth client of type "Web application". Choose the user type "Internal" on the consent screen. Add one redirect address: your `APP_BASE_URL` followed by `/api/v1/auth/google/callback`, for example `https://irl.example.com/api/v1/auth/google/callback`. Put the client id, the client secret and your domain in `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ALLOWED_HOSTED_DOMAINS`. The domain is the Workspace domain itself, not an email address.
4. Set `APP_BASE_URL` to the address people will open.
5. Build and start:

~~~sh
docker compose up -d --build
docker compose ps
curl -s http://localhost:3001/api/v1/ready
~~~

`ready` answers `"status":"ready"`. Open `APP_BASE_URL` and sign in. Each person gets a private Personal scope and can create a workspace; whoever creates it is its owner. There is no administrator account.

**With a domain:** let your TLS proxy pass everything to `127.0.0.1:3000`. Do not publish port 3001 or PostgreSQL. The proxy's access log should leave out query strings and `/invites/` addresses, because they hold one-time secrets.

## Use it at no cost

On the Accounts page, use "Add an account by hand". Then "Add a post": paste a link or the text, give the publish time in your own time zone (older posts are fine), and add the first counts if you have them. "Update counts" takes new counts for many posts at once and marks the posts that are due for a comparable reading. Follower counts go in on the Audience or Accounts page.

A mistyped number can be corrected on the page of the post; the first value stays on record. A reading entered by mistake can be withdrawn. Removing a post takes it out of every list and total, but its record stays until the whole scope is erased.

You can also load a CSV file of at most 1,000 rows. Its first line names `post_id,observed_at,observation_key` and at least one count: `likes`, `replies`, `reposts`, `impressions`, `quotes` and `bookmarks` for X, the first four for LinkedIn, and `likes`, `replies` (comments), `reposts`, `views`, `reach`, `shares` and `saves` for Instagram. Older files still work.

All of these counts are marked as self-reported. Two readings of a post give a speed; ten earlier posts at the same age give a comparison.

## Optional parts

**X login.** Create an app in the X developer console with read permission and the callback address `APP_BASE_URL/api/v1/oauth/callback`. Set `X_CLIENT_ID` and `X_CLIENT_SECRET`, then `docker compose up -d`. This only saves an encrypted login. Reading your own profile and newest posts is a separate switch, has never been tried against X, and needs free credits: follow the [operator X runbook](SECURITY_AND_OPERATIONS.md#operator-x-runbook). Do not buy X credits for irl today.

**AI reports.** One provider and one key serve the whole installation. A key alone sends nothing: a second switch, a price list and limits are needed too. Follow the [operator AI runbook](SECURITY_AND_OPERATIONS.md#operator-ai-runbook).

## Where data lives

Everything is in PostgreSQL, in the volume `irl_irl-postgres` (project name, then volume name). The containers hold nothing. `docker compose down` keeps the volume; **`docker compose down -v` deletes all data.** Settings and keys are only in `deploy/.env`: copy that file to a safe place that does not hold the backups.

## Back up

Steps, limits and the restore are in [Backup and restore](SECURITY_AND_OPERATIONS.md#backup-and-restore).

Set it up **once**, on the first day. The second line keeps a passphrase that already exists, because earlier backups need it:

~~~sh
sudo install -d -m 700 /etc/irl /srv/irl-backups
sudo sh -c 'umask 077; test -e /etc/irl/backup-passphrase || openssl rand -base64 33 > /etc/irl/backup-passphrase'
printf 'BACKUP_DIRECTORY=/srv/irl-backups\nBACKUP_PASSPHRASE_FILE=/etc/irl/backup-passphrase\n' >> .env
~~~

Copy the passphrase to a place off this server, apart from the backups. Then, every time and from cron:

~~~sh
docker compose run --rm ops backup.sh /backups
~~~

Try a restore before you need one.

## Upgrade

1. Run the backup command above.
2. Get the new source. Compare `.env.example` with your `.env` for new names.
3. `docker compose up -d --build`. The migration step runs first; the API and the worker wait for it.
4. Check `ready` and one page.

There is no way back by starting the old version: it may not understand the new tables. Going back means restoring the backup with the old version. 

### When an upgrade stops

"reading(s) have more than one correction": two rows claim to replace the same reading. irl never writes this; it can only come from SQL. Nothing was changed, and irl does not choose for you. List them:

~~~sql
SELECT supersedes_snapshot_id AS reading, id AS correction, collected_at, likes, impressions FROM post_snapshots
WHERE supersedes_snapshot_id IN (SELECT supersedes_snapshot_id FROM post_snapshots GROUP BY 1 HAVING count(*) > 1) ORDER BY 1, 3;
~~~

Decide which correction is right. Make it follow the other one, so both stay on record and yours counts: `UPDATE post_snapshots SET supersedes_snapshot_id = '<other correction>' WHERE id = '<right correction>';`. Then let the step run again:

~~~sh
docker compose run --rm migrate pnpm --filter @ca/database exec prisma migrate resolve --rolled-back 20261223100000_manual_entry
docker compose up -d
~~~

**Once, for an installation made with Compose before 2026-12-22:**

- The project name was not fixed then. Without this step a new, empty database is started and yours only looks lost. Find the volume with `docker volume ls | grep irl-postgres`. The part before `_irl-postgres` is your project name, usually `deploy`. Before the upgrade, run `docker compose -p deploy down` with that name (never with `-v`), and add `COMPOSE_PROJECT_NAME=deploy` to `deploy/.env`.
- Settings now come from `deploy/.env`. Copy yours there; keep the same database password and keys.
- The new backup script needs the new tables. Take a plain dump first: `(umask 077; docker compose -p deploy exec -T postgres pg_dump -U irl -Fc irl > ~/before-upgrade.dump)`. It is not encrypted. `restore.sh` does not take it; to use it, run `pg_restore -U irl -d irl --no-owner` into an empty database with the old version. Delete it when the upgrade works.
- With a saved X login from before 2026-12-21, run the re-encryption below once.

This one-time path was written from the code and has not been run on a real older installation.

## Change the credential key

1. Move the current key to `CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS` as `id:key`. Set a new `CREDENTIAL_ENCRYPTION_KEY` and a new `CREDENTIAL_ENCRYPTION_KEY_ID`. Run `docker compose up -d`.
2. Re-encrypt until it says `remaining=0`:

~~~sh
docker compose exec worker pnpm --filter @ca/worker credentials:reencrypt
~~~

3. Then remove the old key from `.env` and run `docker compose up -d` again. Keep a copy until the last backup made with it is gone.

## When something is wrong

Start with `docker compose ps`, `docker compose logs --tail 50 api worker` and [Operator diagnosis](SECURITY_AND_OPERATIONS.md#operator-diagnosis). A container that restarts at once usually has a missing or wrong setting; the log names it, not its value.

- **"That Google account is not on an approved company domain":** the account's Workspace domain is not in `GOOGLE_ALLOWED_HOSTED_DOMAINS`.
- **Google shows `redirect_uri_mismatch`:** the redirect address in the Google console differs from `APP_BASE_URL/api/v1/auth/google/callback`.
- **Someone leaves the company:** Google does not tell irl. Remove them from each workspace, and end their access: `docker compose exec postgres psql -U irl -d irl -v email=person@example.com`, then `UPDATE users SET status = 'DEACTIVATED' WHERE email = :'email';`

The person who runs the server can read the database and the keys. Scopes are private between users, not from the operator. Say so to the people who use it.
