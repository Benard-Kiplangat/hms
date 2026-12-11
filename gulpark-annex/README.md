# Gulpark Annex Rentals: PHP + SQLite backend

Needs PHP 8.0+ with `pdo_sqlite` and `fileinfo` (both are standard on cPanel hosts) and Apache with `mod_rewrite`.
Data lives in one SQLite file (`storage/gulpark.sqlite`); uploaded documents in `storage/uploads/`.

## Deploy
1. Upload this folder's contents to the site's web root (or a subdomain root).
2. Edit `src/config.php`: set `secret`, `admin_token`, `rent_single` (KSh per semester, one occupant), room names, `owner_email`, and turn on `mail_enabled` when mail works.
3. Make `storage/` writable by PHP (chmod 750 or 755 if the host needs it). The database and 18 rooms are created automatically on the first request.
4. Save your rental form as `apply.html` next to `index.php`. It is then served at `/apply` and sets the session cookie.
5. Add a cron job (every minute): `/usr/local/bin/php /home/USER/path/cron.php` to release expired room holds.
6. Open `/admin` and sign in with `admin_token`.
7. Better security: move `storage/` above the web root and update the two paths in `config.php`.

## Fixes needed in the form page
- **Murang'a:** the option reads `Murang &#39;a` (with a space) but the hierarchy key is `Murang'a`, so no sub-counties load. Change the option to `Murang'a`. The server accepts both.
- **Same origin:** the page calls `/apply/rooms`, `/apply/reserve` and `/apply` with relative paths. They must be on the same domain as this backend so the `gp_sid` cookie is sent. The hidden `customerSession` field is no longer used for identity (the page-level token was shared by all visitors).
- **Documents:** with `require_documents = true`, students must upload the admission letter and student ID, and others the national ID. Set it to `false` to make them optional.
- **PHP limits:** `.user.ini` raises upload limits to 6 MB per file and 14 MB per request. If your host ignores it, set `upload_max_filesize` and `post_max_size` in cPanel's PHP settings.

## Public endpoints
| Method | Path | Purpose |
|---|---|---|
| GET | `/apply/rooms` | Vacant rooms (ids are strings) |
| POST | `/apply/reserve` | Hold a room for 30 min and return the quote |
| POST | `/apply` | Submit the application (multipart) |
| GET / POST | `/apply/status` | Status page / JSON lookup by reference + phone |
| POST | `/apply/balance` | Submit the 25% balance code, or a corrected code |
| GET | `/receipt/{ref}/ack` and `/final` | Printable receipts (signed link) |

## Owner flow
1. Applicant submits with a payment code, status "Awaiting payment verification".
2. Owner checks the M-Pesa statement and clicks **Verify** with the amount received.
3. **Approve** (needs the first payment verified).
4. Applicant submits the balance code at `/apply/status`; Owner verifies it.
5. At 100% verified: **Issue final receipt**, then **Mark moved in**.
Reject/Cancel frees the room again.

## Quick test (replace the domain)
```
curl -c jar -b jar https://YOURDOMAIN/apply/rooms
curl -c jar -b jar -H 'Content-Type: application/json' -d '{"roomId":"1","occupants":1}' https://YOURDOMAIN/apply/reserve
curl -H 'X-Admin-Token: YOUR_TOKEN' https://YOURDOMAIN/admin/api/rooms
```

## Not included (next steps)
- County / sub-county / ward cross-checking on the server (county is validated against the 47 counties).
- Automatic payment matching with Daraja C2B (the manual code check is what the terms describe).
- SMS / WhatsApp messages (emails are queued in the `outbox` table).
- Real PDF files: receipts are print-ready pages; use "Print → Save as PDF".
