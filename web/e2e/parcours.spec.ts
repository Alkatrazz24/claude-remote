import { expect, test } from "@playwright/test";

// Les parcours de la maquette, avec le faux Claude : démarrer la principale, forker,
// lancer une sous-session sur worker-1, voir l'arbre et les machines.

test.describe.configure({ mode: "serial" });

test("démarrer la session principale et voir Claude répondre", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Nouvelle session" })).toBeVisible();
  await expect(page.getByText("En direct")).toBeVisible();

  await page.getByLabel("Premier message").fill("Vérifie le RAID du serveur");
  await page.getByRole("button", { name: "Démarrer la session" }).click();
  await expect(page.getByRole("list", { name: "Démarrage" })).toBeVisible();

  await expect(page.getByRole("heading", { name: "Vérifie le RAID du serveur" })).toBeVisible();
  await expect(page.getByText("cat /proc/mdstat")).toBeVisible();
  await expect(page.getByText("md0 est sain")).toBeVisible();
  await expect(page.locator(".head .pill")).toHaveText("attend ton message");

  // Un second message reprend la même session.
  await page.getByLabel(/Message à/).fill("Et le dossier ?");
  await page.getByRole("button", { name: "Envoyer" }).click();
  // La session est déjà ouverte : l'indicateur se voit pendant tout le tour (le premier tour, lui, peut finir
  // pendant la séquence de démarrage).
  await expect(page.getByText("Claude travaille sur main…")).toBeVisible();
  await expect(page.getByText("Reçu : Et le dossier ?")).toBeVisible();
});

test("changer de modèle et d'effort en pleine discussion, et voir le contexte", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Reçu : Et le dossier ?")).toBeVisible();
  await expect(page.locator(".jauge")).toHaveText(/\d+ %/); // le faux Claude rend compte de sa fenêtre
  await page.getByLabel("Modèle de la session").selectOption({ label: "Sonnet 5.5" });
  await expect(page.getByText("Modèle : Sonnet 5.5 · effort par défaut, à partir du prochain message")).toBeVisible();
  await page.getByLabel("Effort de la session").selectOption({ label: "Effort faible" });
  await expect(page.getByText("Modèle : Sonnet 5.5 · effort faible, à partir du prochain message")).toBeVisible();

  await page.getByLabel(/Message à/).fill("compacte l'historique");
  await page.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByText(/Contexte compacté automatiquement : [\d,]+ k tokens résumés/)).toBeVisible();
  await expect(page.getByText("Contexte compacté, je continue avec le résumé.")).toBeVisible();
  await expect(page.locator(".side")).toContainText("Dernier modèleSonnet 5.5");
  await expect(page.locator(".side")).toContainText(/Compactions\d\d:\d\d \(auto/);
});

test("une longue session se lit à la molette : le fil ne ramène pas en bas", async ({ page }) => {
  await page.goto("/");
  const fil = page.locator(".msgs");
  await expect(page.getByText("Contexte compacté, je continue avec le résumé.")).toBeVisible();
  for (let i = 1; (await fil.evaluate((el) => el.scrollHeight <= el.clientHeight)) && i < 8; i++) {
    await page.getByLabel(/Message à/).fill(`Remplissage ${i}`);
    await page.getByRole("button", { name: "Envoyer" }).click();
    await expect(page.getByText(`Reçu : Remplissage ${i}`)).toBeVisible();
    await expect(page.locator(".head .pill")).toHaveText("attend ton message");
  }
  await expect(page.getByRole("button", { name: "Envoyer" })).toBeInViewport(); // la saisie reste à l'écran
  await page.waitForTimeout(600); // la fin du défilement doux vers le dernier message
  await fil.evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(page.getByRole("button", { name: /Aller en bas/ })).toBeVisible();
  await page.getByLabel(/Message à/).fill("Pendant que je relis");
  await page.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByRole("button", { name: /\d+ nouveaux?/ })).toBeVisible();
  // On n'a pas été ramené en bas : on lit toujours le haut du fil.
  expect(await fil.evaluate((el) => el.scrollTop)).toBeLessThan(100);
  await expect(page.locator(".head .pill")).toHaveText("attend ton message");
  await page.getByRole("button", { name: /\d+ nouveaux?/ }).click();
  await expect(page.getByText("Reçu : Pendant que je relis")).toBeInViewport();
  await expect(page.locator(".en-bas")).toHaveCount(0);
});

