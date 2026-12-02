# LinkedIn posts for CueSync

**Read this if** you are about to publish a post about the repo. Check every claim against the code that day. The app people click today is the French hall UI in [`00-start-here.md`](00-start-here.md), not an English "Focus View".

Two ready-to-publish versions (English, then French), a shorter variant, and tips. **Before publishing, replace the bracketed
items** and make sure every claim is still true for the state of your repository that day. The wording below intentionally says
what is proven (tests) and what is designed but not yet deployed.

---

## Post 1 - English (recommended)

I'm building **CueSync ("The Break")**: a multi-tenant platform for pool halls. Players find a venue, buy a ticket, join a live queue and track their Elo - **even in a basement with no signal.**

I'm using it as my engineering playground, in the open, and as a way to learn out loud. What's in the repo today:

**Offline-first, for real.** Every tap is written to IndexedDB and queued in an outbox. When the phone gets signal back, the batch is delivered with idempotent UUIDs, so a retry can never double-count a turn. (7 tests on the outbox, 7 on the server side.)

**Edge computing.** A Cloudflare Worker verifies JWTs and strips client-supplied identity headers before anything reaches the backend. Each venue's live queue is owned by exactly one Durable Object, so two staff members can never corrupt it at the same time.

**Multi-tenancy enforced by the database.** PostgreSQL Row-Level Security: a forgotten WHERE clause returns nothing instead of leaking another tenant's data. I proved it with tests on a real Postgres engine - including "forgot to set the tenant fails closed".

**A real-time leaderboard on Redis sorted sets** (the roadmap.sh project): scores travel the same offline outbox, one Lua script updates 8 boards atomically, and a Server-Sent Events stream refreshes every open screen. Tested against a real Redis.

**Go + TypeScript services**, containerised with multi-stage Docker builds and run on Kubernetes (probes, resource limits, PodDisruptionBudgets, default-deny NetworkPolicies, rolling updates with automatic rollback).

**CI/CD on GitHub Actions**: lint, strict types, tests, secret and CVE scans, image builds tagged by commit SHA, previews on pull requests, staging, smoke test, semantic release, then production behind a manual approval - authenticating to GCP with Workload Identity Federation, so there is no stored cloud key anywhere.

**Honest status:** the application code and tests are green (about 200 tests across TypeScript and Go), and a real-browser test proves the offline check-in flow end to end on my machine. The Terraform, Kubernetes manifests and pipeline are written and structurally checked, but not yet applied to a real cloud account - that's next, and I'll share what breaks. The docs are written as a course, because I'm learning Kubernetes properly through this project.

If you work with Kubernetes, Cloudflare Workers or offline-first apps, I'd love your critique. What would you test first?

I'm based in Yaoundé and open to remote DevOps / Cloud Engineering opportunities.

[Link to the repository]

#DevOps #Kubernetes #Cloudflare #PostgreSQL #TypeScript #Golang #OfflineFirst #BuildInPublic #Cameroon #CloudEngineering

---

## Post 2 - Français

Je construis **CueSync (« The Break »)** : une plateforme multi-tenant pour les salles de billard. Les joueurs trouvent une salle, achètent un ticket, rejoignent une file d'attente en direct et suivent leur classement Elo - **même dans un sous-sol sans réseau.**

C'est mon terrain de jeu d'ingénierie, en public, pour apprendre à voix haute. Ce que contient le dépôt aujourd'hui :

**Offline-first pour de vrai.** Chaque action est écrite dans IndexedDB et placée dans une « outbox ». Quand le réseau revient, le lot est envoyé avec des UUID idempotents : un renvoi ne peut jamais compter un tour deux fois.

**Edge computing.** Un Cloudflare Worker vérifie les JWT et supprime les en-têtes d'identité envoyés par le client avant tout accès au backend. La file de chaque salle appartient à un seul Durable Object : deux employés ne peuvent pas la corrompre en même temps.

**Multi-tenance garantie par la base de données.** Row-Level Security sous PostgreSQL : un `WHERE` oublié ne renvoie rien au lieu de fuiter les données d'un autre client. Prouvé par des tests sur un vrai moteur Postgres, y compris « tenant non défini = échec ».

**Un classement en temps réel sur Redis (sorted sets)** (projet roadmap.sh) : les scores passent par la même outbox hors ligne, un script Lua met à jour 8 classements de façon atomique, un flux SSE rafraîchit les écrans ouverts. Testé sur un vrai Redis.

**Services Go + TypeScript**, conteneurisés (builds Docker multi-étapes) et déployés sur Kubernetes : sondes, limites de ressources, PodDisruptionBudgets, NetworkPolicies « deny by default », mises à jour progressives avec retour arrière automatique.

**CI/CD GitHub Actions** : lint, types stricts, tests, scans de secrets et de CVE, images taguées par SHA de commit, previews sur les pull requests, staging, smoke test, release sémantique, puis production avec approbation manuelle - authentification à GCP via Workload Identity Federation : aucune clé cloud stockée.

**État réel :** le code applicatif et les tests passent (environ 200 tests en TypeScript et Go), et un test en vrai navigateur prouve le parcours de check-in hors ligne de bout en bout. Terraform, manifestes Kubernetes et pipeline sont écrits et vérifiés structurellement, mais pas encore appliqués sur un vrai compte cloud : c'est la prochaine étape, et je partagerai ce qui casse. La documentation est écrite comme un cours, car j'apprends Kubernetes sérieusement grâce à ce projet.

Si vous travaillez avec Kubernetes, Cloudflare Workers ou les applications offline-first, j'aimerais vos critiques. Que testeriez-vous en premier ?

Basé à Yaoundé, je suis ouvert aux opportunités à distance en DevOps / Cloud Engineering.

[Lien du dépôt]

#DevOps #Kubernetes #Cloudflare #PostgreSQL #TypeScript #Golang #OfflineFirst #BuildInPublic #Cameroun #CloudEngineering

---

## Short variant (about 600 characters)

Building **CueSync**: a multi-tenant, offline-first platform for pool halls - live queues, tickets, Elo rankings, tournaments.

Under the hood: IndexedDB outbox + idempotent sync, Cloudflare Workers + Durable Objects, PostgreSQL Row-Level Security (tested), Go and TypeScript services on Kubernetes, GitHub Actions with keyless GCP auth.

Code and tests are green; cloud deployment is next, and I'll share what breaks. Docs double as a Kubernetes course.

[repo link] #DevOps #Kubernetes #BuildInPublic

---

## Tips to get more out of the post

1. **Add a visual.** A screenshot of the French hall app (Autour or Caisse) from http://localhost:5173/#autour, or the architecture diagram (render the Mermaid from `docs/01-architecture.md`). An older note said "Focus View in dark mode". That screen is not what the app draws. Posts with an image get noticeably more attention.
2. **Post in the morning (your target audience's time zone)** on a Tuesday-Thursday; reply to every comment in the first hour.
3. **Follow-up posts** (a series works better than one big post): (a) "How an offline outbox avoids double-counting", (b) "RLS: the bug that cannot leak", (c) "What broke when I first deployed to GKE", (d) "Learning Kubernetes through one real project".
4. **Keep the honest-status paragraph.** Recruiters and engineers trust "here is what is proven and what is not" far more than a perfect-sounding claim.
5. **Update the numbers** (test count) before posting: run `pnpm test` and `go test ./...` and count.
