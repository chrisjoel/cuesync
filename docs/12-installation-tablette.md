# 12 — Feuille d’installation, tablette de salle

Une page pour le soir de l’ouverture, sur la machine qui sert de comptoir. Ce n’est pas un déploiement en ligne. Il faut les deux programmes en local.

## Avant d’ouvrir

1. Sur l’ordinateur : `pnpm dev:stack`, puis dans un autre terminal `pnpm --filter @cuesync/web dev`.
2. Sur la tablette, ouvrir http://localhost:5173/#compte si la tablette est cette même machine. Sinon, ce dépôt ne fournit pas d’adresse publique : ne pas inventer une URL.
3. Créer le compte avec le téléphone de la salle (9 chiffres, commence par 6) et un mot de passe d’au moins 8 caractères.
4. Ouvrir **Espace salle**, onglet **Salle**, et créer la fiche : nom, ville, horaires, nombre de tables, prix. Laisser l’adresse vide si on ne veut pas l’afficher. Ne pas inventer une rue.
5. Onglet **Comptes** : **Ouvrir le service**.

## Pendant le service

1. Onglet **Caisse**. Choisir le moyen, puis **Encaisser** sur la table libre.
2. Espèces : argent compté au comptoir. Orange ou MTN : le bouton note le moyen. Il ne débite pas le téléphone. Fidélité : un tampon, pas un prélèvement opérateur. Le téléphone du joueur est facultatif.
3. Onglet **Tableau** si la salle tire une élimination directe. Donner aux joueurs le lien affiché. Ce lien n’a pas leur numéro.

## Fermer

1. Onglet **Comptes**. Lire le montant attendu, taper le montant compté, **Clôturer le service**.
2. **Exporter le CSV** si la salle veut le fichier texte. Ce n’est pas une comptabilité.

## Si la tablette tombe

1. Le fichier du comptoir est sur l’ordinateur qui a lancé `pnpm dev:stack`, pas seulement dans la tablette.
2. Relancer les deux commandes. Se reconnecter avec le même téléphone et le même mot de passe. La journée (tickets, fidélité, clôture) se recharge.
3. Si l’écran dit que le serveur est injoignable, ne pas encaisser en croyant que la tablette garde la caisse. Rien n’est enregistré pour les autres appareils tant que le serveur ne répond pas.
4. Vider les données du navigateur ne doit pas effacer les tickets déjà enregistrés sur le comptoir. Il faut se reconnecter pour les revoir.