test("forker ici crée une branche sans toucher à l'origine", async ({ page }) => {
  await page.goto("/"); // l'écran par défaut est la principale ouverte
  await expect(page.getByRole("heading", { name: "Vérifie le RAID du serveur" })).toBeVisible();
  // Attendre que tout l'historique soit affiché avant de compter les messages.
  await expect(page.getByText("Reçu : Et le dossier ?")).toBeVisible();
  const before = await page.locator(".msgs > *").count();

  await page.getByRole("button", { name: "Forker ici" }).click();
  await expect(page.getByRole("heading", { name: "Fork de Vérifie le RAID du serveur" })).toBeVisible();
  await expect(page.getByText(/l'historique jusque-là est copié/)).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Fork créé");

  await page.getByLabel(/Message à/).fill("Essaie une autre piste");
  await page.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByText("Reçu : Essaie une autre piste")).toBeVisible();

  await page.getByRole("link", { name: /^Vérifie le RAID du serveur/ }).first().click();
  await expect(page.getByRole("heading", { name: "Vérifie le RAID du serveur" })).toBeVisible();
  await expect(page.getByText("Essaie une autre piste")).toHaveCount(0);
  await expect(page.locator(".msgs > *")).toHaveCount(before);
});

test("une sous-session sur worker-1, puis l'arbre et les machines", async ({ page }) => {
  await page.goto("/#/nouvelle");
  await page.getByRole("button", { name: /worker-1/ }).click();
  await expect(page.getByRole("button", { name: /Sous-session de la principale/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Premier message").fill("Prépare worker-1");
  await page.getByRole("button", { name: "Démarrer la session" }).click();
  await expect(page.getByText("Reçu : Prépare worker-1")).toBeVisible();
  await expect(page.getByText("Sous-session de « Vérifie le RAID du serveur »")).toBeVisible();

  await page.getByRole("link", { name: "Arbre des sessions" }).click();
  const graph = page.getByRole("img", { name: "Arbre des sessions dans le temps" });
  await expect(graph.locator("path.lane")).toHaveCount(3);
  await expect(graph.locator('path[data-kind="fork"]')).toHaveAttribute("stroke-dasharray", "5 4");
  await page.locator(".glabels").getByRole("button", { name: /Prépare worker-1/ }).click();
  await expect(page.locator(".detail")).toContainText("Nouvelle session avec une consigne courte");

  await page.getByRole("link", { name: /Machines/ }).click();
  await expect(page.getByRole("row", { name: /main/ })).toContainText("nœud de contact");
  await expect(page.getByRole("row", { name: /worker-1/ })).toContainText("relais");
});

test("une erreur de Claude s'affiche dans le fil", async ({ page }) => {
  await page.goto("/#/nouvelle");
  await page.getByRole("button", { name: /Session indépendante/ }).click();
  await page.getByLabel("Premier message").fill("provoque une erreur");
  await page.getByRole("button", { name: "Démarrer la session" }).click();
  await expect(page.getByRole("alert")).toContainText("erreur demandée");
  await expect(page.locator(".head .pill")).toHaveText("en erreur");
});

test("l'orchestrateur propose une sous-session, l'utilisateur la lance, le résultat revient une fois", async ({ page }) => {
  await page.goto("/"); // la principale ouverte
  await page.getByLabel(/Message à/).fill("Lance une sous-session pour préparer worker-1");
  await page.getByRole("button", { name: "Envoyer" }).click();

  const card = page.locator("[data-launch]").last();
  await expect(card).toContainText("L'orchestrateur propose une sous-session · Préparer worker-1");
  await expect(card).toContainText("Vérifie le système.");
  // Une simple vérification : Claude propose le modèle le plus léger, modifiable avant de lancer.
  await expect(card.getByLabel("Modèle")).toHaveValue("claude-haiku-5-5");
  await expect(card).toContainText("choisi par Claude pour cette tâche");
  await expect(page.getByText("Proposer une sous-session · Préparer worker-1")).toBeVisible();
  // Rien n'est lancé sans accord : la sous-session n'existe pas encore.
  await expect(page.getByRole("navigation", { name: "Sessions" }).getByText("Préparer worker-1")).toHaveCount(0);

  await card.getByRole("button", { name: "Lancer" }).click();
  await expect(card).toContainText("Sous-session lancée avec ton accord");
  await expect(card).toContainText("Haiku 5.5 · effort faible");
  await expect(page.locator(".result").filter({ hasText: "Résultat renvoyé par" })).toContainText("Debian GNU/Linux 12");
  await expect(page.getByText("Bien reçu. La sous-session a terminé")).toBeVisible();
  await expect(page.locator(".result").filter({ hasText: "Résultat renvoyé par" })).toHaveCount(1);

  await card.getByRole("link", { name: /Préparer worker-1/ }).click();
  await expect(page.getByRole("heading", { name: "Préparer worker-1" })).toBeVisible();
  await expect(page.locator(".copied").filter({ hasText: "Consigne de" })).toContainText("Vérifie le système.");
  await expect(page.getByText("Renvoyé à la session principale", { exact: true })).toBeVisible();
  await expect(page.locator(".head .pill")).toHaveText("terminée");
  await expect(page.locator(".side")).toContainText("Dernier modèleHaiku 5.5");
  await expect(page.locator(".side")).toContainText(/Tokens[\d,]+ k/);
});

test("refuser une proposition : rien n'est lancé", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(/Message à/).fill("Encore une sous-session, s'il te plaît");
  await page.getByRole("button", { name: "Envoyer" }).click();
  const card = page.locator("[data-launch]").last();
  await card.getByRole("button", { name: "Refuser" }).click();
  await expect(card).toContainText("Sous-session refusée");
  await expect(page.getByText("Compris, je ne lance rien.")).toBeVisible();
});

test("un fork montre l'historique copié de sa session d'origine", async ({ page }) => {
  await page.goto("/#/arbre");
  await page.locator(".glabels").getByRole("button", { name: /Fork de Vérifie le RAID/ }).click();
  await page.locator(".detail").getByRole("link", { name: "Ouvrir" }).click();
  const history = page.getByLabel("Historique copié de « Vérifie le RAID du serveur »");
  await expect(history).toContainText("md0 est sain");
  await expect(history).not.toContainText("Lance une sous-session"); // ajouté après le fork
});

test("une commande à risque attend ton accord, puis s'exécute", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(/Message à/).fill("Installe htop");
  await page.getByRole("button", { name: "Envoyer" }).click();

  const card = page.getByRole("group", { name: "Demande d'accord : installation ou mise à jour de paquets" });
  await expect(card).toContainText("dnf install -y htop");
  await expect(page.locator(".head .pill")).toHaveText("attend ton accord");
  await expect(page.getByText("Installé : htop-3.3.0")).toHaveCount(0); // rien avant la réponse

  await card.getByRole("button", { name: "Autoriser" }).click();
  await expect(page.locator("[data-permission]").last()).toContainText("Autorisé par toi");
  await expect(page.getByText("Installé : htop-3.3.0")).toBeVisible();
  await expect(page.getByText("C'est fait.")).toBeVisible();
});

test("une commande irréversible est refusée sans même demander", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(/Message à/).fill("Formate le disque sdb");
  await page.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByText(/Refusé par claude-remote : claude-remote a bloqué Bash : formatage/)).toBeVisible();
  await expect(page.getByText("ne doit jamais s'afficher")).toHaveCount(0);
  await expect(page.locator("[data-permission]")).toHaveCount(1); // seulement celle du test précédent
});

