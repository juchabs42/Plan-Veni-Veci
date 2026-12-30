# Prépa Andorre

Application mobile (PWA) pour suivre un plan d'entraînement.

- **Plan :** `plan.enc.json`, chiffré (AES-GCM, clé dérivée d'un code par PBKDF2). Le code n'est jamais dans ce dépôt. Il est tapé une fois, puis la clé est gardée sur le téléphone et dans le profil privé du compte.
- **Séances :** dans Supabase, table `training_sessions`, lisibles par le seul compte propriétaire.
- **Mise à jour :** automatique à l'ouverture. Seules les séances à venir dont le plan a changé sont réécrites. Séances faites, notes et déplacements sont conservés.

## Nouvelle semaine

```
node tools/plan.mjs dechiffrer plan.enc.json training-plan.json code.txt
# modifier training-plan.json, puis :
node tools/plan.mjs chiffrer training-plan.json plan.enc.json code.txt
python3 tools/widget_plan.py training-plan.json data.json   # à publier dans le widget privé
```

`training-plan.json`, `data.json` et `code.txt` sont ignorés par Git : ne jamais les ajouter.
