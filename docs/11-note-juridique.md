# 11 — Note juridique (brouillon, pas un avis)

Ce texte dit qui fait quoi avec les données saisies dans CueSync, et ce que la caisse n’est pas. Il a été rédigé pour le dépôt. Ce n’est pas l’avis d’un avocat. Avant d’encaisser pour une salle au Cameroun, un conseil doit le relire, le corriger, et dire où les données sont hébergées pour de vrai. Aujourd’hui le seul fonctionnement livré est local : un fichier sur la machine qui lance `pnpm dev:stack`. Aucun hébergement de production n’a été mis en service.

## Qui est responsable

- **La salle** décide d’ouvrir un compte, saisit sa fiche, encaisse, et choisit ce qu’elle écrit (noms du tableau, numéro de téléphone d’un joueur, licence FECABI si le joueur la donne). Pour les tickets, les tampons de fidélité et le tableau de sa soirée, la salle est responsable du traitement qu’elle fait à son comptoir.
- **CueSync** fournit l’écran et, en local, le programme qui garde ces écritures. CueSync n’est pas la salle, n’est pas la banque, n’est pas Orange, n’est pas MTN, et n’est pas la FECABI. CueSync ne vérifie pas une licence. Le numéro affiché est celui que le joueur a tapé.
- **Le joueur** saisit son téléphone, son mot de passe et, s’il le veut, son nom et un numéro de licence.

Les deux peuvent être responsables en même temps, pour des choses différentes : la salle pour l’usage au comptoir, CueSync pour le programme qui stocke. La répartition exacte, le fondement, et les mentions à afficher aux personnes se décident avec le conseil. Ce paragraphe ne les tranche pas.

## Où sont les données, et combien de temps

Dans cette version, les comptes, les mots de passe condensés (scrypt), les tickets, la fidélité, les fiches et les tableaux sont dans un fichier JSON sur l’ordinateur qui exécute le comptoir. Ils restent tant que ce fichier n’est pas effacé. Il n’y a pas de durée légale réglée ici, pas de sauvegarde distante, pas de pays d’hébergement autre que la machine locale. Un déploiement futur devra dire le lieu, la durée, et qui peut effacer. Ce dépôt ne le fait pas.

Le navigateur garde un jeton de session et peut garder le dernier catalogue public. Vider les données du site retire cette copie d’écran. Cela ne retire pas le fichier du comptoir.

## Ce que la caisse n’est pas

La caisse de CueSync enregistre un moyen : espèces, Orange, MTN ou fidélité. Orange et MTN, dans cet écran, notent le moyen. Ils ne prélèvent rien sur un téléphone. La fidélité est un compteur de tampons, pas un paiement opérateur.

CueSync n’est pas une caisse enregistreuse certifiée. Ce n’est pas un outil de comptabilité. L’export CSV est un fichier texte pour la salle. Il ne remplace pas un livre comptable, une déclaration, ni un contrôle. Les totaux affichés sont ceux des écritures enregistrées, rien de plus.

## Ce qu’il reste à faire avec un conseil

Lieu d’hébergement réel, durées de conservation, information des personnes, contrat avec la salle, et le point de savoir si cette caisse peut être utilisée telle quelle pour encaisser au Cameroun. Tant que ce conseil n’a pas répondu, cette note ne suffit pas pour vendre l’encaissement comme un produit fini.
