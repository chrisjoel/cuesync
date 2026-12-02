# 10 — Produit fini

## État actuel

En local, avec `pnpm dev:stack` puis l’application web, le comptoir héberge les comptes par téléphone, les salles et leurs données métier. Docker Compose et Kind ajoutent une base PostgreSQL persistante, des migrations et le même chemin API `/produit`. Plusieurs navigateurs peuvent partager les données serveur.

- Un téléphone camerounais, un compte. Mot de passe d’au moins 8 caractères, scrypt sur le comptoir (port 8790), jeton révocable. Le navigateur ne garde pas le condensé. Si le serveur ne répond pas, l’écran le dit et n’ouvre pas un compte local.
- La caisse, la fidélité, la clôture et la reprise du jour sont sur le serveur. En Compose/Kind, PostgreSQL conserve les écritures; dans le stack de développement simplifié, le comptoir utilise un fichier JSON local. Le CSV reste du texte.
- Orange et MTN disent qu’ils notent le moyen et ne débitent pas le téléphone. Pas d’API opérateur.
- Le compte crée sa fiche, ses tables, ses prix et ses horaires. Le catalogue public montre ces salles, plus les trois exemples marqués « Exemple ». Hors ligne, l’écran le dit et peut montrer le dernier catalogue, en précisant qu’il peut être ancien. Les tables libres sont un compte enregistré, pas un capteur.
- Le tableau et le classement non officiel appartiennent à la salle. Le lien `#tableau/<code>` ne contient pas de numéro. Élimination directe, points 100 / 60 / 30 / 5. La licence FECABI reste un numéro affiché, sans voyant vérifié.
- Note juridique et feuille d’installation : [`11-note-juridique.md`](11-note-juridique.md), [`12-installation-tablette.md`](12-installation-tablette.md).

Le déploiement Cloudflare/GKE/Cloud SQL et les alertes Slack sont décrits dans Terraform pour le staging, mais aucun cloud apply ni déploiement réel n’a été exécuté. Il reste à créer l’environnement staging isolé, configurer le projet Pages et le domaine personnalisé, fournir les secrets, puis tester la livraison des alertes et les sauvegardes. Le comptoir persiste tout son domaine dans un agrégat JSONB verrouillé : c’est un pont MVP, pas une isolation tenant/RLS normalisée ni une conception pour un gros volume d’écritures. Ce qui n’est pas fait : débit Orange ou MTN, déploiement de production, validation par un conseil. Ce n’est pas une caisse certifiée. Aucune salle camerounaise n’a été inventée dans le catalogue.

Les sections qui suivent conservent le cahier des écarts initial, rédigé avant le serveur comptoir et la persistance PostgreSQL. Elles expliquent l’historique des décisions et ne sont pas un inventaire à jour des fonctionnalités. Le déploiement staging réel reste ouvert. Le texte juridique du dépôt ne remplace pas un conseil.

---

La version ouverte dans `apps/web` avant ce comptoir était un pilote pour une seule tablette. La facturer telle quelle laissait l’argent, les comptes et le catalogue dans le navigateur de cet appareil.

Cette page dit ce qu’il faut ajouter ou améliorer avant de l’appeler fini pour la vente. Elle s’adresse au fondateur. Elle ne contient ni code, ni routes, ni schéma. Le détail de la stack est dans [`09-stack-et-documentation.md`](09-stack-et-documentation.md). Le pipeline est dans [`05-cicd.md`](05-cicd.md).

Une plateforme existe déjà dans le dépôt : identité de développement sur le port 8788, gateway sur le port 8787, synchronisation, tickets, salles, classements, services Go, Postgres avec PostGIS, Redis, fichiers GKE et Cloudflare, GitHub Actions. L’application française n’utilise pas ce gateway pour le compte ni pour la caisse. Elle utilise le comptoir local du port 8790. Le fichier de workflow n’a pas été exécuté sur GitHub. Il n’utilise ni JFrog ni JMeter. L’observabilité Docker (Prometheus, Grafana, Loki) existe et reste facultative. Elle ne surveille pas le comptoir.

## Bloquant pour encaisser chez un client

### Caisse et fidélité qui survivent au navigateur

Une salle qui paie doit retrouver les tickets, les totaux et les tampons après un changement de téléphone ou un nettoyage des données du site. Aujourd’hui le cahier entier tient dans `localStorage`, clé `cuesync.cahier.v1` : le vider efface l’argent de la journée et la carte de fidélité.

### Reprise de la journée d’une salle

