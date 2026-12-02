# 09 — Stack et documentation technique

**À lire si** tu veux la stack réelle du dépôt et le fonctionnement de l’application que tu ouvres sur le portable. Les autres pages restent valables pour le cloud, la sécurité du gateway et le pipeline. Celle-ci décrit l’application d’aujourd’hui.

Deux couches cohabitent dans le même dépôt.

| Couche | Ce que c’est | Comment on la lance |
|---|---|---|
| **Application** | Écrans français : joueur et salle. | `pnpm dev:stack`, puis `pnpm --filter @cuesync/web dev`, http://localhost:5173/#autour |
| **Plateforme** | Gateway, services, base, Kubernetes, observabilité. | `pnpm dev:stack`, Docker, ou le pipeline GitHub. |
| **Comptoir** | Comptes téléphone, caisse, catalogue, tableau. Fichier JSON local. | Démarré par `pnpm dev:stack`, port 8790. Vite proxifie `/produit`. |

L’application française appelle le comptoir pour le compte, la caisse, le catalogue et le tableau. Elle n’appelle pas Orange, MTN, ni un hébergement de production. Si le comptoir ne répond pas, l’écran le dit en français et n’ouvre pas un compte local à la place.

## Stack de l’application

| Élément | Choix |
|---|---|
| Langage | TypeScript 5.9 |
| Exécution | Node.js 22 ou plus récent |
| Paquets | pnpm 10.28, workspaces, Turbo 2 |
| Écran | HTML dessiné en TypeScript (`apps/web/src/screens.ts`). Pas de React. |
| Bundler | Vite 8. Dev sur le port 5173. Ouvrir `localhost`, pas `127.0.0.1`. |
| Tests de l’app | Vitest |
| Style | CSS dans `apps/web/src/styles.css`. Police IBM Plex Sans (Google Fonts). |
| Icônes | SVG dans `apps/web/src/icons.ts`, couleur du texte |
| Carte | Lien Google Maps (voiture et marche). Pas de carte intégrée, pas de clé. |
| Compte | Téléphone camerounais, mot de passe 8 caractères minimum, scrypt sur le comptoir. Jeton de session révocable. |
| Persistance | Caisse, fidélité, fiche et tableau : fichier du comptoir. Le navigateur garde un cache d’affichage et les articles FECABI déjà lus. |

Couleurs Craie, fixées dans le CSS :

- fond `#E6E7E4`
- texte `#141414`
- accent olive `#5F5E45`, réservé au prix et au bouton principal

Page en français (`apps/web/index.html`, `lang="fr"`). Manifest PWA : `apps/web/public` via `/manifest.webmanifest`.

## Documentation technique de l’application

### Démarrage

PowerShell, une commande par ligne, depuis `C:\Users\stan\Desktop\cuesync` :

```powershell
corepack enable
pnpm install
pnpm dev:stack
```

Dans un second terminal :

```powershell
pnpm --filter @cuesync/web dev
```

Adresse : http://localhost:5173/#autour

Le comptoir doit être lancé (il fait partie de `pnpm dev:stack`). Sans lui, la connexion et la caisse affichent que le serveur est injoignable.

Le hash dans l’adresse choisit l’écran. Sans hash, l’application ouvre `#autour`.

### Adresses

Joueur, barre du bas : Autour, Tableau, Profil, FECABI. Le header dit « Joueur ».

| Adresse | Écran | Session |
|---|---|---|
| `#autour` | Catalogue des salles, recherche, « Près de moi » | Libre |
| `#salle/:id` | Fiche d’une salle : horaires, prix, tables, itinéraire | Libre |
| `#tableau` | Bracket en lecture seule | Libre |
| `#actus` | Articles FECABI | Libre |
| `#profil` | Fiche joueur | Compte `joueur`. Sinon le formulaire de compte. |
| `#compte` | Créer un compte ou se connecter. Un seul téléphone pour les deux espaces. | Libre |

