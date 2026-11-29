# Restoring the accounts database

The accounts, plans and usage live in one SQLite file on the server's volume: `/app/data/out/accounts.db`. Two kinds
of copies exist:

- **Fly's volume snapshots**, daily, kept 5 days (`flyctl volumes snapshots list -a tulpar`).
- **Tulpar's own nightly backup** to Cloudflare R2 (web/src/backup.ts): bucket `tulpar-backups`, objects
  `accounts/day-01.db.gz` … `accounts/day-31.db.gz` (one per day of the month) and `accounts/latest.db.gz`. Each
  run is logged on the server as `{"event":"backup","ok":true,…}`; a failure as `"ok":false` with the reason.

## When to restore

Only when the database on the volume is lost or damaged. A restore puts the accounts back as they were at the
backup: sign-ups, plan changes and usage since then are lost (at most a day), so check Stripe for subscriptions that
changed after it (each customer's next subscription event sets the plan again from Stripe).

## How

1. Download the copy: Cloudflare dashboard → R2 → `tulpar-backups` → `accounts/latest.db.gz` (or a given day) →
   Download.
2. Unpack it: `gzip -d latest.db.gz`, which gives `latest.db`. Check it opens:
   `sqlite3 latest.db "select count(*) from accounts"` (or `node -e` with `node:sqlite`).
3. Stop new generations from the admin dashboard (Pause), so nothing writes while you swap.
4. Put it on the volume as `accounts.db`, in place of the damaged file:
   `flyctl ssh sftp shell -a tulpar` → `put latest.db /app/data/out/accounts.db.restored`, then
   `flyctl ssh console -a tulpar -C "sh -c 'cd /app/data/out && mv accounts.db accounts.db.damaged; rm -f accounts.db-wal accounts.db-shm; mv accounts.db.restored accounts.db; chown node:node accounts.db'"`.
5. Restart: `flyctl machine restart -a tulpar`. Resume generations from the dashboard.

Practise it once on a copy before you need it: steps 1–2 on your own machine are enough to know the backup is good.