test("la console : vue d'ensemble relevée, Ctrl K, sourdine et demandes à valider", async ({ page }) => {
  await page.goto("/#/ensemble");
  await expect(page.getByRole("heading", { name: "Vue d'ensemble" })).toBeVisible();
  // En démo, worker-1 est relevé (lectures inventées) dès le démarrage du serveur.
  await expect(page.locator(".mtable").getByText("worker-1")).toBeVisible();
  await expect(page.getByText("4/4")).toBeVisible();
  // Le même paquet à mettre à jour sur plusieurs machines tient en une seule ligne.
  const secu = page.locator(".triage").filter({ hasText: "Mises à jour de sécurité" });
  await expect(secu).toHaveCount(1);
  await expect(secu.getByRole("link", { name: "worker-1" })).toBeVisible();

  await page.keyboard.press("Control+k");
  await page.getByLabel("Rechercher").fill("alertes");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Alertes" })).toBeVisible();
  await page.getByRole("button", { name: "Sourdine 24 h" }).first().click();
  await expect(page.getByRole("heading", { name: "En sourdine" })).toBeVisible();
  await page.getByRole("button", { name: "Réveiller" }).click();
  await expect(page.getByRole("heading", { name: "En sourdine" })).toHaveCount(0);

  await page.keyboard.press("d");
  await expect(page.getByRole("dialog", { name: "Demandes à valider" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Demandes à valider" })).toHaveCount(0);
});

test("la fiche d'une machine : relevé, historique, redémarrage confirmé puis suivi dans les actions en bas", async ({ page }) => {
  await page.goto("/#/machine/worker-1");
  await expect(page.getByRole("heading", { name: "worker-1" })).toBeVisible();
  await expect(page.getByText(/Debian GNU\/Linux 12/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Disques" })).toBeVisible();
  await page.getByRole("button", { name: "Redémarrer maintenant" }).click();
  await page.getByRole("button", { name: "Confirmer : redémarrer maintenant" }).click();
  await expect(page.getByRole("status")).toContainText("Redémarrer la machine : lancé");
  const taches = page.getByRole("region", { name: "Actions" });
  await expect(taches.getByRole("cell", { name: "Redémarrer la machine" })).toBeVisible();
  await expect(taches.locator(".pill").first()).toHaveText("fait");
});

test("un cluster : carte de chaleur, réseau, logiciels, et la fiche d'un nœud en un clic", async ({ page }) => {
  await page.goto("/#/env/cluster-a");
  await expect(page.getByRole("heading", { name: "Carte de chaleur" })).toBeVisible();
  await expect(page.locator(".heatmap tbody tr")).toHaveCount(3);
  await page.getByRole("link", { name: "Logiciels" }).click();
  await expect(page.getByRole("heading", { name: "Versions" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "podman" })).toBeVisible();
  await page.getByRole("link", { name: "Réseau" }).click();
  await expect(page.getByText("22 · sshd")).toBeVisible();
  await page.getByRole("navigation", { name: "Environnements" }).getByRole("link", { name: /gpu-2/ }).click();
  await expect(page.getByRole("heading", { name: "gpu-2" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Fil d'Ariane" })).toContainText("cluster-a");
});

test("review ponytail d'une session, une remarque à corriger, puis clôture avec compte rendu", async ({ page }) => {
  await page.goto("/#/arbre");
  await page.locator(".glabels").getByRole("button", { name: /^Vérifie le RAID du serveur/ }).first().click();
  await page.locator(".detail").getByRole("link", { name: "Ouvrir" }).click();
  await expect(page.getByRole("heading", { name: "Vérifie le RAID du serveur" })).toBeVisible();
  await page.getByRole("button", { name: "◆ Review ponytail" }).click();
  await expect(page.getByRole("heading", { name: "Review ponytail · Vérifie le RAID du serveur" })).toBeVisible();
  const remarques = page.locator(".review");
  await expect(remarques).toContainText("ne regarde que md0");
  await remarques.getByRole("button", { name: "Ignorer" }).last().click();
  await expect(remarques).toContainText("ignorée");

  await page.getByRole("button", { name: "Clore…" }).click();
  await page.getByLabel(/Compte rendu/).fill("Review lue, rien à corriger.");
  await page.getByRole("dialog", { name: "Clore la session" }).getByRole("button", { name: "Clore" }).click();
  await expect(page.locator(".cloture")).toContainText("Review lue, rien à corriger.");
  await expect(page.locator(".head .pill")).toHaveText("terminée");
});

test("paramètres › sécurité : lancer le diagnostic du poste, puis retrouver les clés SSH", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Paramètres" }).getByRole("link", { name: /Sécurité/ }).click();
  await expect(page.getByRole("heading", { name: "Sécurité", exact: true })).toBeVisible();
  await page.getByLabel(/Ports ouverts et services exposés/).uncheck();
  await page.getByLabel("Précisions pour Claude").fill("Regarde surtout mes dépôts.");
  await page.getByRole("button", { name: "Lancer le diagnostic" }).click();
  await expect(page.getByRole("heading", { name: /^Diagnostic sécurité · / })).toBeVisible();
  await expect(page.getByText(/Regarde surtout mes dépôts/).first()).toBeVisible();
  await page.goto("/#/cles"); // l'ancienne adresse mène aux clés SSH, dans Sécurité
  await expect(page.getByRole("heading", { name: "Clé de l'app" })).toBeVisible();
});

test("l'équipe Claude d'un cluster : ouvrir le Claude Réseau et lui poser une question", async ({ page }) => {
  await page.goto("/#/env/cluster-a");
  await expect(page.getByRole("heading", { name: "Équipe Claude" })).toBeVisible();
  await page.getByRole("link", { name: "Réseau" }).click();
  await page.getByLabel("Demander au Claude Réseau").fill("Quels ports sont ouverts ?");
  await page.getByRole("button", { name: "Demander" }).click();
  await expect(page.getByRole("heading", { name: "Réseau · cluster-a" })).toBeVisible();
  await expect(page.getByText("Reçu : Quels ports sont ouverts ?")).toBeVisible();
  await page.goto("/#/env/cluster-a");
  await expect(page.locator(".membre").filter({ hasText: "Claude Réseau" }).getByRole("button", { name: "Reprendre" })).toBeVisible();
});

test("le graphe d'un cluster : ce qui casse si le serveur tombe, puis demander au Claude Graphe", async ({ page }) => {
  await page.goto("/#/env/cluster-a/graphe");
  await expect(page.getByRole("img", { name: "Graphe du cluster cluster-a" })).toBeVisible();
  await page.getByRole("button", { name: "Qu'est-ce qui casse si cluster-a tombe ?" }).click();
  await expect(page.getByRole("status")).toContainText("Si cluster-a tombe");
  await page.getByRole("button", { name: "gpu-1 (machine)" }).click();
  await expect(page.getByRole("button", { name: "Ce qui en dépend" })).toBeVisible();
  await page.getByRole("button", { name: "✳ Demander au Claude Graphe" }).click();
  await expect(page.getByRole("heading", { name: "Graphe · cluster-a" })).toBeVisible();
  await expect(page.getByText(/Explique le rôle de gpu-1/).first()).toBeVisible();
});

test("la fiche d'un nœud : onglet Graphe et documentation, sans métriques", async ({ page }) => {
  await page.goto("/#/machine/gpu-1");
  await page.getByRole("link", { name: "Graphe et documentation" }).click();
  await expect(page).toHaveURL(/#\/machine\/gpu-1\/documentation$/);
  await expect(page.getByRole("heading", { name: "Présentation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Documentation et mémoire de Claude" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Graphe du cluster gpu-1" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Historique" })).toHaveCount(0);
  await page.getByRole("link", { name: "cluster-a" }).first().click();
  await expect(page.getByRole("link", { name: "Graphe et documentation" })).toHaveAttribute("aria-current", "page");
});

test("les tâches d'un environnement : une répétitive avec un petit modèle, lancée en session, dans l'arbre du cluster", async ({ page }) => {
  await page.goto("/#/env/cluster-a/taches");
  await page.getByRole("button", { name: "Nouvelle tâche" }).click();
  await page.getByLabel("Titre").fill("Surveiller le RAID");
  await page.getByLabel("Consigne pour Claude").fill("cat /proc/mdstat");
  await page.getByLabel("Machine").selectOption("gpu-1");
  await page.locator("#t-cat").selectOption("repetitive");
  await expect(page.getByLabel("Modèle et effort")).toHaveValue("claude-haiku-5-5");
  await page.getByRole("button", { name: "Créer et lancer" }).click();
  const rep = page.getByRole("region", { name: "Répétitives" });
  await expect(rep.getByText("Surveiller le RAID")).toBeVisible();
  await expect(rep.getByText("toutes les heures")).toBeVisible();
  await page.getByRole("navigation", { name: "Environnement" }).getByRole("link", { name: "Arbre des sessions" }).click();
  await expect(page.getByRole("button", { name: /Tâche · Surveiller le RAID/ })).toBeVisible();
});