Salle, bureau plus large. Header « Salle », lien « Espace joueur » vers `#autour`. Pas de bouton salle dans la barre du joueur. On y va par l’adresse, ou par le lien « Espace salle » quand un compte salle est déjà ouvert.

| Adresse | Écran |
|---|---|
| `#gestion` | Redirige vers la caisse |
| `#gestion/caisse` | Encaissement |
| `#gestion/comptes` | Totaux jour et mois, clôture, CSV |
| `#gestion/salle` | Création ou fiche : nom, ville, horaires, quartier, tables, prix, lien live |
| `#gestion/tableau` | Saisie des noms et tirage du tableau |

`#admin` et `#admin/...` ouvrent `#gestion/caisse`. Sans compte, l’écran demande de se connecter. Le compte crée sa salle sur l’onglet Salle.

### Deux bureaux, un téléphone

- Téléphone camerounais : 9 chiffres, commence par 6. Espaces, points et tirets sont retirés avant le contrôle.
- Mot de passe : 8 caractères minimum. Il n’est pas enregistré dans le navigateur. Le comptoir le condense avec scrypt.
- Le même numéro ouvre l’espace joueur et l’espace salle. La fiche de salle se crée depuis `#gestion/salle`.
- Après connexion, l’écran ouvre `#profil`. **Espace salle**, dans l’en-tête joueur, mène à la caisse. **Quitter** révoque le jeton.

### Où les données sont écrites

Les écritures de caisse, la fidélité, la clôture, la fiche et le tableau d’une salle créée par son responsable sont dans le fichier du comptoir (`services/comptoir`, `.dev-data/comptoir.json`, ignoré par git). Deux navigateurs du même compte lisent les mêmes tickets. Vider les données du site ne retire pas cet argent.

Le navigateur garde le jeton dans `sessionStorage` (`cuesync.jeton`), un cache du catalogue public, et les articles FECABI déjà lus. L’ancienne clé `cuesync.session` ne connecte plus personne.

`services/dev-auth` (port 8788) reste le faux fournisseur de la plateforme (nom d’utilisateur, écran TV). L’application française ne s’en sert pas.

Les trois salles du premier jeu de données sont des exemples, marquées quand l’identifiant et le nom correspondent encore : Bastos Break Room, Essos Rack & Roll, Akwa Snooker House.

### Caisse

Moyens : espèces (`CASH`), Orange, MTN, fidélité (`LOYALTY`). Le téléphone du client est facultatif. Un appui encaisse.

- Table normale : 1 000 FCFA, 3 parties.
- Table 12 pieds : 2 000 FCFA, 30 minutes. Un bouton ajoute 30 minutes.

Les montants du jour et du mois, la clôture de poste et l’export CSV sont sur `#gestion/comptes`. Le CSV est du texte. Orange et MTN notent le moyen. Ils ne débitent pas le téléphone. La fidélité est un tampon. Aucune API opérateur n’est branchée.

### Tableau

Le joueur regarde le bracket ouvert par le lien `#tableau/<code>`. Il ne le modifie pas. Le code n’est pas un numéro de téléphone. Sans lien, l’écran le dit.

La salle, sur `#gestion/tableau`, choisit le nombre de joueurs (2 à 64, défaut 8), tape les noms, et tire. Les noms vides sont ignorés. Il en faut au moins deux. Le tirage, sur le comptoir, construit un tableau à élimination directe. Si le nombre n’est pas une puissance de 2, des byes complètent. La taille utile est bornée de 4 à 64. Le lien affiché sous le tableau est celui que les joueurs ouvrent.

Toucher le gagnant d’un match enregistre le vainqueur et des points : 100, 60, 30, 5 selon le tour. Pas de double élimination, pas de poules, pas de séparation hommes / dames.

Le classement affiché avec le lien est celui de la salle. Il est marqué non officiel. Ce n’est pas un classement FECABI.

