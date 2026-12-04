# Répertoire des builds

Site de rangement des builds par catégorie (Académie, Cours Académique, Village, Ministère, Factions, Event), avec un bouton « Copier le code ».

- **Tout le monde** peut consulter les builds, voir le plan et la composition, et copier les codes.
- **L'administrateur** se connecte avec le bouton « Accès administrateur » pour ajouter, modifier ou supprimer des builds.
- Les builds sont enregistrés sur le serveur dans le fichier `builds.json`. Ils ne disparaissent pas quand on ferme la page.

Le serveur n'a aucune dépendance : il suffit de Node 18 ou plus récent.

## Mise en ligne sur Railway

1. **Mets ce dossier sur GitHub** dans un nouveau dépôt, en privé de préférence.
2. Sur Railway, choisis **New Project → Deploy from GitHub repo** puis sélectionne ce dépôt. Railway détecte Node et lance `npm start`.
3. Dans le service, onglet **Variables**, ajoute :

   | Variable | Valeur |
   |---|---|
   | `ADMIN_PASSWORD` | le mot de passe administrateur de ton choix |
   | `SESSION_SECRET` | une longue suite de caractères au hasard (au moins 32) |

4. **Ajoute un volume. Sans lui, les builds sont perdus à chaque redéploiement.**
   Ouvre la palette de commandes (Ctrl+K ou ⌘K) ou fais un clic droit sur le canevas du projet. Choisis de créer un volume, relie-le à ce service et indique le point de montage `/data`.
   Le serveur détecte le volume tout seul : tu n'as pas besoin de variable supplémentaire.
5. Dans **Settings → Networking**, clique sur **Generate Domain** pour obtenir l'adresse publique du site.

### Changer le mot de passe

Modifie `ADMIN_PASSWORD` dans les variables Railway. Le service redémarre, et les sessions déjà ouvertes restent valides jusqu'à leur expiration (7 jours).
Pour déconnecter tout le monde tout de suite, change aussi `SESSION_SECRET`.

## Sécurité

- Le mot de passe n'apparaît jamais dans le code ni dans la page. Il est seulement lu dans les variables du serveur.
- Une connexion réussie crée une session signée, gardée dans un cookie `HttpOnly` pendant 7 jours.
- Après 8 essais ratés, une adresse IP est bloquée pendant 15 minutes.
- Le serveur refuse toute modification (ajout, modification, suppression) sans session administrateur.

## Lancer en local

```bash
ADMIN_PASSWORD=monmotdepasse node server.js
# puis ouvre http://localhost:3000
```

Les données sont alors gardées dans `./data/builds.json`.
Au tout premier démarrage, ce fichier est créé à partir de `seed.json`, qui contient le build « Cimetière aux torii ».

## Sauvegarde

Tout tient dans `builds.json`, sur le volume. Pour le récupérer, utilise `railway volume browse` en ligne de commande, ou télécharge le fichier depuis l'interface du volume.