Après une panne de tablette, le comptoir doit rouvrir la même journée, clôture comprise. `#gestion/comptes` calcule le jour et le mois, clôture le service et télécharge un CSV sur cet appareil. Rien ne recharge ces écritures ailleurs.

### Orange et MTN, débit réel ou libellé honnête

Le comptoir doit savoir si le bouton prend l’argent sur le téléphone du joueur ou s’il note seulement que le client a payé à côté. Les boutons Espèces, Orange, MTN et Fidélité enregistrent un moyen dans le cahier local. Aucun appel n’est fait à un opérateur. Quatre boutons ne forment pas un produit de paiement. Tant qu’une API Orange ou MTN n’a pas été vérifiée auprès de l’opérateur et branchée, l’écran doit dire que le bouton ne débite personne. Ce dépôt ne contient pas cette vérification.

## Nécessaire pour plusieurs téléphones

### Comptes sur le serveur, les mêmes sur chaque appareil

Le joueur et le gérant doivent ouvrir le même compte sur le téléphone personnel et sur la tablette du comptoir. Les rôles `joueur` et `salle` vivent dans le cahier de cet appareil. La session est l’identifiant du compte dans `sessionStorage`, clé `cuesync.session`. Un autre téléphone ne voit ni le compte ni la caisse.

### Mot de passe lent et session par jeton

Un mot de passe volé avec le fichier du navigateur ne doit pas se retrouver en quelques essais, et la session doit pouvoir être révoquée. L’application calcule SHA-256 du sel (16 octets) plus le mot de passe, minimum 6 caractères, et range le résultat dans `localStorage`. Le service `dev-auth` hash déjà avec scrypt et émet un JWT, pour un nom d’utilisateur, et l’écran français ne l’appelle pas.

### Un seul compte, le téléphone

La même personne joue et tient une salle avec son numéro, sans deuxième registre. Le téléphone camerounais (`6` puis 8 chiffres) est déjà l’identifiant de l’écran, et le même numéro ne peut pas porter les deux rôles. Le registre à remplacer est celui de `dev-auth` : nom d’utilisateur, mot de passe, port 8788, inutilisé par l’application française.

### Plusieurs tablettes pour une même caisse

Deux téléphones du comptoir doivent voir la même table occupée et le même total. Chaque navigateur a son propre cahier. Deux tablettes de la même salle divergent dès le premier encaissement.

## Nécessaire pour le catalogue public

### La salle tient sa fiche, ses tables, ses prix, ses horaires

Le responsable saisit sa salle, ajoute ou retire une table, et change le prix et les horaires sans attendre un développeur. `#gestion/salle` modifie déjà, sur cet appareil seulement, le nom, les horaires, le quartier et le lien du direct. Le formulaire ne crée pas de salle, ne change pas les tables ni les prix (normale 1 000 FCFA / 3 parties, 12 pieds 2 000 FCFA / 30 min, valeurs du jeu de départ). Un compte salle s’attache à une salle déjà présente. Sans salle dans le cahier, la création du compte échoue.

### Catalogue limité aux salles saisies par leur responsable

Un joueur qui cherche une salle autour de lui doit tomber sur une salle réelle, entrée par son responsable. Le premier jeu de données contient trois exemples marqués « Exemple » : Bastos Break Room, Essos Rack & Roll, Akwa Snooker House. Tant qu’ils gardent cet identifiant et ce nom, ils restent des exemples.

### Le téléphone du joueur lit cette salle, y compris hors ligne

Le joueur doit voir les prix publics et les tables libres de la salle, tels que le comptoir vient de les laisser, et un état hors ligne explicite quand le réseau manque. Autour et la fiche `#salle/:id` lisent le cahier du téléphone qui les affiche. La position retombe sur Yaoundé si le navigateur n’en donne pas. Il n’y a pas de mode hors ligne distinct : hors ligne est le seul mode, parce que rien ne vient d’un serveur.

### Tableau et classement de la salle, ouvrables par lien

Les joueurs ouvrent le tableau du soir depuis un lien, sans que l’adresse contienne leurs numéros. La salle tape les noms sur `#gestion/tableau` et tire une élimination directe. Le joueur, sur `#tableau`, lit le bracket de son propre téléphone. Les points sont 100, 60, 30 et 5. Le classement est marqué non officiel. Il appartient à cet appareil.

## Confiance et exploitation

### Licence FECABI affichée, sans contrôle inventé

