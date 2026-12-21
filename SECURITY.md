# Security Policy

## Supported Versions

This project is in active development. Security fixes are applied to the latest version only.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, as this could expose users before a fix is available.

Instead, email: **guna@posthive.co**

Include:
- A description of the vulnerability
- Steps to reproduce
- Potential impact
- Any suggested fix (optional)

You can expect an acknowledgement within 48 hours and a resolution timeline within 7 days for confirmed issues.

## Security Design Notes

- **Credentials are encrypted at rest** using AES-256-GCM. Platform tokens and passwords are never stored in plaintext.
- **`ENCRYPTION_KEY`** must be a 64-character hex string (32 bytes). Losing this key means losing access to all connected accounts.
- **`.env` files must never be committed** to version control. The `.gitignore` excludes them — do not override this.
- **Uploaded images** are served as static files. Do not store sensitive content via the upload endpoint.
- **Authentication** is handled via JWT (access + refresh tokens) with bcrypt password hashing. All API routes require a valid access token except login and register.
- **Workspace isolation is enforced by the API**, not by the database: every route authorizes the caller (`withAuth`) and scopes its queries to the caller's workspace. The API connects through Prisma with the role in `DATABASE_URL` (migrations use `DIRECT_URL`), not a Supabase `service_role` key.
- **Row Level Security (RLS)** is enabled (`ENABLE ROW LEVEL SECURITY`) on many tables, including the Plan the Quarter tables, with no policies and without `FORCE`. In PostgreSQL that denies all rows to roles that are not the table owner, not a superuser and without `BYPASSRLS` (for example Supabase's `anon` and `authenticated` roles), while the table owner and superusers bypass it. The API role is expected to be the table owner or a superuser, so RLS is no isolation between workspaces and the API would see no rows if it ran under a non-owner role. Verify the production role's attributes and that `DIRECT_URL` and `DATABASE_URL` use the intended roles when you deploy.
- **OAuth tokens** are encrypted before storage and refreshed automatically before expiry.
