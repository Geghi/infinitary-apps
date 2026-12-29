---
title: Wenn deine CI nur wenige Läufe zugleich schafft
description: Begrenze die Überprüfungsläufe eines Projekts in seinen eigenen CI-Dateien auf das, was seine Runner schaffen, und so liest Infinitary einen Lauf, der in dieser Warteschlange wartet.
---

Jedes Crewmitglied, das einen Branch pusht, und jedes Bündel von Änderungen, die du genehmigt hast, startet einen Lauf der Überprüfungen deines Projekts.
Hat deine CI nur wenige Runner, können sich diese Läufe stauen und sich gegenseitig bremsen.
Infinitary setzt keine eigene Grenze: Die Grenze steht in den CI-Dateien deines Projekts, wo deine CI sie für alle durchsetzt, Menschen eingeschlossen.
Diese Seite gibt dir die Zeilen für GitHub Actions, GitLab CI und Bitbucket Pipelines.

## Wie Infinitary einen wartenden Lauf liest {#how-infinitary-reads-a-waiting-run}

Ein Lauf, den deine CI zurückhält, bis ein anderer Lauf fertig ist, gilt als wartend in der Warteschlange seiner CI, nicht als laufend.
Die Zeile der Überprüfungen in der Aufgabe, die Überprüfungen auf der Karte zum Zusammenführen, das Panel Bündel und das, was die Crew liest, sagen das alle, zusammen mit der Wartezeit, etwa „wartet seit 40 Min. in der Warteschlange seiner CI“.
Die Änderung eines Crewmitglieds wird zwei Stunden lang beobachtet, während ihre Überprüfungen laufen.
Zeit, die ihr Lauf wartet, während ein anderer Lauf desselben Projekts läuft, zählt nicht zu diesen zwei Stunden, sodass eine lange Warteschlange die Beobachtung nicht beendet, bevor der Lauf startet.
Läuft sonst nichts vom Projekt, zählt das Warten wie gewohnt: Ein Lauf, den nie eine Maschine übernimmt, beendet die Beobachtung trotzdem nach zwei Stunden, und das Crewmitglied erfährt, dass er nie gestartet ist.
Jede Beobachtung endet 24 Stunden nach ihrem Beginn, wie lange ihr Lauf auch wartet.
Endet eine Beobachtung, bevor ihre Überprüfungen fertig sind, erfährt das Crewmitglied, wie lange ihr Lauf in der Warteschlange gewartet hat, getrennt davon, wie lange er gelaufen ist.
Bündel bleiben unverändert: Sie bilden sich, laufen und werden zusammengeführt wie bisher, und der Lauf eines Bündels wartet in derselben Warteschlange, bis er an der Reihe ist.

## GitHub Actions {#github-actions}

