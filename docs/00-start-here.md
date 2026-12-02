# Start here

Read [`README.md`](../README.md) for the three addresses and the folder list. This page is the long walkthrough. Later docs stay technical on purpose. Come back here when a word is new.

## What CueSync is

CueSync helps a pool hall in Cameroon.

- The **player** finds a hall, sees prices in **FCFA**, follows a bracket, and reads **FECABI** news. FECABI is the billiards federation site at [fecabi.org](https://fecabi.org).
- The screen you start is the player app. There is no **Gérant** button and no manager desk.

The screen you get from `pnpm --filter @cuesync/web dev` stores this demo in the browser (`localStorage`). Closing the tab does not wipe it. Clearing site data does. It does not charge a real Orange or MTN account.

## Start it

PowerShell, one command per line:

```powershell
corepack enable
pnpm install
pnpm --filter @cuesync/web dev
```

Open **http://localhost:5173/#autour**.

If the page is blank, look at the terminal. Vite must still be running. The hash (`#autour`) picks the screen. You can change it in the address bar.

## Player tabs

The bottom bar has four buttons. There is no manager switch in the top bar.

| Button | Address | What you do |
|---|---|---|
| **Autour** | `#autour` | Halls around you. Distance, free tables, prices in FCFA, a map link, and a live Facebook or TikTok link when the hall has one. Tap a hall name to open it. |
| **Tableau** | `#tableau` | The tournament board. You watch matches. You cannot change them. |
| **Profil** | `#profil` | Your player card. Phone, loyalty stamps, season points, and a FECABI licence number. |
| **FECABI** | `#actus` | Federation posts. The button says FECABI. The page title is "Billard Cameroun". |

**Profil** asks for a Cameroon phone: 9 digits starting with 6. Two demo players are already in the seed data:

- `677000001` — Jo, nine tickets at Bastos
- `699000002` — Ngono, a free ticket waiting

## Tableau

**Tableau** shows the bracket already stored in the browser. You watch the matches. You cannot edit them. Opening `#admin` sends you back to Autour.

A live link on a hall appears only when that hall is marked on air, and only for an `https` Facebook, TikTok, or YouTube URL.

## FECABI

fecabi.org does not publish a public API for this app. CueSync does not pretend there is an official feed.

What the app does:

1. It ships with a few posts already stored (the seed news, saved again in the browser).
2. When you open the FECABI tab, or tap **Actualiser fecabi.org**, it tries the site.
3. If the site answers with posts, those replace the stored cards and the page says the articles were read from fecabi.org.
4. If the site does not answer, the stored cards stay. A manual refresh says fecabi.org did not respond.

Only `https` links on `fecabi.org` or `www.fecabi.org` are kept. Other links are dropped. HTML from the site is turned into plain text before it is shown.

On **Profil**, **Licence FECABI** saves a number on the player. The player app does not include a screen that marks that licence as validated.

## Where the code for this screen lives

| File | Role |
|---|---|
| `apps/web/src/main.ts` | Starts the page, saves data, tries the FECABI refresh. |
| `apps/web/src/screens.ts` | Draws Autour, Tableau, Profil, and FECABI. |
| `apps/web/src/domain.ts` | Halls, prices, tickets, brackets, and the FECABI fetch rules. |
| `apps/web/src/styles.css` | The Craie colours and IBM Plex Sans. |
| `apps/web/index.html` | French page shell. |

`apps/web/src/views.ts`, `data.ts`, and `i18n.ts` are an older English queue screen ("Check in", "Join the queue"). `main.ts` does not load them. Ignore them when you click through the app.

## Where the design pictures live

Folder: `design/`. Serve it at http://127.0.0.1:8766/ (see the README).

| File | Use it for |
|---|---|
| `palettes.html` | Side-by-side colour choices. **Craie** is the one the app uses: grey paper, black text, one olive accent. |
| `ux-craie.html` | The Craie layout proposal. IBM Plex Sans. Same family as the running app. |
| `session-preview.html` | Old. English copy, Instrument fonts, a brass gold button. Not the app. |

## The laptop app and the deploy docs

They are two layers.

- **Laptop.** `pnpm dev:stack`, then `pnpm --filter @cuesync/web dev`, then http://localhost:5173/#autour. Accounts, the till, the catalog and the bracket need the local comptoir (port 8790). The three sample halls still open without it. A shared account is not stored only in the browser.
- **Deploy docs.** [`05-cicd.md`](05-cicd.md), [`07-kubernetes-in-this-project.md`](07-kubernetes-in-this-project.md), and [`08-run-the-mvp.md`](08-run-the-mvp.md) describe servers, a Google Kubernetes cluster (GKE), and Cloudflare. That path is for shipping the platform. It is not required to look at Autour.

[`08-run-the-mvp.md`](08-run-the-mvp.md) section "Try it like a user" still says "create an account" and "Check in". That click path is stale. Use this page for the screen you see today.

## Security, short and honest

On this laptop app:

- Sample halls are marked Exemple. A real hall, its tickets and its password hash live in the local comptoir, not as the only copy in the browser. Orange and MTN do not debit a phone.
- FECABI links are kept only for `https` pages on fecabi.org. Page HTML is stripped to text.
- A hall or tournament live link must be `https` on Facebook or TikTok.
- A production build of the web app adds a Content-Security-Policy (a browser rule that limits where scripts and connections may come from). The dev server does not inject that tag.

The cloud door has more checks, and it also has open holes. Read [`03-edge-and-security.md`](03-edge-and-security.md). Do not skip section 10. That list is still the list of gaps.

## Deploy checks, short

[`05-cicd.md`](05-cicd.md) is the full pipeline. In short, a push to `master` runs style and type checks, secret and library scans, tests, an optional SonarQube scan, a Terraform check, then Docker image builds. A deploy runs `terraform plan` and `terraform apply`, then updates the GKE cluster. The workflow file has not been executed on GitHub yet. Details and limits stay in that doc.

## Deeper pages

| Read this if | Page |
|---|---|
| You want the cloud diagram | [`01-architecture.md`](01-architecture.md) |
| You want the offline outbox library (not the hall screens) | [`02-offline-first.md`](02-offline-first.md) |
| You want security, including open gaps | [`03-edge-and-security.md`](03-edge-and-security.md) |
| You want whose turn is next in the live queue engine | [`04-queue-engine.md`](04-queue-engine.md) |
| You want the pipeline | [`05-cicd.md`](05-cicd.md) |
| You want database isolation between venue chains | [`06-data-and-multitenancy.md`](06-data-and-multitenancy.md) |
| You want the Kubernetes files | [`07-kubernetes-in-this-project.md`](07-kubernetes-in-this-project.md) |
| You want to boot the service stack | [`08-run-the-mvp.md`](08-run-the-mvp.md) |
| You want the stack and the current app (accounts, till, bracket) | [`09-stack-et-documentation.md`](09-stack-et-documentation.md) |
| You want the gap list before selling to a hall | [`10-produit-fini.md`](10-produit-fini.md) |
| You want the study plan | [`learning/00-roadmap.md`](learning/00-roadmap.md) |