### Catalogue et position

Position de repli : Yaoundé, 3,8667 / 11,5167. Si le navigateur donne la position, les distances sont recalculées (haversine). « Près de moi » est actif par défaut et trie du plus proche au plus loin. Désactivé, le tri est alphabétique et la distance reste affichée. La recherche filtre le nom, le quartier et la ville. Sans résultat : « Aucune salle pour cette recherche. »

L’itinéraire ouvre Google Maps avec l’origine et la destination, en voiture, plus un lien à pied. La fiche montre aussi la salle suivante la plus proche. Le nombre de tables libres est celui enregistré par la salle, pas un capteur. Si le réseau manque, l’écran le dit et peut montrer le dernier catalogue reçu, en précisant qu’il peut être ancien. Les trois exemples restent marqués « Exemple ». Une salle sans coordonnées utilise Yaoundé (3,8667 / 11,5167) et le dit.

« Live en cours » n’apparaît que si la salle a activé le direct et que l’URL est un `https` Facebook, YouTube ou TikTok. Le direct se coupe et se rallume depuis l’onglet Salle. Un ancien enregistrement sans drapeau compte comme éteint.

### FECABI

fecabi.org ne publie pas d’API pour cette application. L’onglet affiche d’abord les articles déjà dans le cahier. **Actualiser** tente `https://fecabi.org/wp-json/wp/v2/posts` à travers la route locale `/v1/public/fecabi/news`, pour que le navigateur n’appelle pas fecabi.org lui-même. Seuls les liens `https` vers `fecabi.org` ou `www.fecabi.org` sont gardés. Le HTML est réduit à du texte. Si la lecture échoue, les articles déjà enregistrés restent. Le bouton ouvre https://fecabi.org.

### Fichiers de l’application

| Fichier | Rôle |
|---|---|
| `apps/web/src/main.ts` | Démarre la page, session, géolocalisation, enregistrement, actualisation FECABI |
| `apps/web/src/screens.ts` | Tous les écrans et les adresses |
| `apps/web/src/domain.ts` | Cahier, comptes, caisse, bracket, distances, règles FECABI |
| `apps/web/src/bracket.ts` | Dessin du tableau |
| `apps/web/src/icons.ts` | Icônes |
| `apps/web/src/stream.ts` | Liste des liens live autorisés |
| `apps/web/src/styles.css` | Craie, navigation, caisse, bracket |
| `apps/web/index.html` | Coquille française et police |

`apps/web/src/views.ts`, `data.ts` et `i18n.ts` sont un ancien écran de file d’attente en anglais. `main.ts` ne les charge pas. `apps/venue-screen` est l’écran TV de la plateforme, pas la caisse.

Les maquettes sont dans `design/` (`palettes.html`, `ux-craie.html`). `session-preview.html` est une maquette ancienne. Elles ne font pas partie de l’application lancée par Vite.

## Stack de la plateforme

Présente dans le dépôt. Séparée de l’application ci-dessus.

| Pièce | Technique | Port local |
|---|---|---|
| Porte | Cloudflare Worker, Wrangler 4, Durable Object par salle, `jose` pour le JWT | 8787 |
| Identité de développement | Fastify, Zod, `jose`. Faux fournisseur. Refuse `NODE_ENV=production`. | 8788 |
| Comptoir (compte, caisse, catalogue, tableau) | Fastify, Zod, scrypt. Fichier JSON. Refuse `NODE_ENV=production`. | 8790 |
| Synchronisation | Fastify, esbuild vers Node 22 | 8081 |
| Tickets | Fastify, Zod | 8082 |
| Salles | Fastify, Zod | 8083 |
| Classement | Fastify, ioredis, repli mémoire | 8084 |
| Classement Elo | Go 1.24 | image Docker |
| Tournois (service) | Go 1.24 | image Docker |
| Redis | redis:7-alpine, `docker compose up -d redis` | 6379 |
| Schéma | PostgreSQL, PostGIS, row-level security. Migration `infra/db/migrations/001_init.sql`. Tests avec PGlite. | — |
| Contrats partagés | `packages/contracts`, `client-kit`, `offline-sync` (IndexedDB, lib `idb`), `queue-engine`, `service-kit` | — |

