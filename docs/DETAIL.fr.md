# Routage OpenRouter

Choisissez, par modèle, quel fournisseur en amont ou point de terminaison précis OpenRouter utilise. Le greffon s’applique aux modèles déjà configurés sur une route OpenRouter de DeepSeek Harness et laisse la route, le modèle et l’identifiant visibles dans DSH sans modification.

L’interface est disponible en **anglais**, **français** et **portugais du Portugal**. Dans **Greffons → Routage OpenRouter**, le champ **Langue de l’interface** permet de choisir l’une de ces trois langues ou **Automatique**, qui suit la langue de DeepSeek Harness. Le choix s’applique à tout le greffon (page de configuration, panneau latéral, bouton et avertissements) et est enregistré dans le profil.

## Utilisation

1. Ouvrez **Greffons → Routage OpenRouter**.
2. Cliquez sur **Ajouter une règle**.
3. Confirmez la route et le modèle (pré-remplis avec le modèle par défaut actuel lorsque c’est possible). Vous pouvez saisir un identifiant exact, un préfixe comme `deepseek` ou un joker comme `deepseek/*`.
4. Choisissez le mode :
   - **Uniquement les fournisseurs choisis** — envoie `provider.only` ; aucune alternative n’est autorisée sauf si vous cochez la case des fournisseurs alternatifs.
   - **Préférer dans cet ordre** — envoie `provider.order` ; les alternatives sont autorisées par défaut. Décochez la case pour n’essayer que les fournisseurs de la liste ordonnée.
5. Choisissez des fournisseurs ou des points de terminaison dans la liste chargée pour le modèle (ou saisissez un identifiant de routage à la main). La liste inclut des fournisseurs entiers comme `fireworks` et des points de terminaison précis comme `fireworks/spot/flex` ou `deepinfra/fp8`. Utilisez les flèches pour réordonner en mode de préférence ordonnée.
6. Cliquez sur **Enregistrer**.

Les règles sont évaluées de haut en bas et la première correspondance décide. Une règle sans fournisseur exclut ce modèle du routage. Si aucun modèle OpenRouter configuré ne correspond à une règle, la page avertit que la règle n’a aucun effet.

## Comportement attendu

Après l’enregistrement, **Préférence de fournisseur active pour : …** confirme que la règle est appliquée. Les requêtes pour ce modèle passent par l’adaptateur natif pi-ai avec le champ `provider` d’OpenRouter renseigné. Le sélecteur de modèles n’affiche pas de fournisseurs internes en double.

La section **Derniers fournisseurs en amont observés** montre le fournisseur en amont qu’OpenRouter a signalé pour chaque requête redirigée (route, modèle, fournisseur ayant servi, préférence envoyée et résumé du routage). Elle est alimentée par `openrouter_metadata` d’OpenRouter, que le greffon demande sur les appels redirigés, et se met à jour automatiquement. Les observations restent en mémoire uniquement : elles repartent vides après un redémarrage et couvrent les requêtes faites depuis le démarrage du greffon.