Füge dem Workflow, der deine Überprüfungen ausführt, einen `concurrency`-Block hinzu.
Die erste Gruppe stoppt eine ersetzte Version desselben Branches: Pusht ein Crewmitglied erneut, wird der Lauf auf der älteren Version abgebrochen.
Die zweite Gruppe, am Job, lässt jeweils einen schweren Lauf durch und lässt die anderen der Reihe nach warten.
Bündel verwenden Branches, deren Namen mit `infinitary-batch/` beginnen, also bekommt ein Bündel einen eigenen Platz und wartet nie hinter dem Lauf einer Aufgabe.
Projekte, die [den Namen Infinitary weglassen](#keep-infinitarys-name-out-of-your-repository), können hier stattdessen `merge-batch/` verwenden.

```yaml
concurrency:
  # stop a replaced version of the same branch
  group: ci-${{ github.workflow }}-${{ github.event_name }}-${{ github.head_ref || github.ref }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}
jobs:
  test:
    concurrency:
      # one heavy run at a time; the batch in its own place
      group: heavy-${{ startsWith(github.head_ref || github.ref_name, 'infinitary-batch/') && 'batch' || 'other' }}
      queue: max
```

Schreib den Namen deines Standardbranches anstelle von `main`, damit ein Lauf darauf nie abgebrochen wird.
Mit `queue: max` warten bis zu 100 Läufe in einer Gruppe und starten in der Reihenfolge, in der sie ankamen.
Für jeweils einen Lauf ohne eigenen Platz für Bündel gib der Gruppe des Jobs einen festen Namen, etwa `heavy`.
Ein abgebrochener Lauf verlässt die Warteschlange, und der nächste startet.
Diese Zeilen liefen genau so auf einem Test-Repository: Läufe in einer Gruppe warteten und starteten dann der Reihe nach, der Lauf eines Bündels startete sofort, und ein neuerer Push brach die ältere Version ab.

### queue: max auf einer geteilten Gruppe behalten {#keep-queue-max-on-a-shared-group}

Ohne `queue: max` lässt GitHub in einer Gruppe nur einen Lauf warten: Ein neuerer wartender Lauf bricht den älteren ab.
Infinitary liest eine abgebrochene Überprüfung als fehlgeschlagen, also hält ein so abgebrochener Lauf eines Bündels dieses Bündel an, bis er erneut ausgeführt wird.

## GitLab CI {#gitlab-ci}

Markiere Jobs als unterbrechbar und lass einen neuen Commit sie abbrechen, damit eine ersetzte Version stoppt.
Eine `resource_group` lässt jeweils einen Job der Gruppe laufen, und die anderen warten.
Eine Regel im Workflow gibt Bündeln eine eigene Gruppe.

```yaml
workflow:
  auto_cancel:
    on_new_commit: interruptible
  rules:
    - if: $CI_COMMIT_BRANCH =~ /^infinitary-batch\//
      variables:
        RUN_PLACE: batch
    - when: always
      variables:
        RUN_PLACE: other
default:
  interruptible: true
test:
  resource_group: heavy-$RUN_PLACE
```

Ein Job, der auf seine Gruppe wartet, gilt als wartend in der Warteschlange seiner CI, ebenso eine Pipeline, die erstellt oder ausstehend ist.
Um wartende Jobs in der Reihenfolge zu starten, in der sie ankamen, stell den Verarbeitungsmodus der Ressourcengruppe über die API von GitLab auf „älteste zuerst“.
Diese Zeilen folgen der Dokumentation von GitLab und liefen noch nicht auf einem Testprojekt.

## Bitbucket Pipelines {#bitbucket-pipelines}

Eine `concurrency-group` an einem Step lässt im ganzen Repository jeweils einen Step der Gruppe laufen, und die anderen warten.
Gib den Steps auf `infinitary-batch/`-Branches eine eigene Gruppe.

```yaml
pipelines:
  default:
    - step:
        name: Test
        concurrency-group: heavy-other
        script:
          - ./run-tests
  branches:
    "infinitary-batch/**":
      - step:
          name: Test
          concurrency-group: heavy-batch
          script:
            - ./run-tests
```

Eine Pipeline, deren Steps noch nicht gestartet sind, gilt als wartend in der Warteschlange ihrer CI.
Die Dateien von Bitbucket haben keinen Eintrag, der eine ersetzte Version eines Branches stoppt, also behält die Pipeline einer älteren Version ihren Platz, bis sie endet oder jemand sie stoppt.
Diese Zeilen folgen der Dokumentation von Bitbucket und liefen noch nicht auf einem Test-Repository.

## Den Namen Infinitary aus deinem Repository heraushalten {#keep-infinitarys-name-out-of-your-repository}

Bündel-Branches beginnen mit `infinitary-batch/`, und auch die Merge-Zeilen und versteckten Kommentarmarken der App tragen ihren Namen.
Um den Namen aus einem Projekt herauszuhalten, öffne es unter **Einstellungen → Projekte** und schalte **Den Namen Infinitary weglassen** ein; anfangs ist das aus.
Ab dem nächsten Bündel beginnen Bündel-Branches mit `merge-batch/`; ein schon offenes Bündel behält seinen Namen.

`infinitary-batch/` funktioniert weiter: Solange eine Datei auf deinem Haupt-Branch es verwendet, etwa die Zeilen oben, behalten Bündel diesen Namen.
Um zum neuen Namen zu wechseln, schreib in diesen Zeilen `merge-batch/` an seine Stelle und führ die Änderung zusammen.
Eine Regel außerhalb deiner Dateien, etwa ein Regelsatz für Branches oder ein Muster in Jenkins, kann Infinitary nicht lesen; ergänze dort `merge-batch/`, bevor du das einschaltest.

### Was den Namen noch zeigen kann {#what-can-still-show-the-name}

- Die Zeile, die sagt, dass ein Crewmitglied einen Kommentar geschrieben hat: Schalte **KI-Unterstützung offenlegen** auf der Seite des Projekts aus oder formuliere sie um.
- Ein Ordner `.infinitary`: Behalte diese Einstellungen stattdessen in der App.
- Ein Commit, dessen Autor niemand benannt hat: Leg deinen Namen in Git fest oder in **Commits als** unter **Einstellungen → Integrationen**.
- Die GitHub-Seite, auf der die Inhaberin oder der Inhaber einer Organisation die App freigibt: Melde dich stattdessen über **GitHub CLI verwenden** an.

Nichts verbirgt den Namen im Verlauf, den du schon hast, in den eigenen Protokollen deines Hosts oder in dem, was Menschen und andere Werkzeuge schreiben.

## Frag den ersten Offizier {#ask-the-first-mate}

Der erste Offizier kann diese Zeilen für dich hinzufügen: Bitte ihn, die Überprüfungsläufe deines Projekts auf einen zugleich oder auf das zu begrenzen, was deine Runner schaffen, und er bearbeitet die CI-Datei als Änderung, die du prüfst und zusammenführst.
Urteile über die Läufe, die ein Crewmitglied selbst startet, etwa nicht die ganze Testsuite für eine kleine Änderung laufen zu lassen, schreibst du in `AGENTS.md` oder `CLAUDE.md` deines Projekts, die jedes Crewmitglied liest.
Bündel und die eigenen Pushes der App lesen diese Dateien nicht; die Grenze in der CI-Datei gilt auch für sie.

## Weiter {#next}

- [Projekte](/de/projects/): ein Projekt hinzufügen und wählen, wie seine Änderungen zusammengeführt werden.
- [Projektdateien](/de/project-files/): die Einstellungen eines Projekts neben seinem Code aufbewahren.