Le routeur d’origine local écoute sur le port 8080 et répartit les chemins vers ces services. Les appels `/v1/*` de la plateforme exigent l’en-tête `x-origin-secret`. La valeur locale des manifests Kubernetes de développement est `local-dev-secret`. Les secrets de production (Cloudflare, Sonar, registre) sont hors du git. Aucune clé n’est dans l’application joueur.

Cloud visé par Terraform (version demandée `>= 1.6`, providers Google et Cloudflare) : GKE, Cloud SQL, Artifact Registry, Workload Identity, Cloudflare. Fichiers dans `infra/terraform` et `infra/k8s`.

Pipeline GitHub Actions, branche `master` (`.github/workflows/deploy.yml`) : ESLint, Prettier, TypeScript, tests, gitleaks, Trivy, CodeQL, SonarQube seulement si `SONAR_HOST_URL` est défini, images Docker de `sync-service`, `ranking-service` et `tournament-service` vers Google Artifact Registry, `terraform plan` puis `apply` après approbation en production, semantic-release, déploiement du Worker. Le fichier de workflow n’a pas encore été exécuté sur GitHub. Pas de JFrog ni de JMeter dans ce pipeline. Le détail est dans [`05-cicd.md`](05-cicd.md).

Observabilité locale, fichier `docker-compose.observability.yml`, sans lien avec le cahier du navigateur :

| Outil | Adresse |
|---|---|
| Grafana 11.5.5 | http://127.0.0.1:3000 (`admin` / `cuesync-dev`) |
| Prometheus 3.2.1 | http://127.0.0.1:9090 |
| Loki et Promtail 3.4.2 | http://127.0.0.1:3100 |
| Webhook d’alerte | http://127.0.0.1:8090 |

Prometheus interroge `GET /metrics` de sync-service sur le port 8081. Docker Desktop doit être lancé. Mode d’emploi : [`05-cicd.md`](05-cicd.md), section 8.

## Hors de cette version

Élimination directe seulement. Pas de SMS, pas de vidéo intégrée, pas de paiement Orange ou MTN réel, pas de jetons prépayés. Le comptoir local n’est pas une caisse certifiée et ne tourne pas en production. Le déploiement GitHub, les secrets cloud, les sauvegardes Postgres et la surveillance réelle des salles n’ont pas été exécutés. Voir [`10-produit-fini.md`](10-produit-fini.md).

## Autres pages

| Sujet | Page |
|---|---|
| Parcours cliquable, en partie antérieur à la caisse et aux comptes | [`00-start-here.md`](00-start-here.md) |
| Schéma cloud | [`01-architecture.md`](01-architecture.md) |
| File d’attente hors ligne de la plateforme | [`02-offline-first.md`](02-offline-first.md) |
| Sécurité du gateway | [`03-edge-and-security.md`](03-edge-and-security.md) |
| Moteur de file | [`04-queue-engine.md`](04-queue-engine.md) |
| Pipeline et observabilité | [`05-cicd.md`](05-cicd.md) |
| PostgreSQL et isolation des enseignes | [`06-data-and-multitenancy.md`](06-data-and-multitenancy.md) |
| Kubernetes | [`07-kubernetes-in-this-project.md`](07-kubernetes-in-this-project.md) |
| Lancer les services | [`08-run-the-mvp.md`](08-run-the-mvp.md) |
| Produit fini, état local | [`10-produit-fini.md`](10-produit-fini.md) |
| Note juridique (brouillon) | [`11-note-juridique.md`](11-note-juridique.md) |
| Feuille tablette | [`12-installation-tablette.md`](12-installation-tablette.md) |