La politique **adaptative** optionnelle parcourt la liste de fournisseurs de la règle dans l’ordre configuré, essaie le candidat suivant en cas d’échec avant tout contenu ou de pause, et marque les points de terminaison lents ou en échec pour une pause qui commence à 3 minutes et croît exponentiellement avec les échecs répétés (`180000 ms` de base, ×2 par série, jusqu’à 6 h ; les erreurs HTTP 400/413/422, 429 et 5xx refroidissent immédiatement et font le même backoff). Un **fournisseur fixe (sticky)** (`adaptive.sticky`, activé par défaut) mémorise le dernier fournisseur ayant servi une requête saine et l’essaie d’abord pendant 30 minutes (`stickyMs`), de sorte que les requêtes suivantes ne reviennent plus en haut de la liste pour réessayer les fournisseurs en échec ; modifier les règles/la configuration adaptative efface cette mémoire. Les avertissements write-guard sont dédupliqués par session/slug pendant 5 minutes. Le seuil du premier jeton utilise un budget qui augmente avec l’invite estimée (`2500 ms + 40 ms par 1k jetons`, ~10,5 s à 200k jetons), ne s’applique que lorsqu’un autre candidat reste disponible et ne coupe jamais le dernier candidat disponible ; lorsque tous les candidats sont en pause, le premier candidat de l’ordre préféré est sondé plutôt que de refuser la requête. `paidFallback: false` (par défaut) s’arrête et avertit lorsque la liste configurée est épuisée, au lieu d’envoyer une requête hors liste. Il enregistre aussi, par route/modèle, une offre de récupération actionnable au lieu de changer le routage en silence. L’offre du composeur/panneau propose **Réessayer à partir du premier fournisseur** (réinitialise la mémoire sticky et les cooldowns de ce modèle et repart du haut de la liste), **Utiliser OpenRouter directement** pendant 10/30/60 min, ou **Garder mon ordre, autoriser le fallback** pendant la même durée (`order` avec `allow_fallbacks: true`). Les modes temporisés affichent un avis persistant avec les minutes restantes et **Revenir à mes fournisseurs** ; ils ne s’appliquent qu’à cette route/modèle, vivent en mémoire et sont effacés en modifiant les règles/la configuration adaptative ou en désactivant le routage. Le panneau de la barre latérale droite affiche le fournisseur effectif, la bascule, les jetons, le cache, la TTFT, les tok/s et le coût du tour/de la session ; les valeurs `usage.cost` de l’API restent séparées des estimations locales du catalogue. Un renvoi d’un grand contexte vers un candidat sans cache chaud confirmé émet un avertissement dans le panneau/composeur.

Un journal JSONL opt-in (`log: true`) est écrit dans `$DSH_HOME/logs/openrouter-routing/`, un fichier par jour, supprimé après 10 jours.

Le nom de route (`openrouter-primalabs` dans ce profil) n’est qu’une étiquette ; il ne force pas le trafic vers PrimaLabs. Sélectionner `fireworks/spot/flex` envoie cet identifiant exact dans `provider.only` ou `provider.order`.

Un identifiant de fournisseur entier comme `fireworks` couvre tous les points de terminaison éligibles de Fireworks. Un identifiant de point de terminaison complet comme `fireworks/spot/flex` cible ce point de terminaison précis. Pour privilégier Fireworks Spot/Flex sans échouer lorsque son pool partagé est limité, utilisez **Préférer dans cet ordre**, placez `fireworks/spot/flex` en premier, ajoutez un ou deux points de terminaison fiables ensuite (par exemple `deepinfra/fp8` et `together/spot`) et laissez la case des fournisseurs alternatifs décochée pour n’utiliser que les points de terminaison listés.

## Limites

- Uniquement les modèles `openai-completions` sur les routes dont l’URL de base est `openrouter.ai` (ou un sous-domaine) ou dont l’identifiant de route est `openrouter`.
- Uniquement les modèles déjà configurés dans **Paramètres → Modèles**.
- Pas d’options de quantification, `service_tier` ou proxy de compression. Un point de terminaison de niveau peut tout de même être ciblé par son identifiant complet, par exemple `fireworks/spot/flex`.
- La politique adaptative ne peut pas changer de fournisseur après l’émission de texte ou d’arguments d’outils, ne peut garantir ni un cache touché ni un cache chaud sur un autre point de terminaison, et ne connaît pas la TTFT/débit côté fournisseur depuis le catalogue ; ces métriques sont des mesures locales d’horloge.
- Le coût signalé par l’API n’est disponible que lorsque OpenRouter inclut `usage.cost` ; sinon il apparaît comme absent. Les estimations du catalogue utilisent les prix en cache des points de terminaison et peuvent supposer le prix d’entrée pour les écritures de cache lorsque le point de terminaison n’en annonce pas.
- Conçu pour DSH `0.4.0-rc.1` ; à retester après une mise à jour de DSH.
- La liste des points de terminaison provient de l’API publique d’OpenRouter et peut être obsolète. OpenRouter valide toujours chaque requête ; un point de terminaison listé peut être temporairement limité (429) ou rejeter une requête (400). Utilisez des alternatives ordonnées ou la case des fournisseurs alternatifs dans ce cas.