Le numéro de licence reste visible sur le profil. Un contrôle officiel n’existe que le jour où la FECABI en publie un. fecabi.org ne fournit pas d’API de licence à cette application. Le joueur enregistre un numéro dans le cahier local. L’actualité passe par `/v1/public/fecabi/news` et reste sur les articles déjà enregistrés si la lecture échoue. Le numéro affiché doit le rester. Un voyant « vérifié » inventé serait faux.

### Écart historique : déploiement de production

Ce texte décrit l’ancien objectif de déploiement, avant la configuration du chemin staging. Le workflow actuel n’a pas de job de production et le staging n’a pas encore été appliqué. Les sauvegardes PostgreSQL et la livraison Slack restent à vérifier après provisionnement. L’observabilité Docker locale ne remplace pas cette surveillance.

### Minimum juridique au Cameroun

Avant d’encaisser pour une salle, un texte doit dire qui est responsable des données (la salle, CueSync, ou les deux, et pour quoi), où elles sont hébergées, et combien de temps elles restent. Le même texte doit dire que la caisse de CueSync n’est ni une caisse enregistreuse certifiée ni un outil de comptabilité. Un brouillon est dans [`11-note-juridique.md`](11-note-juridique.md). Ce n’est pas un avis d’un conseil sur le droit camerounais. Le conseil doit encore le relire.

### Script d’installation d’une tablette

La feuille est [`12-installation-tablette.md`](12-installation-tablette.md) : compte, fiche, ouverture du service, encaissement, clôture, export, et tablette en panne. Elle décrit le lancement local. Elle n’ouvre pas une adresse publique.

## Déjà suffisant

À garder tel quel.

- **Écran français.** PWA Vite, sans React. Textes en français. Barre joueur : Autour, Tableau, Profil, FECABI (`#autour`, `#salle/:id`, `#tableau`, `#profil`, `#actus`, `#compte`).
- **Deux bureaux.** Joueur d’un côté. Salle de l’autre : `#gestion/caisse`, `#gestion/comptes`, `#gestion/salle`, `#gestion/tableau`. Pas de bouton Gérant dans la barre du joueur. On entre dans la salle par l’adresse, ou par « Espace salle » quand un compte salle est ouvert.
- **Élimination directe.** Noms saisis au comptoir, byes si besoin, points 100 / 60 / 30 / 5, classement marqué non officiel. Le joueur ne modifie pas le tableau.
- **Craie.** Fond `#E6E7E4`, texte `#141414`, accent `#5F5E45`, IBM Plex Sans.
- **Itinéraire.** Liens Google Maps, voiture et marche. Repli Yaoundé. Pas de carte intégrée, pas de clé.
- **Honnêteté des paiements.** La caisse ne parle ni à Orange ni à MTN. Les boutons le disent. Elle parle au comptoir local. Le direct ne s’affiche que pour un lien `https` Facebook, YouTube ou TikTok, et seulement si la salle a allumé « Direct en cours ».

Décisions déjà prises, à laisser en l’état : élimination directe seule, liens externes pour le direct, caisse sans SMS, sans encaissement spectateur et sans jetons prépayés, comptes sans fiche marketing à mot de passe, barre joueur sans bouton Gérant.

## Ordre de construction

1. Compte téléphone sur le serveur : hash lent (argon2, scrypt ou bcrypt), jeton de session, un seul identifiant pour l’espace joueur et l’espace salle. Le registre `dev-auth` par nom d’utilisateur sort du chemin de l’application.
2. Caisse, fidélité, clôture et reprise de la journée sur ce serveur. Deux tablettes de la même salle lisent les mêmes écritures. Vider le navigateur ne retire plus l’argent.
3. Libellés de paiement honnêtes sur les boutons Orange et MTN. Une API opérateur seulement après vérification auprès de l’opérateur. Rien dans ce dépôt ne promet cette API.
4. La salle crée sa fiche, ses tables et ses prix. Le catalogue public ne montre que ces salles. Le téléphone du joueur lit les prix et les tables libres, avec un mode hors ligne explicite. La licence FECABI reste un numéro affiché.
5. Tableau et classement appartiennent à la salle. Les joueurs les ouvrent par un lien, sans numéro de téléphone dans l’adresse. L’élimination directe et la mention « non officiel » restent.
6. Déploiement réellement exécuté : secrets, HTTPS, sauvegardes de Postgres, surveillance. Texte juridique minimal (responsable des données, caisse non certifiée, hors comptabilité). Feuille d’installation d’une tablette pour une salle.
