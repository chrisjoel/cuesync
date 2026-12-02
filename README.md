# CueSync

CueSync is a tool for pool halls in Cameroon. Prices are in FCFA (the Central African franc used on the tables).

The app you open is the **player** app: halls, a tournament board, a profile, and federation news. There is no manager button on that screen.

Open this page first. Then open [`docs/00-start-here.md`](docs/00-start-here.md) and follow it. That guide is the long beginner page. The other docs go deeper.

## Start the app (Windows PowerShell)

You need Node.js 22 or newer. In PowerShell, type one command, press Enter, then type the next. Do not join them with `&&`.

```powershell
corepack enable
pnpm install
pnpm --filter @cuesync/web dev
```

When Vite says it is ready, open this address in the browser:

http://localhost:5173/#autour

Use `localhost`. Do not open `127.0.0.1:5173`.

The first screen is **Autour** (halls around me). The words on the buttons stay in French. Their meaning is in the start guide.

## Three addresses

| What | Address |
|---|---|
| The app | http://localhost:5173/#autour |
| Palette choices | http://127.0.0.1:8766/palettes.html |
| The Craie look the app uses | http://127.0.0.1:8766/ux-craie.html |

`design/session-preview.html` is an older picture (English queue, Instrument fonts, brass gold button). It is not the app. If you still open it: http://127.0.0.1:8766/session-preview.html

The design pages are plain HTML files in `design/`. This repo does not start that server for you. From the `design` folder:

```powershell
Set-Location design
python -m http.server 8766
```

Leave that window open, then use the addresses above.

## Folders

| Folder | What is in it |
|---|---|
| `apps/web` | The app you just started. Player screens only. |
| `design` | Static pictures of the look. Not the running app. |
| `apps/edge-gateway` | The door in front of the cloud API (login check, live queue). |
| `apps/venue-screen` | A TV or staff screen for the service stack. |
| `services` | Small servers (tickets, halls, scores, sync, rankings, tournaments). |
| `packages` | Shared libraries those servers and apps use. |
| `infra` | Kubernetes files, Terraform (cloud setup as code), and the database schema. |
| `.github/workflows` | The checks that run when code is pushed. |
| `docs` | The rest of the writing. Start at `docs/00-start-here.md`. |

## Launch choices

| Method | What it runs | Start |
|---|---|---|
| Local development | French PWA, local services, JSON-backed comptoir | `pnpm dev:stack`, then `pnpm --filter @cuesync/web dev` |
| Docker Compose | PWA and comptoir backed by persistent local PostgreSQL | `docker compose up --build` |
| Kind (Windows) | Local Kubernetes service stack; run the PWA separately | `.\scripts\kind-up.ps1`, then follow [`docs/07-kubernetes-in-this-project.md`](docs/07-kubernetes-in-this-project.md) |
| Staging | GKE Autopilot, Cloud SQL, Cloudflare Worker and Pages; staging only | Manual GitHub Actions dispatch after the one-time setup in [`docs/05-cicd.md`](docs/05-cicd.md) |

The staging workflow can apply Terraform. **No cloud apply has been run or approved in this session.** A separate explicit approval is required before any cloud-side apply. Use a dedicated staging GCP project and never point the staging workflow at production resources.

The local developer path stores comptoir state in ignored JSON; Compose and Kubernetes use PostgreSQL. Staging's current comptoir persistence is a serialized JSONB aggregate: suitable for a low-volume MVP, not yet a normalized tenant/RLS data model. Payments are still recorded as payment methods and are not real Orange/MTN charges.

## Read next

1. [`docs/00-start-here.md`](docs/00-start-here.md) — click through the app, then see where the code lives.
2. [`docs/09-stack-et-documentation.md`](docs/09-stack-et-documentation.md) — technical stack and how the current French app works (accounts, till, bracket).
3. [`docs/10-produit-fini.md`](docs/10-produit-fini.md) — what is still missing before selling the app to a hall (French).
4. [`docs/03-edge-and-security.md`](docs/03-edge-and-security.md) — security of the cloud door, including holes that are still open.
5. [`docs/05-cicd.md`](docs/05-cicd.md) — staging-only deployment setup, CI checks, monitoring and alerting.
6. [`docs/01-architecture.md`](docs/01-architecture.md) — the cloud picture.
7. [`docs/08-run-the-mvp.md`](docs/08-run-the-mvp.md) — start the service stack. Its "try it like a user" steps describe an older English screen. Use the start guide for the app you see today.

Default git branch: `master`.
