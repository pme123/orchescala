# Z9nAI Orch Spec

Prozess-Spezifikationen für Orchescala/Camunda — als App statt als
Confluence-Seite. Reine Client-Applikation ohne Backend: die Daten liegen als
JSON-Dateien in einem geteilten Ordner, entweder in **SharePoint** (direkt
über Microsoft Graph mit der Entra-Anmeldung, jeder Browser) oder in einem
**lokalen Ordner** (File System Access API, Chrome/Edge; auch OneDrive-/
Drive-Sync-Ordner). Am Orch Studio kommt ein dritter Speicher dazu, wenn es
ihn anbietet: das **Studio** selbst (siehe «Am Orch Studio» unter
[Anmeldung](#anmeldung-microsoft-entra-id)).

Gleiche Technologie und gleiches Design wie
[arch-review](https://github.com/z9nai/arch-review) und
[z9nai-hours](https://github.com/z9nai/z9nai-hours):
React 19 · TypeScript · Vite · Tailwind CSS 4 · lucide-react · bpmn-js.

> **Stand: PoC.** Der Kern steht — BPMN-Import, Baumdarstellung mit Gateways,
> Schleifen und Fehlerpfaden, Status je Schritt, Service-Katalog mit
> vorbereitetem Mapping, Klassenbauer für das Datenmodell, BPMN-Editor mit
> Abgleich in beide Richtungen, vier Exporte.
> Was noch fehlt, steht unter [Offene Punkte](#offene-punkte).

## Sofort ansehen

```bash
npm install && npm run dev
```

Tests: `npm test` (`node:test`, die Fälle unter `tests/`) — läuft auch im
sbt-Build (`orchDocClient/bundleDocClient`) und damit auf CI.

**Ohne Server:** `npm run test:standalone` baut die App wie orch-doc sie ausliefert
(`--base=./`), stellt sie statisch bereit und prüft mit Playwright (`e2e/`): ein lokaler Ordner
(im Speicher des Browsers, OPFS) öffnet, ein Prozess zeigt sich, eine Seite wird angelegt und
gespeichert – ohne KI und ohne Anfrage an das Studio ausser `GET /ai/config`; ein Studio, das nicht
antwortet, hält nichts auf. Die Gegenprobe täuscht ein Studio vor, dann erscheint die KI. Das
Studio wird ein TypeScript-Server (E28); dieser Test hält orch-spec bei jedem Schritt ohne Server
lauffähig. Einmal vorher: `npx playwright install chromium`. Läuft auf CI.

Dann <http://localhost:3002/orch-spec/?demo> öffnen — die App startet
direkt mit den Beispieldaten aus `sample-data/` (ohne Ordnerauswahl, nur im
Dev-Server; verlangt deren `model.json` eine Anmeldung, dann mit Login). Die Beispieldaten sind **echt**: sie
wurden aus `savings-openSavingsV1.bpmn`, den OpenAPI-Dateien und den Scala-Quellen
der globex-Projekte erzeugt.

Ohne `?demo` startet die App normal und fragt nach dem Ordner; `sample-data/`
lässt sich dabei als lokaler Ordner wählen.

## Was die App kann

### Der Ablauf als Baum, nicht als Tabelle

Der BPMN-Graph wird beim Import in einen **Baum** überführt: ein Gateway trägt
seine Zweige bis zur Zusammenführung (Post-Dominator), ein Subprozess seine
Schritte, ein Rücksprung wird als **Schleife** markiert und ein Zusammenlauf
zweier Pfade als Verweis («weiter bei …») — der Prozess steht damit genau
einmal da, ohne Dubletten. Zweige sind farbig und beschriftet, Details lassen
sich einklappen. Reine Zusammenführungs-Gateways ohne Namen werden entfernt;
bleibt eine als Schleifeneinstieg stehen, heisst sie «Wiederholung ab hier».

Weitere Muster, die der Import auflöst:

- **Retry** (`Fehler → warten ${timer} → Tried ${max} times? → nochmal`) wird
  als Schleife mit Bedingung, Anzahl Versuche und Wartezeit erkannt.
- **Link-Ereignisse**: ein werfendes Zwischenereignis ohne Ausgang wird mit dem
  gleichnamigen fangenden ohne Eingang verbunden (Orchescala-Konvention, ohne
  `eventDefinition`) — sonst brechen Pfade wie «output-mocked» mittendrin ab.
  Das fangende Gegenstück selbst ist reine Verdrahtung und wird nicht gezeigt.
- **Fehler vs. Nebenpfad**: ein Boundary-Event mit Namen oder Fehlerbezug ist
  ein Fehlerfall (orange), eines ohne beides ein Nebenpfad (blau), beschriftet
  durch seinen ersten Schritt.
- **Nicht verbundene Blöcke** (Ereignis-Subprozesse, Link-Ziele ohne erkennbares
  Gegenstück) hängen an keinem Sequenzfluss — sie kommen als eigene Blöcke ans
  Ende, statt zu verschwinden.

Geprüft über alle **72 BPMN-Dateien** der globex-Projekte: kein Element geht
verloren, und ein erneuter Import derselben Datei ändert nichts
(0 neu · 0 geändert · 0 entfallen).

### Was der Baum zeigt

Der Ablauf gewichtet seine Zeilen: **eigene Verträge** — Benutzeraufgaben,
Worker, Signale, Nachrichten mit Interaktion — stehen fett und tragen den
Objektnamen als violetten Chip, der ins Datenmodell springt. **Fremde
Services** zeigen ihre Katalog-Kennung als teal Chip mit Stecker, rot, wenn
ein geladener Katalog sie nicht kennt. Gateways haben eine schwache
Bandfarbe, Ereignisse, Start und Ende sind leise. Zweigköpfe sind Chips in
der Zweigfarbe (Standardzweig gestrichelt) mit «wenn …» als FEEL und der
Schrittzahl; Fehler- und Nebenpfade zählen ebenfalls.

**Befunde** sieht man im Baum, nicht erst im Panel: ein rotes (Fehler) oder
oranges (Warnung) Dreieck mit Zähler an der Zeile, die ersten Meldungen im
Tooltip — FEEL-Fehler in Mappings und Bedingungen, doppelte oder fehlende
Pflichtfelder, eine Interaktion ohne oder mit leerem In/Out, ein unbekannter
Service. Der Status «Umgesetzt» ist gedämpft, damit «Angepasst» und
«Entwurf» herausstechen. Im Kopf filtern die Status-Chips den Ablauf, der
Chip **⚠ n** zeigt nur Schritte mit Befund; die Suche findet auch den
Objektnamen der Interaktion und den Namen des Katalog-Services.
Beim Filtern bleiben die Schritte darüber stehen (der Weg zum Treffer), von
ihren Pfaden aber nur die mit einem Treffer — passt ein Gateway selbst, alle.

**Status setzen:** ein neuer Status (Chip im Baum oder Auswahl im Schritt) gilt
auch für alles darunter — die Pfade eines Gateways, den Inhalt eines
Subprozesses, Fehler- und Nebenpfade. Im Verlauf ist das ein Eintrag («Status
«Final» für «…» und n Schritte darunter») und lässt sich dort zurücknehmen.

### Spezifikation und Implementation nebeneinander

**«Mit BPMN abgleichen»** liest die BPMN-Datei erneut ein und übernimmt die
Struktur — die fachlichen Texte (Beschreibung, Notiz, offene Frage, Bedeutung
der Mappings) bleiben über die stabile BPMN-Element-ID erhalten, auch in
Fehler- und Nebenpfaden.

Übernommen wird nicht sofort: wie beim Anlegen aus BPMN steht zuerst eine
**Vorschau**, und wie dort sucht die App über die Prozess-ID die **Domain**
(Katalog, gemerkte Projekt-Ordner, sonst Ordner oder ZIP wählen):

```
↻ Mit BPMN abgleichen  openSavings-impl.bpmn                               ✕
ABLAUF                                  DATENMODELL
12 behalten · 1 neu · 1 geändert · …    ☑ mit der Domain abgleichen — OpenSavings aus Katalog
+ Check data                            9 unverändert · 1 neu · 2 geändert · 1 nur in der Spezifikation
~ Open account                          + Language   ~ In   ~ CheckDataUT.In   ? In.oldField
− succeeded                             ☐ was die Domain nicht mehr kennt, entfernen
Status für Neues [Umgesetzt ▾]  für Geändertes [Angepasst ▾]   💬 1 Kommentar an entfallenen Stellen bleibt
                                                                    [Abbrechen] [Übernehmen]
```

- **Status**: neue Schritte, Klassen und Interaktionen bekommen den Status
  «für Neues» (Vorgabe Entwurf), technisch geänderte den Status «für
  Geändertes» (Vorgabe Angepasst). Kommt das BPMN aus der Implementation,
  setzt man beides z. B. auf **Umgesetzt**. Unverändertes behält seinen
  Status — ausser es steht noch von einem früheren Abgleich auf
  **Angepasst**: stimmt es jetzt mit der Implementation überein, bestätigt
  der Abgleich es mit dem Status «für Geändertes» (in der Vorschau
  «✓ Review → Umgesetzt»; mit der Vorgabe Angepasst bleibt alles, wie es
  ist). Das gilt auch für den Prozess selbst. Vorbereitete Interaktionen
  ohne Domain-Objekt bleiben Entwurf.
- **Datenmodell**: die Klassen aus der Domain werden mit den gepflegten
  **zusammengeführt**, nicht ersetzt (`domainMerge.ts`). Die Struktur —
  Felder, Typen, Optional/Seq/Map, Einschränkung, Werte — kommt aus der
  Domain; Beschreibungen, Beispiele und eine Vorgabe, die die Domain nicht
  kennt, bleiben, ebenso die **IDs** von Typen, Feldern und Interaktionen.
  Zugeordnet wird über die Rolle (In, Out, InitIn, InConfig), die In/Out
  einer Interaktion über ihren Schritt, alles andere über den Namen. Was die
  Domain nicht (mehr) kennt, bleibt stehen und wird gemeldet; auf Wunsch
  wird es entfernt — aber nur, was schon umgesetzt war: ein Entwurf ist der
  Domain voraus, nicht veraltet.
- **Interaktionen**: Schritte ohne Interaktion werden wie beim Anlegen als
  Entwurf mit In/Out vorbereitet (abwählbar).
- **Pattern** werden wie beim Anlegen mit den Pattern aus dem Admin erkannt;
  die Vorschau zeigt, welche dazukommen, wegfallen oder andere Parameter
  haben («~ Prozess-Event (Benutzeraufgabe) «Rückbestätigung erfassen
  (KUBE)»: subStatusKey=… → …»).
- **Mappings aus dem BPMN übernehmen** (Option im Dialog): Ein- und
  Ausgaben und Mock aller Schritte so, wie sie im BPMN stehen — auch wo das
  Diagramm sie nicht geändert hat; eine Abwahl in der Spezifikation gilt
  dann nicht. Für eine Spezifikation, deren gespeicherte Mappings veraltet
  sind (aus einer älteren Version importiert): sonst setzen sie sich bei
  jedem Rundlauf Import → Export wieder durch. Die Bedeutung der Zeilen
  bleibt; eigene Änderungen an Mappings in der Orch Spec gehen verloren.
- **Kommentare** gehen nie verloren. Fäden an einer Stelle, die es danach
  nicht mehr gibt, stehen im Kommentar-Panel unter «Ohne Stelle» — mit dem
  Namen, den die Stelle zuletzt hatte («Ende succeeded»).

**«Mit Domain abgleichen»** (Datenbank-Symbol neben dem Abgleich-Knopf)
macht dasselbe ohne neue Datei, mit dem gespeicherten BPMN: der Ablauf
bleibt, abgeglichen werden Klassen und Interaktionen — etwa nachdem die
Domain im Projekt gewachsen ist. Neues aus der Domain steht dort von
vornherein auf **Umgesetzt**.

Auch **beim Anlegen aus BPMN** wählt man den Status (Vorgabe Umgesetzt — das
BPMN kommt aus der Implementation). Er gilt für Prozess, Schritte und das
Datenmodell aus der Domain; Vorbereitetes ohne Domain-Objekt bleibt Entwurf.

Der Bericht danach zeigt, was im Ablauf neu ist, sich geändert hat oder
entfallen ist. Ein bereits gesetzter Status bleibt sonst unangetastet — er
gehört der Spezifikation, nicht dem Import. Änderungen im Modeler, Pattern
und Engine-Wechsel gehen weiterhin direkt hinein, ohne Vorschau.

### Klassenbauer — das Datenmodell des Prozesses

Zweiter Reiter in der Prozessansicht: **Datenmodell**. Links die Typen, in der
Mitte die Felder, rechts der Scala-Code, der daraus entsteht — live beim
Tippen.

- **Prozess-Eingabe «In»** als Wurzel, dazu beliebig viele **Klassen**
  (case class) und **Auswahlen** (enum). Eine verschachtelte Klasse legt man
  direkt aus der Typ-Auswahl heraus an und ist sofort damit verbunden.
- Die **Typ-Auswahl ist suchbar**, in drei Gruppen von nah nach fern:
  **einfache Typen** (String, Int, LocalDate, Iban …), **eigene Typen** des
  Prozesses, **Service-Objekte** aus dem Domain-Katalog (`GetAccount.Out`,
  `DomicileAddress`, `PostDuplicateCheck.In` …). Tippen filtert über Name,
  Paket, Felder und Werte; Enter nimmt den ersten Treffer. Gleichnamige Typen
  aus verschiedenen Projekten unterscheidet das Paket rechts in der Zeile.
- Je Feld: Name, Typ, **optional** (`Option[…]`), **mehrfach** (`Seq[…]`),
  **Einschränkung** (Iron-Refinement wie `ValidEmail`, `MinLength[3]`,
  `FixedLength[2]` — als Vorlage mit Wert, oder frei), **Vorgabe**,
  **Beispiel** und die fachliche Bedeutung (wird zu `@description`).
- **Vorgaben** stehen nie in einer Klasse — einzig im `InConfig`, wo es
  Konfigurationen sind (dort als Default-Parameter). Beim `In` des Prozesses
  hat eine Vorgabe nur bei einem **optionalen** Feld Sinn: das Feld bleibt
  `Option[…]`, das `InitIn` bekommt dasselbe Feld als Pflicht, und der
  Init-Worker setzt es — `fee = in.fee.getOrElse(90)`. Der Export gibt diesen
  `customInit` als Hinweis mit, `./helper.scala processFromSpec` setzt ihn in
  den Worker. Die übrigen Felder des `InitIn` stehen dort als `???` — nicht
  als Beispielwerte: so schlägt der Worker fehl, bis sie implementiert sind. Überall sonst wird eine Vorgabe nicht verwendet und gemeldet.
- Die **Vorgabe** ist FEEL, wenn sie mit `=` beginnt — wie überall in der App.
  Der Export wertet sie aus und schreibt sie nach dem Typ des Feldes als Scala:
  `= [90, 110, 140]` → `Seq(90, 110, 140)`, `= "CH"` → `Some("CH")` bei einem
  optionalen Feld, `= 3` → `3L` bei `Long`, `= date("2026-01-01")` →
  `LocalDate.parse("2026-01-01")`, `= "de"` → `Sprache.de`, `= {ort: "Bern"}` →
  `Adresse(ort = "Bern", plz = None)`. Ohne `=` bleibt sie ein Scala-Ausdruck
  und wird wörtlich übernommen. Lässt sie sich nicht übersetzen, steht im Code
  `= ??? /* TODO Vorgabe «= …»: … */` — das Projekt kompiliert, die Stelle ist
  zu finden.
- Das **Beispiel** ebenso: mit `=` FEEL, nach denselben Regeln übersetzt —
  ein einzelner Wert bekommt die Hülle des Feldes (`= "CH"` → `Seq("CH")` bei
  `mehrfach`, `Some("CH")` bei `optional`), eine Liste, ein Kontext oder
  `= null` ist schon der ganze Wert. Ohne `=` ist es bei einem **Text-Feld**
  einfach der Text — ohne Anführungszeichen (`rot` → `"rot"`); Scala bleibt,
  was danach aussieht, so wie es aus der Domain kommt: ein Literal (`"CH"`,
  `s"…"`), ein Wert der Domain (`defaultClientKey`), ein Verweis
  (`Defaults.street`) oder ein Aufruf. Bei anderen Typen ist es ein
  Scala-Ausdruck wie bisher. Lässt es sich nicht übersetzen, nimmt das
  `example` das abgeleitete Beispiel mit einem `/* TODO … */` dahinter, und
  das Feld wird gemeldet.
- Ein **reiner Pfad in FEEL** — `= clientKeyDescr`, `= processLabels.de`,
  `= defaultClientKey` — ist ein Wert, den FEEL nicht kennt, Scala aber
  schon: er bleibt in Vorgabe, Beispiel und Beschreibung ein Verweis
  (`@description(clientKeyDescr)`, `Some(processLabels.de)` bei `optional`).
- Die **Beschreibung** eines Feldes ebenso: Text wird zu
  `@description("…")`, mit `=` ist sie FEEL, das einen Text ergibt
  (`= "Kunde " + "Nummer"`). Ein Verweis bleibt Scala, so wie ihn die Domain
  schreibt: `clientKeyDescr`, `Texte.kunde`, `s"…${X.processName}"` oder ein
  Aufruf. Ein einzelnes Wort ist Text, auch im camelCase (`eBanking`) — als
  Name gilt es nur nach der Konvention der Domain: `…Descr` in der
  Beschreibung, `default…` im Beispiel.
- Feld-IDs sind stabil: Umbenennen bricht keine Verweise.
- **Geprüft wird sofort**: ungültige Scala-Namen, Schlüsselwörter, doppelte
  Felder, verwaiste Typverweise, Einschränkungen auf zusammengesetzten Typen,
  Zyklen über Pflichtfelder und Vorgaben, die sich nicht nach Scala übersetzen
  lassen. Unfertige Felder (ohne Name oder Typ) kommen nicht in den Code.

Erzeugt wird die Orchescala-Domain im Hausstil: `case class` mit
`@description`-Annotationen, Companion mit `given ApiSchema` /
`given InOutCodec`, `example` und ein `exampleMinimal`, das alle optionalen
Felder auf `None` setzt. Das `In` kommt als Einfüge-Block für das
Prozess-Objekt, jeder weitere Typ als eigene Datei unter `schema/`; Iron-Imports
werden gesetzt, wenn eine Einschränkung im Spiel ist.

**Beispielwerte aus der Domain.** Die Projekte schreiben in ihren Beispielen
`clientKey = defaultClientKey` — Werte, die auf oberster Ebene eines Pakets
stehen (`val defaultClientKey: Long = …`, meist in `exports.scala`). Der
Domain-Katalog sammelt sie mit; hat ein Feld kein eigenes Beispiel, nimmt das
`example` den Wert `default` + Feldname — bei `Option` als `Some(…)`, bei `Seq`
als `Seq(…)`. Nur mit **genau passendem Typ**: ein ungetyptes
`val defaultIban = "CH…"` ist ein `String` und kommt nicht in ein `Iban`-Feld.
Gibt es den Namen mehrfach, geht die Firmen-Bibliothek vor (sie steht im
`-Yimports`, braucht keinen Import), dann das eigene Projekt, dann die
Reihenfolge des Katalogs; ein Wert aus einem anderen Projekt bringt seinen
Import mit. Im Klassenbauer steht der gefundene Wert als Platzhalter im
Beispiel-Feld.

**Beispieldaten beim Import.** Die Beispiele der Domain gehen beim Anlegen
aus BPMN, beim Abgleich und beim Übernehmen aus dem Katalog nicht verloren:
der Scanner liest das `lazy val example = In(…)` im Companion (auch
`lazy val example: In.Standard = In.Standard(…)` eines ADT-Falls, benannte
oder positionelle Argumente) und hängt jeden Wert an sein Feld; der Export
schreibt ihn wieder ins `example`. Im Klassenbauer steht der **innere** Wert —
aus `mainCardHolder = Some(CardHolder.example)` wird `CardHolder.example`, aus
`Seq(x)` ein `x`, aus `"abc".refineUnsafe` ein `"abc"`; der Export setzt die
Hülle nach Option/Seq/Map des Feldes wieder darum - ein Literal mit Einschränkung
ohne `refineUnsafe`, Iron prüft es beim Kompilieren. Lässt sie sich nicht
abtragen (`None`, `Seq(a, b)`, `Seq.empty`), bleibt der ganze Ausdruck und
wird wörtlich übernommen. Was die App ohnehin ableitet (`CardAccount.example`),
bleibt leer. Nennt das `example` ein Feld nicht, gilt seine Vorgabe; hat eine
Klasse gar kein `example` (`processExample(In(), …)`), sind ihre Vorgaben die
Beispieldaten. Ist das `example` eine Kopie des minimalen
(`In.exampleMinimal.copy(now = …)`), gelten die Werte von `exampleMinimal`,
überschrieben mit denen der Kopie. Beim Abgleich gilt das Beispiel der
Domain, wie die Vorgabe; das der Spezifikation bleibt nur, wo die Domain
keines hat.

**Typen aus Orchescala.** `Instant` (ein Zeitpunkt mit Zeitzone) ist ein
einfacher Typ wie `LocalDateTime` — Vorgabe `= date and time("2026-01-01T08:00:00Z")`
→ `Instant.parse(…)`. `MockedServiceResponse[GetX.Out]` (der Mock eines
Services im `InConfig`) bleibt als Scala-Typ stehen; gemeldet wird nur, wenn
das Innere unbekannt ist.

**Referenzen in der Beschreibung.** Steht in `@description(…)` kein reiner
Text, sondern eine Referenz (`@description(clientKeyDescr)`), ein Aufruf
(`serviceOrProcessMockDescr(GetContract.Out.example)`) oder ein `s"…${x}"`,
merkt sich das Feld den Ausdruck und der Export schreibt ihn unverändert
zurück — statt `@description("clientKeyDescr")`. Im Klassenbauer steht er in
Monospace, der Tooltip zeigt ihn; wer die Beschreibung ändert, ersetzt ihn
durch Text. Bei einer Auswahl mit Fällen kommen Beschreibung und Beispiel
eines gemeinsamen Feldes (`def clientKey: Long`) aus dem ersten Fall, der
sie hat. Eine mehrzeilige Beschreibung schreibt der Export als
`"""…""".stripMargin` — die erste Zeile nur einmal.

**Prozess-Objekt.** Der Einfüge-Block für das Prozess-Objekt hält die
Reihenfolge der Domain ein: `In`, `InitIn`, `InConfig`, `Out`, danach, was
sonst im Objekt steht (`enum CustomProcessStatus`). Typen aus
`orchescala.domain` (`ProcessStatus`) brauchen keinen Import und gehen einem
gleichnamigen Typ eines anderen Projekts vor — `processStatus:
ProcessStatus.canceled.type` bleibt ein fester Fall. Für ein neues
Prozess-Objekt gibt der Export die Beschreibung als `// descr: …` und die
Bezeichnung je Sprache als `// processLabels: de | fr` mit (aus
`override lazy val processLabels` der Domain, oder am Prozess mit dem Pattern
**«Prozess-Bezeichnung»** erfasst, siehe [Pattern](#pattern)). Der
Init-Worker setzt daraus die Prozessvariablen `callingProcessKeyDE` und
`callingProcessKeyFR` — die Pattern «Benutzer per Mail informieren» und
«Eskalation» lesen sie. In der App gelten sie deshalb als bekannt, sobald die
Bezeichnung steht; Felder im Datenmodell braucht es dafür nicht. Die Imports kommen aus den Dateien
der Domain: ein Feldtyp wird zuerst über sie aufgelöst (`LoadPoas` aus
vollmacht, nicht die gleichnamige des eigenen Projekts), und Beispiele und
Beschreibungen bringen mit, was sie brauchen (`defaultValidUntil`,
`SendProcessEvent.processName`, `Escalation.*`).
`./helper.scala processFromSpec` führt den Block in ein **bestehendes**
Prozess-Objekt zusammen, statt es neu zu schreiben: `descr`,
`processLabels`, die Paket-Klausel, die eigenen Imports und eigene Mocks im
`InConfig` bleiben (siehe die Orchescala-Doku zu `processFromSpec`). Hat das
Objekt noch keine `processLabels`, kommen sie aus der Spezifikation dazu.

### Auswahl mit Fällen — ein enum als ADT

Eine **Auswahl** (enum) hat normalerweise nur Werte (`case de, fr`). Ihre
Werte können aber auch **Felder** tragen — dann ist sie ein ADT wie das `In`
der Depot-Domain:

```scala
enum In:
  case Standard(clientKey: Long, investmentProduct: Int, …)
  case VermoegensVerwaltung(clientKey: Long, investmentAmount: Int, …)
```

Jeder Fall ist eine eigene Klasse, gemeinsam sind sie ein Typ. Ein Scala-3-
enum kennt dabei **gemeinsame Felder** — als `def clientKey: Long` im Rumpf
verlangt und in jedem Fall mitgebracht — und **spezielle Felder** je Fall.
Im Klassenbauer hat ein ADT deshalb oben den Block «Gemeinsame Felder (in
jedem Fall)» und bei jedem Fall seine eigenen; bei jedem Wert steht
**«+ Feld»**, sobald ein Fall Felder hat oder gemeinsame da sind, heisst die
Auswahl «Auswahl mit Fällen (ADT)». Bearbeitet wird mit derselben Zeile wie
in einer Klasse (Typ, optional, mehrfach, Map, Einschränkung …). Auch die
**Prozess-Eingabe `In`** kann ein ADT sein — derselbe Prozess mit
verschiedenen Eingaben: ein Schalter am Kopf wechselt zwischen Klasse und
Auswahl mit Fällen; die Felder der Klasse werden dabei die gemeinsamen, und
zurück.

Der Generator schreibt das ADT wie die Domain: die gemeinsamen Felder als
`def` im Rumpf, die Fälle mit gemeinsamen und speziellen Parametern, das
Companion mit `example` je Fall und einem für den Typ. Ein ADT-Feld ist im
JSON ein Objekt; die FEEL-Vervollständigung zeigt darin die Felder aller
Fälle. Der Import liest `def x: T` und `case X(…)` aus der Domain — das `In`
von `globex-depot-open` kommt so mit drei gemeinsamen Feldern und zwei
Fällen herein, ein Feld, das schon gemeinsam ist, wird im Fall nicht
nochmals geführt (der Klassenbauer meldet das sonst). Was die Domain nicht
als `def` führt, aber in **allen** Fällen gleich steht — gleicher Name, Typ
und Hüllen —, erkennt der Import ebenfalls als gemeinsam und zieht es aus
den Fällen heraus; das Panel vor dem Anlegen nennt diese Felder.

**Eine einzelne Ausprägung als Typ.** Ein Feld kann statt der ganzen Auswahl
einen ihrer Fälle meinen — in Scala `CustomDocContents.\`QI-Deklaration\``.
Im Klassenbauer steht dafür neben dem Typ die Auswahl «alle Fälle» bzw. der
Fall; der Generator schreibt `Enum.Fall` und als Beispiel `Enum.Fall.example`,
der Import erkennt die Schreibweise (auch mit Backticks für Namen wie
`QI-Deklaration`, die der Scanner nun liest). Für FEEL zeigt ein solches Feld
nur die gemeinsamen Felder und die dieses Falls. Die Prüfung meldet einen
Fall, den die Auswahl nicht hat.

### Map — Werte mit beliebigen Schlüsseln

Ein Feld kann eine **Map** sein: `Map[String, T]`, im Klassenbauer das
Häkchen «Map» neben «optional» und «mehrfach»; der gewählte Typ ist dann der
Wert, der Schlüssel ist immer ein Text — so kommt eine Map im JSON an. Der
Generator schreibt `Map[String, T]` und als Beispiel `Map("key" -> …)`, der
Import erkennt `Map[String, …]` in der Domain (`customDocContents`). Für
FEEL ist eine Map ein Objekt mit unbekannten Schlüsseln: Pfade hinein werden
weder vorgeschlagen noch bemängelt, und über den Ergebnistyp eines Ausdrucks,
der durch eine Map führt, fällt kein Urteil.

### Interaktionen — In und Out je Berührungspunkt

Jede Stelle, an der der Prozess mit aussen spricht, hat in der Domain ein
eigenes Objekt mit eigenem `In` und/oder `Out`. Der Klassenbauer führt sie
unter **Interaktionen**; **«N aus dem Ablauf»** holt sie aus dem Ablauf:

| Schritt | wird zu | Schlüssel |
| --- | --- | --- |
| Benutzeraufgabe | `object X extends CompanyBpmnUserTaskDsl` | `val name` = BPMN-Element-ID |
| eigener Worker (Topic beginnt mit dem Prozess) | `CompanyBpmnCustomTaskDsl` | `val topicName` |
| Signal des Prozesses — geworfen oder gefangen | `CompanyBpmnSignalEventDsl` | `val messageName` = Name des Signals, die Instanz als `{processInstanceId}` |
| Nachricht | `CompanyBpmnMessageEventDsl` | `val messageName` |
| DMN Decision (Business-Rule-Task, `decisionRef` beginnt mit dem Prozess) | `CompanyBpmnDecisionDsl` | `val decisionId` |

Die **ID einer Benutzeraufgabe** wird einmal aus dem Namen gebildet («Close
Account» → `CloseAccountTask`), solange sie nur die zufällige des Modelers hat
(`Activity_193o2a9`). Danach bleibt sie, auch wenn der Name ändert: Domain,
Formulare und laufende Instanzen kennen die Aufgabe darüber. Von Hand lässt sie
sich unter dem Namen des Schritts ändern – im Diagramm, Ablauf und Datenmodell
gleich mit; eine Seite, die die Aufgabe noch unter der alten ID abschliesst, nennt
der Hinweis. Bei den anderen Elementen folgt die ID dem Namen.

Ein **Signal** trägt keine Daten: kein `In`, kein `Out` — der Export schreibt
`lazy val example = signalEvent()`. Es hat nur seinen Namen; gilt es einer
Instanz, steht sie darin als `{processInstanceId}` (`cancel-{processInstanceId}`)
— der eine dynamische Teil, den die API kennt. Wer das Signal sendet, setzt dort
die Instanz ein. Aus dem BPMN wird der Name so gelesen (C7
`…-${execution.processInstanceId}`, C8 `="…-" + string(camunda.processInstance.key)`),
und ein am Schritt so geschriebener Name geht in der Form der Engine ins BPMN.
Ein Name mit einer anderen Variable bleibt, wie er im BPMN steht. Wie bei
der Nachricht gehört ein Signal nur dann zum Prozess, wenn sein Name mit dessen
ID (ohne Version) beginnt — ein anderes ist Verdrahtung und bekommt kein Objekt. Braucht das
Ereignis Daten oder eine Rückmeldung, ist es eine Nachricht.

Gibt es für einen Service-Task noch keinen Worker, legt ihn die Service-Auswahl
am Schritt an: **«Eigenen Worker anlegen (CustomWorker)»** setzt das Topic
`<prozess>-<Name>` (der Name aus dem Suchfeld, sonst der des Schritts —
«Create printing information» → `…-CreatePrintingInformation`) und legt die
Interaktion im Datenmodell an; `In` und `Out` kommen danach unter «Klassen».

Eine **DMN Decision** folgt Orchescala (`BpmnDecisionDsl`): die Felder von
`In` und `Out` sind einfache Werte (String, Boolean, Int, Long, Double,
LocalDate, LocalDateTime oder eine Auswahl) — sonst steht ein Befund da. Die
**Ergebnisform** steht an der Interaktion (aus dem BPMN bzw. der Domain) und
wählt die Fabrik im `example`: `singleResult(In.example, Out.example)`,
`resultList(…, Seq(Out.example))` — oder für einen einfachen Wert
`singleEntry` / `collectEntries`: dann hat das `Out` genau ein Feld, der
Export schreibt `type Out = Int` und dessen Beispiel (`singleEntry(In.example, 3)`).
Das Ergebnis in der `resultVariable` kennt die App in FEEL in dieser Form.
Eine Entscheidung eines anderen Projekts oder Prozesses bleibt ein Verweis in
den Katalog: der Schritt sagt, zu welchem Prozess sie gehört, die Tabelle wird
dort bearbeitet.

**Die Tabelle selbst** steht am Schritt unter **DMN-Tabelle** — wie das BPMN
zum Ablauf ist sie die Quelle, die App leitet ab:

- **Aus dem Projekt** sucht in den gemerkten Projekt-Ordnern (der eigene
  zuerst) unter `src/main/resources/camunda`, für Camunda 8 unter
  `…/camunda8`, die DMN-Datei mit dieser `decisionId`; **Datei wählen** nimmt
  eine beliebige; **Neu anlegen** baut eine Tabelle aus `In` und `Out` (je
  Feld eine Spalte).
- **Bearbeiten** öffnet die Tabelle in **dmn-js** (bpmn.io, das Gegenstück
  zum BPMN-Modeler; wird erst dann geladen). «Übernehmen» legt sie ab.
- Danach folgen `In` und `Out` den Spalten: Eingaben (Name = Ausdruck der
  Spalte, sonst ihre Beschriftung) und Ausgaben (`name`), Typ aus `typeRef`
  (`string` → String, `integer` → Int, `number` → Double, `boolean`,
  `date` → LocalDateTime in Camunda 7, LocalDate in Camunda 8 …).
  Beschreibung, Beispiel und `optional` bleiben, Felder ohne Spalte fallen
  weg. Die **Ergebnisform** folgt der Tabelle: eine Ausgabe → `singleEntry`,
  mehrere → `singleResult`; COLLECT (ohne Aggregation), RULE ORDER oder
  OUTPUT ORDER → `collectEntries` bzw. `resultList`.
- **Mit BPMN abgleichen** (und «Mit Domain abgleichen») vergleicht die
  abgelegten Tabellen mit denen im eigenen Projekt-Ordner, für die Engine des
  Diagramms — nach Inhalt: Zeilen, Spalten, Hit Policy. Ist die abgelegte für
  die andere Engine (der Prozess ging von Camunda 8 auf 7) oder fehlt sie, ist
  sie zum Ersetzen angehakt; bei gleicher Engine zeigt der Abgleich nur, was
  anders ist — die Tabelle kann hier absichtlich bearbeitet sein. Angehakt
  ersetzt die aus dem Projekt die abgelegte.
- Ablage: `processes/<slug>/<decisionId>.dmn` neben der Spezifikation.
  «Process from Spec» nimmt sie mit; der Helper legt sie neben das BPMN
  (`src/main/resources/camunda[8]`), unter ihrem Dateinamen im Projekt bzw.
  der `decisionId` ohne Firma.

Am Schritt selbst steht der Abschnitt **Klassen**: «Als Benutzeraufgabe
beschreiben» legt das Objekt an, danach führen zwei Zeilen zu `In` und `Out`.
Kennt der Katalog die Felder — die OpenAPI beschreibt Benutzeraufgaben mit
`UserTask variables` und `UserTask complete` —, steht dort **«1 aus dem
Katalog übernehmen»** und die Felder kommen mitsamt ihren Beschreibungen
herein. Ein Klick auf eine bestehende Klasse springt ins Datenmodell, wo die
Typen gewählt werden. Eine Benutzeraufgabe hat damit dasselbe wie der Prozess:
Mapping **und** beschriebene Klassen.

Fremde Services bleiben aussen vor — deren Domain liegt in ihrem eigenen
Projekt. Der Objektname lässt sich nicht aus dem BPMN ableiten (die Aufgabe
heisst dort `CheckDuplicatesTask`, das Objekt `CheckDuplicatesUT`), wird
deshalb vorgeschlagen und ist danach frei änderbar. Ohne eigenes `In`/`Out`
erzeugt der Generator `type In = NoInput` — so schreibt es die Domain auch.

**In bzw. Out als anderer Typ:** auf der Karte der Interaktion statt «eigene
Klasse» das In (bzw. Out) einer anderen Interaktion des Prozesses wählen
(`= OrderCardUT.In`) — oder über «aus dem Katalog …» ein `X.In` bzw. `X.Out`
eines anderen Prozesses oder Projekts suchen (das eigene Paket zuerst; von dort
kommen die Felder als Kopie, der Export importiert das Objekt). Der
Export schreibt dann `type In = OrderCardUT.In`; Felder, Mappings und Prüfungen
nehmen die des Ziels (die eigene Klasse fällt weg). Darunter **Beispiel
abweichend**: Werte, die im Beispiel der Interaktion anders sind als im
Beispiel des Typs — je Feld ein Scala-Ausdruck. Daraus wird
`userTask(OrderCardUT.In.example.copy(clientKeyIsIdentityOk = false), Out.example)`
(geht auch bei einer eigenen Klasse: `In.example.copy(…)`).

**Werte aus Scala in Texten:** ein Schlüssel, `descr` oder `@description` mit
`${…}` auf einen Scala-Pfad (`acme-cancel-${SignalEvent.Dynamic_ProcessInstance}`,
`${OrderCard.processName}`) wird ein interpolierter String `s"…"` — sonst stünde
der Platzhalter wörtlich darin (ein Signal käme nie an). JUEL im Text
(`${execution.processInstanceId}`) bleibt Text; in Kommentaren bleibt alles, wie es ist.

Am Sparkonto geprüft: aus dem Ablauf entstehen genau `ExtractClientKey`,
`CheckDuplicatesUT` und `CreatePrintDocuments` — dieselben drei Objekte, die
in `globex-savings/01-domain` liegen.

### Der Prozess als Klammer: In · InitIn · Out · InConfig

Ein Prozess hat immer dieselben vier Typen, und der Klassenbauer führt sie als
feste Gruppe:

| | was | woher |
| --- | --- | --- |
| **In** | was hineingeht | von Hand |
| **Out** | was herauskommt | von Hand |
| **InitIn** | die zu Beginn gesetzten Prozessvariablen | Felder aus dem Prozess, Typen von Hand |
| **InConfig** | Stellschrauben des Prozesses | eigene Felder von Hand, Schleifen und Mocks erzeugt |

`InConfig` entsteht zum grössten Teil aus dem Ablauf: je Schleife `max…`,
`counter…` und `timerWait…` mit Vorgaben, je Service und Teilprozess ein
`…Mock: Option[<Objekt>.Out] = None` samt Import. Beim Sparkonto ergibt das
`maxOpenAccount`, `timerWaitOpenAccount`, `counterOpenAccount`,
`maxGetClientAdvisor` … und `duplicateCheckMock: Option[PostDuplicateCheck.Out]`
— dieselben Felder wie in der handgeschriebenen Domain. **Eigene
Stellschrauben** (ein Schwellwert, ein Schalter) legt man wie beim `InitIn`
als Felder an («Eigene Stellschraube»); sie stehen im erzeugten `InConfig`
vorne und gewinnen bei gleichem Namen. Jedes braucht einen Vorgabewert oder
ist optional — der Prozess startet auch ohne `InConfig`.

Der Import aus der Domain übernimmt das **ganze** `InConfig` — auch die
Mocks und die Einstellungen der Schleifen, mit ihren Namen, Typen,
Vorgaben und Beschreibungen (`getVisecaDebitCardsCardKeysDetailsNextDayMock:
Option[GetVisecaDebitCardsCardKeysDetails.Out]`). Erzeugt wird nur, was
dort fehlt. Ein Mock heisst, wie das BPMN ihn nennt
(`_outputMock = #{execution.getVariable('getPoasMock')}` → `getPoasMock`) —
im `InConfig` wie im exportierten BPMN; nur ohne solchen Verweis gilt der
Name aus dem Schritt. Ein Scala-Typ, den die App nicht auflöst
(`MockedServiceResponse[PostOmniaCardsOrdersApprovals.Out]`), steht im
Klassenbauer grau und kommt wörtlich in den Export.

**Der Init-Worker ist Verdrahtung**, keine Fachlichkeit — in Camunda 8 kann
daraus ein Listener werden. Der Import erkennt ihn daran, dass sein Topic der
Prozess selbst ist, und legt seine Ausgaben beim Prozess ab; daraus werden die
Felder des `InitIn`. Im Baum steht er als Schritt (im Diagramm wählbar, meist
mit dem Pattern «Init Process»), wird aber weder Interaktion noch Mock-Feld im
`InConfig` — gemockt wird dort der Prozess selbst. Die **Typen** stehen im
BPMN nicht, deshalb pflegt man sie im Klassenbauer; neue Felder kommen beim
nächsten Abgleich dazu, gepflegte Typen bleiben.

### Kopfzeile

```
[Kundenlogo] Kunde  Orch Spec     [Admin] [Ordner] [☾] │ by z9nai GmbH [◈]
                                                     ↑                    ↑
                                        bündig mit den Panels    Fensterrand
```

Links steht der **Kunde** mit seinem Logo, gesetzt unter
**Admin → Auftritt**; ohne Namen heisst die App dort schlicht «Orch Spec».
Rechts die Werkzeuge — und ganz aussen am Fensterrand «by z9nai GmbH», mit
Link auf z9nai.ch.

Das Logo liegt als Data-URI in der `model.json` (bis 200 KB, PNG/JPEG/SVG/
WebP/GIF). Eine zweite Datei im geteilten Ordner wäre umständlicher
(SharePoint, Rechte, Verweise), und eine Adresse von aussen gäbe es in der
Bankenzone nicht.

Die Knöpfe fluchten mit den Panels darunter: bei 1280 px Fensterbreite enden
Kopfzeile und «Neu»-Knopf beide bei 1128 px — in der Prozessansicht ebenso,
obwohl die randlos ist. Die Herkunft steht davon unberührt am Fensterrand
(1264 px); der Platz dafür ist reserviert. Wird es schmaler als 1280 px,
bleibt von ihr nur das Logo — dann reicht die Breite für den Text nicht mehr,
ohne den Knöpfen in die Quere zu kommen.

### Aus BPMN — die Domain findet die App

Ein Orchescala-Prozess trägt seine ID in beiden Welten: im BPMN als
Prozess-ID, in der Domain als `val processName`. Wer ein BPMN wählt, muss die
Domain deshalb nicht suchen — die App tut es, in dieser Reihenfolge:

1. im **Domain-Katalog** (model.json bzw. `catalog.generated.json`) — sofern
   er vom heutigen Scanner stammt; ein älterer Katalog kennt weder die Fälle
   und gemeinsamen Felder der enums noch die Schlüssel der Objekte und wird
   nur als letzte Wahl genommen, mit Hinweis («Katalog neu aufbauen»),
2. in den **gemerkten Projekt-Ordnern** (Admin → Katalog → Projekt-Ordner;
   der Browser fragt je Ordner einmal nach dem Leserecht — Ordner, deren
   Name zur Prozess-ID passt, kommen zuerst),
3. sonst fragt sie nach dem **Projekt-Ordner** (Chrome/Edge) oder einem
   **ZIP** — oder legt den Prozess ohne Domain an.

Vor dem Anlegen steht, was entsteht — auch die **erkannten Pattern** (mit
den Definitionen aus Admin → Pattern), je Pattern mit Anzahl, die Stellen im
Tooltip; sind keine definiert, steht das da:

```
Aus BPMN  Kartenbestellung  globex-ordercard
74 Schritte · Domain OrderCard aus Ordner globex-ordercard
· 15 Typen · 6 Interaktionen (ReconfirmationUT, AdjustProcessVariables, …)
⚠ Typen weder im Projekt noch im Katalog: CrmConsultant, ProcessCallOrigin
                                                              [Anlegen]
```

Was dabei entsteht, ohne Raten:

- Aus `In`, `InitIn` und `Out` des Prozess-Objekts werden die Prozess-Klassen
  des Datenmodells; `InConfig` bleibt draussen (Implementations-Detail), auch
  als Feld im `In`.
- **Eigene Typen** des Projekts (`NewCard`, enums) werden eigene Typen der
  Spezifikation — mit `Option`/`Seq`, Einschränkung, Vorgabe und
  `@description`. Ein Alias wie `type AddressType = Int :| any.In[(11, 15)]`
  wird zum Grundtyp mit Einschränkung. Typen aus **anderen Projekten**
  (`CrmConsultant`) zeigen in den Domain-Katalog, wenn er sie kennt;
  sonst bleibt der Name stehen und wird gemeldet.
- Ein Feld vom Typ `MergeContractsForCAM.In` — das In/Out eines Objekts —
  bleibt **derselbe Typ** wie bei der Interaktion, unter vollem Namen; gehört
  das Objekt nicht zum Prozess (DMN, fremder Service), zeigt es in den Katalog.
- **Interaktionen** kommen aus den Objekten mit `CompanyBpmn…Dsl`: eine
  Benutzeraufgabe über `val name` (= Element-ID), ein Worker über
  `val topicName` (auch wenn es nicht mit der Prozess-ID beginnt), Signal und
  Nachricht über den Namen im BPMN (`<bpmn:signal name>`, bis zum dynamischen
  Teil `${…}`) — auch gefangene Signale —, sonst über die Namenskonvention.
  Jede bekommt ihre `In`/`Out` als eigene Klassen; `type In = AdjustOrderUT.In`
  bleibt ein Verweis — auf das In der Interaktion `AdjustOrderUT` des Prozesses
  (dieselben Felder), sonst auf den Typ der Domain (die Felder als Kopie, für
  die Mappings). Was das Beispiel des Objekts abweichend setzt
  (`userTask(AdjustOrderUT.In.example.copy(a = false), …)`), kommt als
  «Beispiel abweichend» mit. `NoInput` bleibt leer. `val descr` wird die Beschreibung. Objekte des Pakets ohne Schritt
  werden gemeldet. Ein älterer Katalog ohne DSL-Angabe wird über Topic und
  Namensendung (`…UT`, `…SE`, `…ME`) gelesen — Benutzeraufgaben, deren
  Objektname nicht der Konvention folgt (`ApproveOrderUT` für
  `KartenbestellungPrufenBackofficeTask`), findet erst ein neu erzeugter Katalog oder
  der Projekt-Ordner, denn nur dort steht `val name`.
- **Schritte ohne Domain-Objekt** — Benutzeraufgaben, eigene Worker, Signale,
  Nachrichten, die die Domain nicht kennt — werden **vorbereitet**: eine
  Interaktion im Entwurf mit `In` und `Out` als Klassen, die Felder aus dem
  Katalog (Benutzeraufgaben stehen in der OpenAPI), sonst aus den Mappings
  des Schritts, sonst ein leeres Feld. Das Panel warnt und nennt sie; die
  Klassen tragen die Beschreibung «Vorbereitet beim Import». So kann die
  Domain aus der Spezifikation entstehen statt umgekehrt — auch beim Anlegen
  ganz ohne Domain.
- Die Engine wird am BPMN erkannt (zeebe-Namensraum → Camunda 8).

### Neue Prozesse starten mit einer Vorlage

«Neu» fängt nicht mit einem leeren Blatt an, sondern mit dem BPMN, das im
Haus üblich ist — Pool, Startereignis, die eigenen Fehlerdefinitionen.

Die Vorlagen liegen als Dateien in **`public/templates/`** und sind Teil der
App; beim Anlegen wird eine davon gewählt. **Eine je Engine**, weil ein C7-
und ein C8-Diagramm nicht dasselbe brauchen: dort External Tasks mit Topic und
`camunda:`-Erweiterungen, hier `zeebe:taskDefinition`. Der Prozess merkt sich
seine Engine (`engine` in der Spezifikation), und der Orchescala-Export nennt
sie.

```
[Fachlicher Titel]                                        [Anlegen]
[globex] [depot] [openDepot]                          V  [2]
┌──────────────────────────┐ ┌──────────────────────────┐
│ Camunda 7                │ │ Camunda 8                │
│ External Tasks mit Topic │ │ zeebe:taskDefinition     │
└──────────────────────────┘ └──────────────────────────┘
Prozess-ID: globex-depot-openDepotV2 · Vorlage templates/c8.bpmn
```

Die Prozess-ID entsteht aus **`company-project-processVversion`** und ist
schon beim Tippen zu sehen; Firma und Projekt sind mit denen des zuletzt
angelegten Prozesses vorbelegt.

In den Vorlagen steht `COMPANY-PROJECT-PROCESSVERSION`, wo die ID hingehört.
Ersetzt wird sie **überall, wo sie steht** — als Attribut ganz oder als Teil
davon, Element-IDs eingeschlossen (`COMPANY-PROJECT-PROCESSVERSION-participant`).
Das trifft genau die Stellen, die sie meinen: `processRef` des Pools, dessen
Name und die Topics der eigenen Worker (`<prozess>.ExtractClientKey` wandert
mit). Weil in allen Attributen dasselbe ersetzt wird, bleiben die Verweise
untereinander stimmig; eine Liste bekannter Stellen wäre kürzer, würde aber
bei der nächsten Vorlage etwas übersehen. Gross-/Kleinschreibung zählt nicht.

Bliebe die ID stehen, hiessen alle Prozesse gleich, und daran hängt mehr als
es aussieht: Topics, die Zuordnung zur Domain und der Dateiname.

**Pool und Prozess heissen gleich.** Massgeblich ist der Name des Pools:

```
Pool      name = globex-depot-openDepotV2    id = globex-depot-openDepotV2-participant
Prozess   name = globex-depot-openDepotV2    id = globex-depot-openDepotV2
```

Ohne Pool — so legt der Camunda Modeler einen C8-Prozess an — gilt der Name
des Prozesses.

Im Kopf der Prozessansicht stehen zwei Felder: gross der **fachliche Titel**
(«Mietkautionskonto eröffnen (MKK)», frei), darunter die **Prozess-ID**. Die
wird geprüft — `company-projekt-prozessVersion`, Firma und Projekt klein, der
Prozess in camelCase mit Version (`globex-savings-openSavingsV1`) — und erst
beim Verlassen des Feldes übernommen, wenn sie passt; dann folgen Prozess-Name
und Pool im Diagramm. Firma und Projekt werden mit den bekannten verglichen
(Projekt-Ordner, Prozesse im Katalog, die anderen Spezifikationen): eine
unbekannte Firma ist ein Fehler (rot, «meinten Sie globex?»), ein unbekanntes
Projekt einer bekannten Firma nur eine Warnung (gelb, übernommen) — ein neues
Projekt muss möglich bleiben. Wer den Pool (bzw. Prozess) im Diagramm umbenennt, bekommt
Prozess-ID und -Name gleich mit. Trägt ein Prozess noch die ID des Modelers
(`Process_0jx2w61`), wird er beim Einlesen («Aus BPMN») und beim Öffnen
angeglichen. Eine **gewählte** Prozess-ID dagegen ist ein Vertrag
(Deployment, Worker, Aufrufer): sie folgt nur einer Umbenennung im Diagramm,
nie dem blossen Öffnen — sonst würde ein Prozess, dessen Pool etwas anders
heisst, still umbenannt. Umbenannt wird überall, wo die alte ID als ganzer
Wert steht (`processRef`, Diagramm, Nachrichtenflüsse, der Init-Worker mit der
Prozess-ID als Topic). Ein Name mit Leerzeichen oder Umlauten taugt nicht als
ID — dann bleibt alles, wie es ist (`src/poolIds.ts`).

Aus dem Ergebnis entstehen in einem Zug das `.bpmn` und der Ablaufbaum; jeder
Schritt beginnt als **Entwurf** — auch in Zweigen und Fehlerpfaden. Eine
Vorlage dazunehmen heisst: Datei in `public/templates/` ablegen und eine Zeile
in `ENGINES` ergänzen (`src/template.ts`).

### Spezifikationen löschen

In der Liste hat jede Spezifikation rechts einen Papierkorb. Vorher wird
gefragt, denn weg ist weg: entfernt werden
die Dateien `processes/<slug>.json`, `processes/<slug>.bpmn` und das
Änderungsprotokoll `processes/<slug>.audit.jsonl` — lokal endgültig, in
SharePoint in den Papierkorb der Site. Archivierte Teile des Protokolls
(`<slug>.audit-<Zeitstempel>.jsonl`) bleiben liegen.

Löschen darf nur, wer **Admin** ist — oder alle, wenn keine Anmeldung
verlangt ist (dann gilt ohnehin «alles erlaubt»). Editor und Viewer sehen den
Knopf nicht. Bewusst nur in der Liste, nicht in der Prozessansicht: dort
speichert die App automatisch, und ein Autosave nach dem Löschen legte die
Datei gleich wieder an.

### Der Admin-Bereich

Sieben Bereiche, in der Reihenfolge, in der sie gebraucht werden:

1. **Auftritt** — Kunde und Logo für die Kopfzeile.
2. **Katalog** — importieren, exportieren, nachschlagen. Das zählt in jeder
   Umgebung; in der Bankenzone ist es der einzige Bereich, der etwas tut.
   Das lokale Erzeugen (Projekt-Ordner, OpenAPI, Doku-Site) steckt darin
   zugeklappt: dazu müssen die Quellen erreichbar sein.
3. **API-Katalog** — OpenAPIs der Umsysteme, aus denen neue Services entstehen,
   siehe [API-Katalog](#api-katalog).
4. **Pattern** — wiederkehrende BPMN-Bausteine, siehe [Pattern](#pattern).
5. **Epics** — Klammern über mehrere Prozesse, siehe [Epics](#epics).
6. **Anmeldung** — Entra ID (Tenant, Client, Rollen, Einrichtungs-Link).
7. **Benachrichtigungen (Teams)** — Teams-Nachricht bei @-Erwähnungen und
   Antworten in Kommentaren: ein/aus, Wartezeit, Vorlage.

Bewusst **keine** Liste zum Durchblättern: die Klassen eines Prozesses stehen
in seiner Spezifikation unter «Datenmodell», dort wo sie gebraucht werden.
Hier bleibt eine Suche über Services **und** Domain-Typen zugleich — für die
eine Frage, die sich im Admin stellt: steht das drin?

### API-Katalog

Der Vorrat an OpenAPIs (3 oder Swagger 2.0), aus dem unter **Services** neue Collections
entstehen: «Neue Collection» und «OpenAPI importieren» haben neben der Datei den Knopf
**Aus dem API-Katalog** — suchen nach Service, API oder Operation. Er liegt in
`api-catalog/` des Ordners: `index.json` mit den Quellen und Operationen, dazu je API
eine Datei. In die Läufe «Auf Testumgebung» geht er nicht mit; eine Collection behält
ihre eigene Kopie (`services/openapi/`).

Zwei Arten von Quellen:

- **Finnova-Katalog** — der ganze Katalog als ein Paket. Er verlangt eine Anmeldung und
  lässt sich von keiner anderen Seite lesen; deshalb gibt der Admin-Bereich ein
  **Lesezeichen** heraus (oder dasselbe Skript für die Konsole), das auf der angemeldeten
  Seite läuft und eine Datei speichert. «Paket importieren» liest sie ein. Wählbar sind der
  **Stand** (je API ihre neuste Version bis dahin, leer: die neuste) und, nach dem ersten
  Import, einzelne Services. Das Paket **ersetzt** die Quelle; was sich nicht lesen liess,
  bleibt auf dem bisherigen Stand.
- **Quelle mit Dateien** — einzelne OpenAPI-Dateien eines anderen Systems. Eine Datei
  gleichen Namens ersetzt die vorherige, die anderen bleiben.

**Neu laden** ist derselbe Weg nochmals. Vor dem Schreiben steht, was neu, geändert und
entfallen ist, und welche Collections geänderte Operationen verwenden. Verglichen wird je
Operation mit allen Schemas, die sie erreicht — Beschreibungen zählen nicht. Kein Service
ändert sich dabei: die Collection zeigt beim «OpenAPI importieren» den neuen Stand an. Ist
eine Quelle älter als 90 Tage, steht es dabei.

**Verknüpfung.** Jede Collection gehört zu einer API des Katalogs, egal auf welchem Weg ihre
OpenAPI kam (`source.catalog`: Quelle, API, Stand). Aus dem Katalog gewählt, steht sie von
Anfang an da; eine Datei von Hand wird verknüpft, wenn der Katalog ihre API hat. Collections
von vorher erkennt der Admin-Bereich an ihren Operationen und verknüpft sie unter «Verknüpfte
Collections» auf einen Klick — Services, Typen und Mappings bleiben dabei, wie sie sind.

**Update.** Hat der Katalog einen neuen Stand, zeigt «Update auf …» (bei den verknüpften
Collections oder in der Collection unter «OpenAPI importieren») je Service, was geändert hat,
und empfiehlt die Version für das nächste Release des Projekts:

| Empfehlung | wann |
|---|---|
| Major | eine Operation, ein Feld oder ein Wert entfällt, ein Typ ändert, in der Anfrage wird etwas Pflicht oder enger begrenzt, ein Feld der Antwort wird optional |
| Minor | etwas kommt dazu: ein optionales Feld, ein Parameter, ein Wert |
| Patch | nichts, was ein Aufrufer sieht: Texte, Pfad, weitere Grenzen |
| kein Release | keine Operation der Collection ist betroffen, oder sie hat die Änderungen schon |

Übernommen wird nur, was zwischen der hinterlegten und der neuen OpenAPI geändert hat
(`src/apiCatalog/update.ts`). Eigene Namen, Mappings, ein eigenes `In`/`Out` und Klassen der
Domain bleiben; wo die API genau dort ändert, steht es beim Service zum Prüfen. Ein Service,
dessen Operation entfallen ist, bleibt ebenfalls — mit dem Namen des Nachfolgers, wenn es einen gibt.

Der Stand einer Collection richtet sich nach ihren Services: Hat der Abgleich mit dem Projekt sie
schon weitergebracht als die hinterlegte OpenAPI, steht ihr wirklicher Stand da, und
«OpenAPI nachführen …» tauscht nur noch die Datei aus (und holt neue Texte).

### Epics

Ein Epic klammert mehrere Prozesse, die zusammen geändert werden — z. B.
«Change XY». Ein Prozess kann in **beliebig vielen** Epics stehen (0..*).

- **Anlegen** darf nur ein Admin (Admin → Epics): Name, kurze Beschreibung,
  optional ein Link (z. B. auf das Jira-Epic). Die ID entsteht beim Anlegen
  aus dem Namen (`change-xy`) und bleibt; umbenennen ändert nur die Anzeige.
- **Zuordnen** kann, wer bearbeitet: im Prozess-Panel (kein Schritt gewählt)
  unter «Epics» — als Chip, «×» nimmt ihn wieder heraus.
- **Filtern** in der Übersicht: die Epics stehen als Chips neben den
  Status-Filtern, mit der Zahl ihrer Prozesse; ein Klick zeigt nur noch
  diese. Der Filter bleibt im Browser gemerkt. Jede Zeile zeigt ihre Epics,
  und die Suche findet Prozesse auch über den Epic-Namen.
- **Abschliessen** statt löschen: ein abgeschlossenes Epic lässt sich nicht
  mehr zuweisen, bleibt aber am Prozess (gestrichelt) und im Filter. Löschen
  entfernt es nur aus der `model.json` — in den Spezifikationen bleibt die
  ID stehen, wird aber nicht mehr gezeigt.

Die Definitionen liegen in `config/model.json` (`epics`), der Prozess trägt
nur die IDs (`epics: ["change-xy"]`). Ein erneuter BPMN-Abgleich lässt sie
unberührt; die Exporte nennen die Epics im Kopf.

### Pattern

Vieles im BPMN ist Hauskonvention, die an jedem Prozess gleich aussieht:
eine Benutzeraufgabe meldet ihren Status über Task-Listener und einen Timer
an ein Portal, eine Eskalation hängt als Timer an der Aufgabe und startet
über einen Link den Eskalationsprozess, am Ende steht ein `processStatus`. Solche Bausteine
legt der Admin als **Pattern** an; in der Spezifikation wählt man sie am
Element, statt sie Stück für Stück zu zeichnen.

**Pattern von Orchescala** sind fest dabei, stehen im Admin nur zur Ansicht
und nicht im BPMN — ihre Werte stehen in der Spezifikation:

- **Prozess-Bezeichnung** (`process-labels`, am Prozess): Deutsch und
  Französisch → `override lazy val processLabels: ProcessLabels =
  ProcessLabels("…", "…")` im Prozess-Objekt. Der Init-Worker setzt daraus
  `callingProcessKeyDE/FR`; die App kennt sie danach als Prozessvariablen.
  Das Pattern bringt die beiden Felder ins **`Out`** (Beispiel
  `processLabels.de` bzw. `.fr`; im Datenmodell tragen sie den Pattern-Chip, auch wenn sie aus der Domain kommen) —
  das `Out` entsteht, wenn es fehlt; ein Feld, das es schon gibt, bleibt.
  Entfernt man das Pattern, gehen die Felder mit. `processFromSpec` setzt die
  `processLabels` in ein Prozess-Objekt, das noch keine hat.

**Standard-Pattern** bringt Orchescala als BPMN mit, für C7 und C8 — jede
Firma hat sie, ohne sie zu pflegen. Im Admin stehen sie zur Ansicht; ein
eigenes Pattern mit derselben ID ersetzt eines. Passt ein eigenes Pattern
unter anderer ID an dieselbe Stelle, bekommt das spezifischere sie — bei
gleichem BPMN das eigene; erkannt wird je Stelle nur eines. Beispielprozesse
und Doku stehen in `democompany-patterns`:

- **Init Process** (`init-process`, Service-Task): der erste Schritt, Topic =
  Prozess-ID. Ist der Prozess gemockt, springt `output-mocked` über den Link
  ans Ende mit `processStatus = output-mocked`.
- **Identität übernehmen** (`identity-take-over`, leeres Zwischenereignis nach
  einer Benutzeraufgabe): ab hier arbeitet der Prozess mit der Identität
  dessen, der die Aufgabe erledigt hat.
- **Identität zurücksetzen** (`identity-reset`, leeres Zwischenereignis):
  wieder die Identität vor der Übernahme.
- **Mocks und Identität weitergeben** (`propagate-mocks`, Call Activity):
  `_servicesMocked`, `_mockedWorkers` und `_identityCorrelation` gehen an den
  Teilprozess.
- **Einmalige Ausführung** (`unique-execution`, am Prozess): Start über ein
  Nachrichten-Startereignis mit `businessKey`; ein zweiter Start mit demselben
  `businessKey` landet in der laufenden Instanz.
- **Prozess-Status am Ende** (`process-status`, Endereignis): setzt
  `processStatus` auf den Parameter (Vorgabe `succeeded`). Das Ende
  `output-mocked` von «Init Process» setzt ihn auch, gehört aber zu jenem
  Pattern: Was ein Pattern in seinem Block oder Pfad mitbringt, macht dort
  kein anderes Pattern aus — gleich, welches zuerst erkannt wird. Was ein
  Element darüber hinaus trägt, kann ein anderes Pattern sein.
- **Prozess mit Fehler stoppen** (`stop-with-error`, End- oder werfendes
  Zwischenereignis): unterbricht den Prozess mit einem Fehler, den DevOps im
  Cockpit bzw. in Operate behandeln — das Ereignis wird orange (ohne Blitz:
  ein Fehler-Endereignis würfe in Camunda 8 den BPMN-Fehler, ohne die
  Mappings auszuwerten), sofort ein Incident, dessen Meldung
  (`message`, Text oder FEEL) das Problem beschreibt. Ein Retry wirft ihn
  wieder; behandelt wird er durch Abbrechen der Instanz oder eine Process
  Instance Modification. Camunda 7: Groovy-Exception nach `asyncBefore` mit
  `failedJobRetryTimeCycle` `R1/PT0S` (ein Versuch, der Incident sofort);
  Camunda 8: `assert(false, false, …)` im Output-Mapping. Die Meldung steht
  danach in `_errorMessage` (C8 zusätzlich `_stopped`). Fester Text mit `"`
  schreibt der Engine-Wechsel nach Camunda 8 als FEEL-Text (`= "…\"…"`); in
  Camunda 7 ist Text mit `${` ein Ausdruck.
- **Prozess-Event senden** (`send-process-event`, Call Activity): ruft einen
  eigenen Event-Prozess auf — der Parameter `eventProcess` ist ein Prozess aus
  dem Katalog (Auswahl im Pattern). Ohne Wahl kommt das Pattern trotzdem hinein,
  mit einem Hinweis beim Einfügen und im Pattern: die Call Activity ruft dann
  keinen Prozess auf und lässt sich nicht deployen. Eine ungültige ID (ein
  Ausdruck, Leerzeichen, `"`) nimmt das Einfügen nicht an. Der eigene Prozess steht
  nicht zur Wahl; von Hand eingetippt gibt es einen Hinweis. Er bekommt
  `eventKey` (was passiert ist, Text oder FEEL, Vorgabe `started`), die
  Prozess-ID (`processDefinitionKey`) und die Instanz (`processInstanceId`) und
  gibt nichts zurück (C8: `propagateAllParentVariables` und
  `propagateAllChildVariables` aus). Was er damit macht, etwa einem Fremdsystem
  melden, ist seine Sache. Mit «Mocks und Identität weitergeben» an derselben
  Call Activity gelten Mocks und Identität auch dort. Die Instanz ist auf C8
  `string(camunda.processInstance.key)` (ab 8.10) — «Init Process» braucht es dafür nicht.
  Die Prozess-ID liest C7 zur Laufzeit; C8 kennt sie dort nicht, sie kommt
  beim Einfügen als Text hinein (Parameter «Aufrufender Prozess», Vorgabe
  `{{processId}}`, nur C8). Nach dem Umbenennen des Prozesses erkennt Orch Spec
  das Pattern weiter und zeigt die alte ID dort zum Anpassen; der Wechsel nach
  C7 sagt es, und zurück auf C8 gilt die neue.
- **Abbruch per Signal** (`cancel-by-signal`, am Prozess): ein unterbrechender
  Ereignis-Subprozess bricht die Instanz beim Signal `cancel-<Instanz>` ab —
  egal, wo sie wartet — und setzt `processStatus = canceled`. Das Präfix ist der
  Parameter `signalPrefix` (Vorgabe `cancel-`). C7 bindet das Signal mit
  `${execution.processInstanceId}`, C8 mit `camunda.processInstance.key` — das
  gibt es erst ab Version 8.10; auf 8.9 bliebe jede Instanz beim Start mit
  einem Incident stehen, das Einfügen auf C8 sagt es. Orchescala sendet das
  Signal mit dem Platzhalter `{processInstanceId}` im Namen. Das Ende
  `canceled` setzt `processStatus`, ist aber nicht «Prozess-Status am Ende»:
  auch was ein Subprozess im Block eines Patterns trägt, gehört zu ihm.

Ein **Parameter mit `"kind": "process"`** ist die ID eines Prozesses: immer
nur Text, auch wenn er im BPMN ausserhalb einer Zeichenkette steht (für FEEL
also nicht geeignet). Zur Auswahl stehen die Prozesse des Katalogs: die
Prozess-Objekte der Domain (`processName`) und was eine Call Activity schon
aufruft (`calledProcess` der Services), ohne den eigenen; einen anderen tippt
man ein. Bleibt er leer, sagt das Einfügen es.
Eine andere `kind` kennt Orch Spec nicht: der Parameter gilt als gewöhnlicher.
Das sagt nur der Import der Pattern-Datei; der Editor setzt keine `kind`.

Ein Parameter mit **`"engines": ["c8"]`** steht nur im BPMN dieser Engine: beim
Engine-Wechsel geht er nicht hinüber und fehlt auf der anderen auch nicht, auf
dem Rückweg gilt seine Vorgabe. Hat er einen anderen Wert als die Vorgabe, sagt
der Wechsel, dass dieser verloren geht.

**Ein Pattern ist ein kleines BPMN** — gezeichnet im selben Modeler wie der
Prozess (Admin → Pattern → «Im Editor bearbeiten»):

```
  ┌──────────────────────┐
  │ PatternTarget        │  der Anker: sein Typ (Benutzeraufgabe, Call Activity …)
  │  · Listener, Eingaben│  ist der Typ, an den das Pattern passt. Was an ihm
  └──◯───────────────────┘  hängt, kommt an jedes Element, das es wählt
     ↓ Timer ${timerEscalation}
     ◉ Link «escalate»

  ◉ Link «escalate» → [Start Escalation Process] → ○
                              losgelöster Block: braucht der Prozess einmal
```

- Der **Anker** ist das Element mit der ID `PatternTarget`. Seine Attribute,
  Erweiterungen (Listener, Ein-/Ausgaben, Properties) und Ereignisdefinitionen
  kommen ans gewählte Element, seine **Boundary-Ereignisse samt Pfad** daran —
  relativ zur Lage im Pattern, an Elemente anderer Grösse angepasst, und auf
  dem Rand verschoben, wo schon ein Ereignis sitzt.
- **Losgelöste Blöcke** (Link-Ziel → Aufruf → Ende, ein Ereignis-Subprozess)
  braucht der Prozess **einmal**: fehlt der Block, kommt er unter das Diagramm,
  rechts bündig mit dem Ablauf (der Pool wächst mit, was darunter liegt, rückt
  nach), sonst nicht.
  Signale, Nachrichten und Fehler werden über ihren Namen wiederverwendet.
- Ein Pattern **ohne Anker** gehört an den Prozess selbst (z. B. ein
  Ereignis-Subprozess für den Abbruch).
- **Parameter** stehen als `{{name}}` im BPMN — in Attributen, Texten,
  Skripten. Im Admin bekommen sie Beschriftung, Vorgabe und Bedeutung.
  Eingebaut sind `{{targetId}}`, `{{targetName}}`, `{{processId}}` und
  `{{startMessage}}` (Nachricht des Nachrichten-Startereignisses — fehlt es,
  wird das leere Startereignis beim Einfügen dazu, mit der Prozess-ID als
  Nachricht); eine Vorgabe darf sie nennen (`{{processId}}-inform`).
- **Farbe:** hat der Anker im Pattern eine Farbe (`bioc:fill`/`stroke`,
  `color:background-color`/`border-color` — wie der Camunda Modeler sie
  schreibt), bekommt das Element sie beim Einfügen — ausser es hat schon
  eine eigene Farbe (die bleibt). Das Entfernen nimmt die Farbe des Patterns
  wieder weg, wenn sie noch dieselbe ist. Erkannt wird ein Pattern nicht an
  der Farbe.
- **Je Engine ein BPMN** (Camunda 7 / 8): angeboten wird ein Pattern nur, wo
  es für die Engine der Spezifikation eines gibt.

**Wählen heisst einfügen.** Das Pattern steht sofort im Diagramm — nicht erst
beim Export. Danach liest der Abgleich das Diagramm neu; ein offener Modeler
lädt es nach. Die Werte der Parameter lassen sich am Schritt ändern (das
Pattern wird herausgenommen und mit den neuen Werten an derselben Stelle
wieder eingefügt), entfernen nimmt es samt Pfad heraus — und den gemeinsamen
Block, wenn ihn kein anderes Element mehr braucht. Ein Parameter, der nur im
gemeinsamen Block steht, gilt beim ersten Einfügen; danach gehört der Block
dem Prozess. Belegt das Element eine Variable des Patterns schon anders
(`camunda:in`/`out` gleichen Ziels, Input-/Output-Parameter gleichen Namens,
`zeebe:input`/`output`, ein Execution Listener `execution.setVariable("x", …)`
für dieselbe Variable), gilt das Pattern: die bisherige Zuordnung wird
ersetzt, statt doppelt dazustehen. Ein schon doppeltes Element bereinigt das
Anpassen eines Parameters. Gibt es einen gemeinsamen Block schon (sein
Einstieg, z. B. das Link-Ziel `output-mocked`), ergänzt das Einfügen an seinen
Elementen, was fehlt — etwa den Listener am Ende.

**Setzt ein Pattern am Endereignis eine Variable** (Camunda 7: Listener
`execution.setVariable("processStatus", "canceled")`, Camunda 8: Ausgabe),
ist das ein Ergebnis des Prozesses: das Einfügen legt das Feld im `Out` an.
`processStatus` mit einem Status von Orchescala wird ein fester Fall
(`processStatus: ProcessStatus.canceled.type = ProcessStatus.canceled`), mit
verschiedenen Status an verschiedenen Enden der Typ `ProcessStatus`; anderes
wird Text. `output-mocked` zählt nicht (dann liefert der Prozess den Mock), ein
`Out` mit Fällen bleibt, wie es ist.

**Parameter, die nur Text nehmen:** steht der Platzhalter im Pattern in einer
Zeichenkette eines Ausdrucks (`setVariable("processStatus", "{{processStatus}}")`),
ist der Wert Text, kein FEEL — das Feld am Schritt ist ein einfaches Textfeld,
`= ProcessStatus.succeeded` bzw. `= "succeeded"` wird zu `succeeded`. Zur Auswahl
stehen die Werte, die der Admin beim Parameter nennt (`values`), für
`processStatus` die Status von Orchescala; ein eigener Status (`ordered`) lässt
sich trotzdem eintippen. `"` und `\` nimmt ein solches Feld nicht — sie
beendeten die Zeichenkette im BPMN; das Einfügen sagt das. Im Datenmodell steht `ProcessStatus` (Orchescala) in der
Typ-Auswahl in einer eigenen Gruppe, immer sichtbar.

**Der Import erkennt Pattern** — aus demselben BPMN: ein Element trägt ein
Pattern, wenn alles, was am Anker hängt, auch an ihm hängt; die Werte der
Parameter werden dabei zurückgelesen. Verglichen wird tolerant: Reihenfolge,
IDs, Namen der Flussknoten, Leerraum und Gross-/Kleinschreibung zählen nicht,
`#{…}` gilt wie `${…}`, und was ein Element darüber hinaus trägt, stört nicht.
Den gemeinsamen Block erkennt der Import an seinem **Einstieg** (Link-Ziel
gleichen Namens, Ereignis-Subprozess mit gleichem Start). Bestimmtere Pattern
gehen vor: was eines für sich beansprucht, kann kein anderes haben; dasselbe
Pattern darf mehrmals am Element hängen (zwei Mail-Timer). Drücken ältere
Prozesse dasselbe anders aus, trägt die Pattern-Datei weitere
**Schreibweisen** (`variants`, je Engine eine Liste von Pattern-BPMN): die
Erkennung nimmt sie auch an, entfernen nimmt heraus, was erkannt wurde —
eingefügt wird immer das Pattern-BPMN selbst (so bringt «Werte ändern» ein
altes Element auf die aktuelle Schreibweise). Was ein Pattern auf einer Engine noch
nicht leistet, steht unter **Einschränkungen** (`limitations`, je Engine ein
Text): die Orch Spec sagt es beim Einfügen und in der Pattern-Verwaltung – nicht
nur in der Beschreibung.

Im **Baum** steht ein Pattern als Chip am Schritt; was es ins Diagramm bringt
— Timer, Link, gemeinsamer Block — ist Verdrahtung und steht als **eine**
Zeile in der Pattern-Farbe, die Schritte darunter erst auf Klick. Ein- und
Ausgaben, die ein Pattern am Element beisteuert (beim Prozess-Event:
Definition und Instanz des Prozesses, die Rückgaben), sind Implementation
und je BPMN verschieden — die Schrittansicht blendet sie aus und prüft sie
nicht (fehlende Pflichtfelder eingeschlossen; nur ein doppelter Name bleibt
ein Fehler); was fachlich zählt, steht als Parameter am Pattern. Der
fachliche Export nennt die Pattern am Schritt und lässt die Verdrahtung weg;
der Orchescala-Export nennt sie samt Werten und beschreibt am Ende jedes
verwendete Pattern mit Doku-Link.

Pattern reisen als Datei (Admin → Pattern → Exportieren / Importieren; der
Import ergänzt, gleiche ID wird ersetzt). Geprüft über **74 BPMN-Dateien**
aus Kundenprojekten mit 12 Pattern: 504 Stellen erkannt, jede lässt sich
entfernen und wieder einfügen und wird danach mit denselben Werten erkannt;
1187-mal an Elemente ohne das Pattern eingefügt und wiedererkannt; der Ablauf
bleibt mit und ohne Pattern derselbe.

### Wo ein Prozess in der Domain liegt

Aus `globex-savings-openSavingsV1` lässt sich `globex.savings.domain.openSavings.v1` ·
`OpenSavings` ableiten — die Version steht im Package, nicht im Objektnamen
(so heissen 68 von 71 Prozess-Objekten der Kundenprojekte). Bei
`globex-ordercard` steht in der ID nichts, woraus sich `orderCard`
gewinnen liesse; die Ableitung ergäbe `ordercard`, und der Bindestrich in
`globex-ordercard` wäre in einem Package-Namen nicht einmal erlaubt.

Deshalb steht die Zuordnung nicht im Namen, sondern im Katalog: der Scan
merkt sich `val processName` und `val topicName` der Domain-Objekte. Ein
Prozess findet damit sein Objekt genau, ein Service-Task seines über das
Topic. Über 72 BPMN-Dateien lösen sich so 32 Prozesse und 24 Interaktionen
**exakt** statt abgeleitet — darunter Fälle, die die Ableitung falsch rät:
das Topic `…createPensionProductV1.CreatePensionProduct` gehört zum Objekt
`ComposePensionProduct`, `CreatePensionProduct` ist der Prozess selbst.

Dasselbe gilt für die Objekte, die ein Prozess **ruft** — ein Teilprozess
im Mock des `InConfig` (`acme-vollmacht-loadPoasV1` → `LoadPoas` aus
`acme.vollmacht.domain.loadPoas.v1`), ein Service-Objekt über seinen
Namen (`acme-services-tadv2.GetProfileCompletionCustomerId` liegt in
`acme.services.domain.tad.v2`, abgeleitet wäre `…tadv2.domain.tadv2.v1`).
Der Import kommt dann ohne «Pfad prüfen».

Ohne Katalog-Eintrag bleibt die Ableitung — sie schreibt Umlaute um
(`Rückbestätigung` → `Rueckbestaetigung`) und lässt keine Bindestriche in
Package- oder Objektnamen zu.

### Domain-Katalog — die Typen der Service-Projekte

Damit die Typ-Auswahl echte Objekte anbietet, liest der Admin die
Orchescala-Domain der Projekte ein. Das geht nur, **wo die Quellen liegen** —
in der Bankenzone gibt es sie nicht; darum steht das Ganze unter
**Admin → Katalog → Katalog lokal erzeugen**, zugeklappt und optional. Welche
Projekte eingelesen werden, steht in einer **Liste, die man sieht und
sortiert**:

```
PROJEKT-ORDNER   oben steht, was bei gleichem Paket gewinnt
 1  initech-core-banking         ~/dev-initech/projects/initech-core-banking   117 Typen  ↑ ↓ ×
 2  globex-ordercard   ~/dev-globex/projects/…                   32 Typen  ↑ ↓ ×
 …
 8  globex-core-banking          ~/dev-globex/projects/globex-core-banking     696 Typen  ↑ ↓ ×
```

**Projekte wählen** nimmt den Ordner *über* den Projekten
(`~/dev-globex/projects`) — seine Unterordner mit einem `01-domain` kommen
alphabetisch in die Liste. Ist der gewählte Ordner selbst ein Projekt, kommt
eben dieses. Mehrere Wurzeln lassen sich nacheinander hinzufügen, etwa
`~/dev-initech/projects` und `~/dev-globex/projects`.
Auch ein Ordner weiter oben geht (`~/dev-globex` oder der Ordner mit beiden,
bis zwei Ebenen über den `projects`): jeder Ordner darunter, der Projekte
enthält, wird eine eigene Wurzel. Dasselbe gilt, wenn «Neu aufbauen» den
Zugriff auf einen Ordner verlangt — ein Ordner weiter oben deckt alle ab.

**Neu aufbauen** liest die Liste von oben nach unten frisch ein — rekursiv
nach `.scala`, Tests und Build-Ordner bleiben draussen. Dazu liest es je
Projekt die generierte `03-api/OpenApi.yml` (nicht die Postman-Variante): ihre
Services (Worker, Prozesse, Benutzeraufgaben, Signale) kommen lokal aufgebaut
(`builtAt`) dazu und ersetzen die, die ein früherer Aufbau für dieselben
Projekte gelesen hat. Neu **aufbauen**, nicht
ergänzen: nur so wirkt sich ein Umsortieren überhaupt aus.

Der Ordner-Zugriff wird gemerkt (IndexedDB), die Erlaubnis dazu verlangt der
Browser nach einem Neustart neu — und zwar **einmal für den Ordner über den
Projekten**, nicht je Projekt: gemerkt wird der gewählte Ordner (`root`), die
Projektordner darunter erben seinen Zugriff. Bei «Neu aufbauen» kommt darum
ein Dialog, nicht siebzehn (der Browser gibt die Erlaubnis nur auf einen
Klick hin; mehrere Dialoge nacheinander liesse er gar nicht zu). Fehlt sie
trotzdem, bleibt der Katalog unverändert stehen — ein halber Aufbau, der
stillschweigend Typen verliert, wäre schlimmer als gar keiner — und die
Meldung sagt, welcher Ordner zu bestätigen ist. Projekte aus einem älteren
Stand, die noch einzeln gemerkt sind, hängen sich beim nächsten **Projekte
wählen** an ihren Ordner darüber.

Gesammelt wird alles, was sich als Feldtyp verwenden lässt — die Objekte im
`schema/`-Ordner ebenso wie die `In` / `Out` der Services. Der Parser kennt
dabei drei Eigenheiten der Domain:

- **geteilte Paketangaben** (`package globex.crm.domain` +
  `package account.v1`) werden zusammengesetzt,
- **`In` als ADT** (`enum In: case Iban(…) case Generic(…)`) wird als
  Auswahl mit ihren Fällen erkannt,
- **`Out` steht oft gar nicht in der Datei** — es kommt aus dem Service-Trait;
  deshalb bekommt jedes Service-Objekt `In` und `Out`, auch ohne
  ausgeschriebene Definition.

**Die Reihenfolge der Liste ist der Vorrang.** Dieselbe Schnittstelle liegt
in mehreren Projekten — `client` gibt es unter `initech.core.banking.domain` und
unter `globex.core.banking.domain`. Beide zu führen hiesse zwei gleich heissende
Objekte in der Auswahl und einen Import auf gut Glück. Darum gewinnt das
weiter oben stehende Projekt: kommt später ein Paket mit demselben Schlüssel
(Paket ohne das Firmen-Segment, Version bleibt Teil davon — `client.v1` und
`client.v4` sind zwei APIs), wird es verworfen und gemeldet:

```
verworfen: globex.core.banking.domain.client.v1.schema (19 Typen)
           — Vorrang hat initech.core.banking.domain.client.v1.schema
```

Eingelesen werden nicht nur die Service-Projekte, sondern auch die
**Prozess-Projekte** — deren `In`/`Out` sind das, was ein Subprozess-Aufruf
braucht. Über 18 Projekte (`initech-core-banking` zuoberst) sind das **2095 Typen
aus 2625 Dateien**. Die Beispieldaten enthalten diesen Katalog bereits.

`InConfig` und `InitIn` fremder Projekte werden dabei übersprungen: das sind
Implementations-Details und stehen deshalb auch nicht zur Auswahl.

Wird ein Typ aus dem Katalog gewählt, setzt der Generator den passenden
`import` — bei `In`/`Out` das Service-Objekt, sonst den Typ selbst.

**Prozesse von der Doku-Site.** Wer die Quellen nicht lokal hat, holt die
Prozesse über **Von URL laden**: die Orchescala-Doku-Site führt je Firma eine
`catalog.html`, in der jeder Eintrag vollständig im Link steckt —
`.../site/globex/globex-savings/OpenApi.html#operation/Bpmn:%20openSavingsV1`. Daraus
entstehen die **Prozesse mit ihren `In`/`Out`** — also das, was sich als
Subprozess rufen lässt. Über den Globex-Katalog sind das **81 Prozesse aus 16
Projekten**.

Das Paket wird dabei aus Projekt und Prozessname abgeleitet
(`globex-savings` + `openSavingsV1` → `globex.savings.domain.openSavings.v1`). Sicher ist das
nur, wenn der Name die Version trägt; sonst ist der Katalogname die
BPMN-Prozess-ID und nicht der Scala-Name (`globex-ordercard` heisst dort
`OrderCard`) — solche Einträge sind als «Import prüfen» markiert. Deshalb
**füllt der Site-Import nur Lücken**: was aus den Quellen schon exakt bekannt
ist, bleibt stehen.

Worker kommen bewusst nicht von der Site: dort fehlt die API-Ebene
(`personV1` in `globex-crm-personV1.GetCustomer`), der Import wäre
geraten. Die stehen in der OpenAPI — mitsamt Mapping und Beschreibungen.

Aus dem Browser greift dabei **CORS** — und bei einem internen Doku-Server
tut es das oft: der Server ist erreichbar (ein Versuch mit `no-cors` liefert
eine Antwort), sendet aber kein `Access-Control-Allow-Origin`. Der
Browserweg funktioniert dort also erst, wenn der Server diesen Header setzt.

Weil `Failed to fetch` zwei ganz verschiedene Ursachen hat, unterscheidet die
App sie: schlägt der Abruf fehl, probiert sie es mit `no-cors` und meldet
entweder «erreichbar, aber keine CORS-Freigabe» oder «nicht erreichbar —
Netzwerk oder VPN prüfen». Beide Male mit dem Weg daran vorbei:
`node tools/site2catalog.ts <url>` im Terminal, dann die Katalog-Datei
einlesen. In Node gibt es kein CORS.

**In die Bankenzone:** **Exportieren** legt Services, Typen und die
Projekt-Reihenfolge in eine Datei (`orch-spec-katalog.json`); die lokalen
Pfade bleiben zurück. Draussen erzeugen, Datei mitnehmen, drinnen
**Importieren** — dort, wo die Quellen nicht liegen.

Der Import **ersetzt** den Katalog. Ergänzen würde alte Einträge stehen
lassen, die es längst nicht mehr gibt — und genau davor soll die OpenAPI ja
schützen. Ersetzen kann aber wegnehmen, worauf Spezifikationen zeigen; darum
wird vorher verglichen und **nur dann gefragt, wenn wirklich etwas fehlt**:

```
Der neue Katalog kennt weniger
3 Service(s) werden in Spezifikationen verwendet, stehen aber nicht im
neuen Katalog. Die Spezifikationen bleiben, wie sie sind — die Verweise
darin zeigen danach ins Leere und werden rot angezeigt.

  globex-crm-person.GetConsultant
  globex-crm-personV1.GetCustomer
  …
                              [Abbrechen]  [Trotzdem ersetzen]
```

Verglichen wird, worauf die Schritte zeigen (Service-ID, Topic, gerufener
Prozess) und welche Katalog-Typen in Feldern stehen. Ein Service, dessen ID
sich ändert, dessen Topic aber gleich bleibt, gilt als vorhanden — sonst
gäbe es Fehlalarm bei jedem Umbenennen.

**Mitgelieferter Katalog.** Liegt neben der App eine
`catalog.generated.json`, dann ist **sie** der Katalog. Die Doku-Site der
Firma bringt sie mit: der Helper erzeugt sie bei `publishDocs` mit denselben
Werkzeugen aus OpenAPI, Domain-Quellen und Site-Katalog — zuerst aus dem
Firmenprojekt selbst (dessen `01-domain` hält die geteilten Typen wie
`ProcessCallOrigin`), dann aus allen Projekt-Checkouts; so gewinnen bei
gleichem Namen die Firmentypen. Wer ohne Site arbeitet, liest dieselbe Datei
über «Katalog-Datei einlesen» ein. Sie ist der **ausgelieferte Stand** der
Projekte und wird beim Speichern nie in die `model.json` geschrieben.

**Lokal gewinnt.** Wer lokal entwickelt, überschreibt die Auslieferung gezielt:
was unter «Katalog lokal erzeugen» aufgebaut ist — die Projekte der Liste
«Projekt-Ordner» mit ihren Typen, die Services aus deren `03-api/OpenApi.yml`
und die mit «OpenAPI einlesen» gelesenen (sie tragen `builtAt`) —, gewinnt bei gleicher Kennung (Service-ID oder Topic;
bei Typen das ganze Projekt). Altbestand aus früheren
Importen oder von Hand Erfasstes (ohne `builtAt`) bleibt hinter der Auslieferung und ist nur dort sichtbar, wo sie
nichts hat. Unter **«Lokal überschreibt»** steht je Projekt, was überschrieben
ist und von wann beide Stände sind (mit Hinweis, wenn die Auslieferung neuer
ist); **«zurück zur Auslieferung»** nimmt die lokalen Einträge des Projekts aus
der `model.json` und das Projekt aus der Liste. Fehlt die
Datei, läuft alles wie bisher — nur ohne Service- und Firmentypen; die
Typ-Auswahl sagt dann «Kein Katalog geladen».

Im **Dev-Server** liegt keine Site daneben. Er nimmt
`public/catalog.generated.json` oder, was `ORCH_SPEC_CATALOG` nennt — die
Datei selbst oder den Site-Ordner, in dem `publishDocs` sie erzeugt; am
einfachsten in einer `.env.local` (nicht versioniert):

```bash
ORCH_SPEC_CATALOG=~/dev-mycompany/mycompany-orchescala/00-docs/site
```

Der Dev-Server nennt beim Start, welchen Katalog er ausliefert, und liest ihn
bei jedem Abruf neu — nach einem `publishDocs` genügt ein Reload.

Derselbe Weg hilft, solange der Doku-Server keine CORS-Freigabe hat:

```bash
node tools/site2catalog.ts https://docs.example.com/site/ --out katalog.json
```

Die Datei dann im Admin über **Importieren** einlesen. Durchgespielt: 162
Prozess-Typen übernommen, der Service-Katalog blieb dabei unberührt. Kennt
der Katalog einen Service nicht, springt eine aus dem Servicenamen abgeleitete
Vermutung ein; die ist in der Auswahl als «abgeleitet» markiert und der Import
trägt ein «Pfad prüfen».

### Aufteilung der Prozessansicht

Eine **Werkzeugzeile** oben: zurück zur Liste, Ansicht (Ablauf / Datenmodell),
die Werkzeuge des Ablaufs (Diagramm, alles auf-/zuklappen, mit BPMN
abgleichen) und rechts Speicherstand, Export und der Status der Spezifikation.

Darunter zwei Spalten: links das **Diagramm über dem Ablauf**, rechts —
in der Breite der Eigenschaften — **Titel, Suche und die Status-Chips als
Filter**, darunter die Eigenschaften des gewählten Schritts. Der Kopf der
rechten Spalte bleibt stehen, die Eigenschaften scrollen.

Im Datenmodell nimmt der Klassenbauer die volle Breite.

### Diagramm und Ablauf nebeneinander

Liegt zur Spezifikation ein BPMN, lässt es sich über dem Ablauf direkt
bearbeiten (Schalter **Diagramm**; Höhe ziehbar, Einstellung bleibt). Der
Modeler ist das vollständige bpmn-js — mit der Camunda-Erweiterung, ohne die
beim Speichern alle `camunda:`-Elemente verloren gingen. Er wird erst geladen,
wenn das Diagramm aufgeklappt wird (eigener Chunk, ~170 kB gzip).

**Projektfarben:** Sie kommen aus der Orchescala-Konfiguration —
`prepareDocs` schreibt `ProjectConfig.color` aller `ProjectsPerGitRepoConfig`
als `projectColors` in den Spec-Katalog (`catalog.generated.json`; `#fff`
gilt als keine Farbe). Im Admin (→ Katalog → Projekt-Ordner) lässt sich die
Farbe je Projekt überschreiben. Wird an einem Schritt ein
Worker oder Teilprozess gewählt, bekommt das Element die Farbe des Projekts,
mit dessen Namen Topic bzw. gerufener Prozess beginnt — das eigene Projekt
nicht (wie `colorForId`). Geschrieben wird `color:background-color` (und
`bioc:fill`), wie im Camunda Modeler.

Was synchron läuft:

- **Diagramm → Ablauf**: jede Änderung wird kurz danach neu eingelesen; die
  fachlichen Texte bleiben über die Element-ID erhalten. Das BPMN wird dabei
  als `processes/<slug>.bpmn` neben der Spezifikation gespeichert.
  **Service-Einstellungen gehen dabei nicht verloren**: Service, Topic,
  gerufener Prozess, Mappings und Mock stellt man in der Spezifikation ein,
  ins BPMN kommen sie erst beim Export. Der Abgleich vergleicht darum das neue
  Diagramm mit dem vorigen und ersetzt nur, was **das Diagramm** geändert hat
  — bis auf die Schreibweise der Engine (`${x}` wie `=x`), damit auch ein
  Wechsel C7 ⇄ C8 nichts überschreibt. Das gilt für jeden Abgleich: Änderung
  im Modeler, «BPMN wählen», Pattern, Prozess-ID, Engine-Wechsel.
- **Ablauf → Diagramm**: ein angeklickter Schritt wird im Diagramm ausgewählt
  und ins Bild geholt; ein umbenannter Schritt wird im Diagramm umbenannt —
  und der Weg zurück speichert die Datei.

Was **nicht** synchron läuft: Schritte anlegen oder löschen geht nur im
Diagramm. Der Ablauf ist eine abgeleitete Sicht; aus ihm einen BPMN-Graphen
samt Layout zu erzeugen, ist der noch offene Punkt unten.

Ein **Umbenennen zählt nicht mehr als technische Änderung**: der Abgleich
meldet es getrennt («✎ alt → neu») und lässt den Status stehen. Auf
«Angepasst» springt ein Schritt nur, wenn sich sein Vertrag ändert — Art,
Service, Topic, gerufener Prozess oder die Mappings.

### Kopieren und Einfügen — über Prozesse und Tabs hinweg

**Im Diagramm** wie in jedem Modeler: Elemente wählen, **Ctrl+C** (Mac ⌘C),
im selben oder einem anderen Prozess ins Diagramm klicken, **Ctrl+V** und
ablegen. Mit kommt nicht nur die Form, sondern alles, was die Spezifikation
zum Schritt führt:

- Beschreibung, Service bzw. Topic, gerufener Prozess, Ein- und Ausgaben samt
  Bedeutung und Abwahl, Mock, Zuständigkeit, Zweig-Bezeichnungen und
  -Bedingungen, behandelte Fehler,
- die **Interaktion** des Schritts (Benutzeraufgabe, eigener Worker, Signal …)
  mit ihren In/Out-Klassen und den eigenen Klassen, auf die diese verweisen.

**Im Datenmodell** über die Knöpfe: ⧉ im Kopf einer Klasse/Auswahl bzw. an
einer Feldzeile kopiert. Eingefügt wird eine Klasse links unten
(«‹Name› einfügen»), ein Feld unter den Feldern der gewählten Klasse — bei
einer Auswahl in die gemeinsamen Felder oder in einen Fall.

Was gilt:

- Alles Eingefügte ist **Entwurf** — im Ziel ist es noch nicht umgesetzt.
- **Klassen kommen immer als Kopie**, auch die, auf die ein Feld verweist;
  ist der Name vergeben, mit Zähler (`Address2`). Verweise in den Katalog
  bleiben Verweise. Ein Feldname wird in seiner Klasse eindeutig (`street2`),
  ebenso der Name einer Interaktion (`ReviewUT2`).
- **IDs**: ein eingefügter Schritt behält die ID aus der Quelle, wenn sie im
  Ziel frei ist — sonst die nach Konvention mit Zähler (`ReviewTask1`).
  Klassen, Felder und Interaktionen bekommen neue IDs; Kommentare der Quelle
  kommen nicht mit.
- **Zwischen Camunda 7 und 8**: das Diagramm verliert beim Einfügen die
  Angaben der anderen Engine; Zuständigkeit, behandelte Fehler und
  Bedingungen schreibt die App in der Form des Ziels hinein, Mappings und
  Topic wie immer der Export.
- Die Zwischenablage liegt im Browser (`localStorage`) und gilt für **alle
  Tabs und Fenster** derselben App in diesem Browser, auch nach einem Reload —
  nicht zwischen verschiedenen Browsern. Was darin liegt, zeigt der Chip in
  der Werkzeugleiste des Ablaufs («3 Schritte aus «Kartenbestellung»», ✕ leert).
- Im Verlauf steht das Einfügen als «Eingefügt aus «‹Prozess›»: n Elemente».

### Markdown-Felder formatieren

Die Markdown-Felder — **Ausgangslage / Ziel**, die **fachliche Beschreibung**
eines Schritts und die Beschreibung eines **Pattern** — stehen ausserhalb der
Bearbeitung formatiert da; ein Klick bearbeitet sie (die frühere Schaltfläche
«Vorschau» entfällt). Wer Text markiert, bekommt darüber eine kleine Leiste:
**fett**, *kursiv*, `Code` (Variablen, Topics …), Link, Aufzählung und
«Formatierung entfernen»; dazu Cmd/Ctrl+B, +I und +K (Link — danach ist die
Adresse markiert und wird überschrieben). Gespeichert wird Standard-Markdown,
so wie es in die Exporte geht; Textfarben gibt es bewusst nicht (der
Markdown-Export und die Scala-Kommentare könnten sie nicht darstellen).
Eingegebenes HTML wird in der Anzeige nie ausgeführt, Links nur mit
http(s)/mailto.

### Kommentare

Wie im arch-review: eine **Sprechblase** an jeder Stelle, an der etwas zu
klären sein kann, und ein **Panel** rechts mit dem Faden dieser Stelle — ein
Beitrag, Antworten darunter, irgendwann als **erledigt** abgehakt. Erledigte
bleiben stehen (ausgeblendet, «Erledigte einblenden» zeigt sie): wer später
dazukommt, soll sehen, was besprochen wurde.

Das Panel ist eine **schwebende Karte** (abgerundet, mit Schatten), nur so
hoch wie ihr Inhalt — das Eingabefeld steht direkt unter dem Faden. Neben der
Eigenschaften-Spalte, bei schmalem Fenster darüber; die Breite lässt sich am
linken Rand ziehen. Beiträge stehen ohne Rahmen untereinander, Antworten
eingerückt mit Pfeil; die Aktionen (reagieren, antworten, erledigt, löschen)
sind immer sichtbar. Der Kopf nennt die Stelle als Text: Bereich klein
darüber, Element · Teil fett. Der Verlauf steht in einer gleichen Karte.

Sprechblasen gibt es an:

| wo | Stellen |
| --- | --- |
| **Prozess** | Titel, Ausgangslage / Ziel, jede Prozessvariable |
| **Ablauf** | jeder Schritt und jeder Zweig im Baum |
| **Schritt** | Kopf, Beschreibung, Zuständigkeit, Service, jede Ein- und Ausgabe, jeder Zweig, jeder behandelte Fehler |
| **Datenmodell** | jede Interaktion, jeder Typ (auch in der Liste), jedes Feld, jeder Wert bzw. Fall |

Leer ist die Blase blass (in Zeilen erst beim Überfahren), mit offenen
Kommentaren blau mit Zahl, mit nur erledigten ein grünes Häkchen. Im Baum und
in der Typliste zählt sie das ganze Element samt seinen Teilen.

Das **Panel** öffnet der Klick auf eine Blase oder `💬` in der
Werkzeugleiste (mit der Zahl offener Kommentare). Ohne gewählte Stelle zeigt
es die **Übersicht** aller Stellen mit Kommentaren, nach Prozess, Ablauf,
Interaktionen und Datenmodell; **Weiter / Zurück** geht sie der Reihe nach
durch, in der Reihenfolge des Ablaufs, und läuft rund. Der Sprung wechselt
bei Bedarf in den Klassenbauer, klappt den Baum auf, wählt den Schritt und
holt die Stelle ins Bild. Das Element des offenen Kommentars bekommt einen
**blauen Rahmen** — die Stelle selbst und ihre Zeile im Baum bzw. in der
Typliste.

**Reaktionen:** Das Smiley-Icon an jedem Beitrag öffnet dasselbe Raster mit 40 Emojis wie im Eingabefeld (siehe unten).
Reaktionen stehen als Chips mit Anzahl unter dem Text; die eigene ist
hervorgehoben, der Tooltip nennt, wer so reagiert hat. Ein Klick auf einen
Chip reagiert ebenso bzw. nimmt die eigene Reaktion zurück. Gespeichert wird
am Beitrag (`reactions`: Emoji → Personen); wie Kommentare stehen Reaktionen
nicht im Verlauf und lösen keine Teams-Nachricht aus.

**Emojis im Text:** Das Smiley oben rechts im Eingabefeld (neuer Kommentar
und Antwort) öffnet ein Raster mit 40 gängigen Emojis — Stimmung (😀 🤔 😬 …),
Zustimmung (👍 👏 🙏 …) und Hinweise (✅ ❌ ⚠️ 💡 …). Das gewählte Emoji
landet an der Cursor-Position bzw. ersetzt die Markierung; das Feld behält
den Fokus. Emojis sind gewöhnliche Zeichen im Kommentartext.

**@-Erwähnungen:** «@» im Kommentar schlägt Personen vor — zuerst die, die im
Ordner schon gearbeitet oder kommentiert haben (`users.json`), dann Treffer
aus dem Entra-Verzeichnis. **Teams-Benachrichtigung** (Admin →
Benachrichtigungen): Erwähnte und — bei Antworten — wer den Faden angefangen
hat, bekommen nach einer Wartezeit eine persönliche Teams-Nachricht, gesammelt
je Person, mit einem Link direkt zum Kommentar
(`?spec=<slug>&comment=<id>`). Am Beitrag zeigt eine Uhr «ausstehend», ein
grüner Pfeil «gesendet». Einrichtung und Berechtigungen:
[docs/ENTRA-SETUP.md](docs/ENTRA-SETUP.md).

Gespeichert werden die Fäden in der Spezifikation (`comments`); die Stelle
steht als Schlüssel daran, z. B. `step:<id>#in:<name>` oder
`type:<id>#field:<id>` (siehe `src/comments.ts`). Beim Umbenennen eines
Schritts wandern die Fäden mit. Zeigt ein Faden auf eine Stelle, die es nicht
mehr gibt, steht er in der Übersicht unter **«Ohne Stelle»** — weggeworfen
wird er nicht. Kommentieren können Admins und Editoren; Viewer lesen mit.

Beide Text-Exporte tragen die **offenen** Kommentare mit, samt denen an den
Teilen eines Schritts oder Typs: der fachliche unter dem jeweiligen Schritt,
der Orchescala-Export zusätzlich als Zeile in der Schritt-Tabelle. Erledigte
bleiben in der Datei, aber aus den Exporten heraus.

### Verlauf — wer hat wann was geändert

Seit der Abgleich mit BPMN und Domain Werte der Spezifikation überschreibt
(eine Vorgabe kommt immer aus der Domain, eine Vorgabe der Spezifikation
fällt weg, wenn die Domain keine hat …), protokolliert die App **jede
Änderung**. Der Knopf mit der Uhr in der Werkzeugleiste öffnet den
**Verlauf** rechts, wo sonst die Kommentare stehen — ist ein Schritt gewählt,
gleich gefiltert auf ihn:

```
Verlauf  3 Einträge                                              ✕
[🔍 Suchen — Stelle, Feld, Wert, Notiz …                         ]
[Check data         ▾] [Alle Personen       ▾] [Letzte 7 Tage     ▾]
Von Hand  Abgleich BPMN  Abgleich Domain  Umwandlung  Beim Laden
┌ 09:14 Pascal Mengelt                                   Von Hand ┐
│ ~ Check data · Eingabe kind · Ausdruck                          │
│   =a → =b                                                       │
└─────────────────────────────────────────────────────────────────┘
┌ 08:50 Pascal Mengelt                              Abgleich BPMN ┐
│ Mit BPMN abgleichen: openSavings-impl.bpmn                      │
│ ~ Service Check data · Status   Entwurf → Angepasst             │
└─────────────────────────────────────────────────────────────────┘
```

- **Jeder Eintrag**: Zeitpunkt, wer (die Anmeldung, wie bei Kommentaren),
  **Herkunft** — von Hand, Abgleich BPMN, Abgleich Domain, Umwandlung
  (Engine, JUEL → FEEL), beim Laden (ausgemusterte Felder, Pool angeglichen,
  Typnamen mit dem Katalog verknüpft) —, beim Abgleich dessen Bericht
  (neu, entfallen, geändert, umbenannt, nur in der Spezifikation …), und je
  Änderung die Stelle mit Feld und **vorher → nachher**.
- **Die Stellen** sind dieselben wie bei den Kommentaren (`step:<id>#in:<name>`,
  `type:<id>#field:<id>` …) samt ihrem Namen zum Zeitpunkt der Änderung —
  ein Klick springt hin; was es nicht mehr gibt, steht mit «(entfallen)» in
  der Auswahl.
- **Filtern** nach Element (Schritt, Typ …), nach **Person**, nach
  **Zeitraum** (heute, letzte 7 oder 30 Tage, von–bis), nach Herkunft
  und mit einer **Textsuche** über Stelle, Feld, vorher/nachher, Notiz und
  Bericht — alle Wörter müssen vorkommen; passt nur eine Änderung, bleibt
  vom Eintrag nur sie stehen.
- **Erfasst** wird alles, weil die App zwei Stände vergleicht (`src/audit.ts`,
  `diffSpecs`) statt an jeder Stelle einzeln zu protokollieren: von Hand ist,
  was sich zwischen zwei Speicherläufen ändert; eine Änderung mit Herkunft
  (Abgleich, Pattern, Umwandlung …) wird ein eigener Eintrag mit ihrem Grund.
  Kommentare stehen nicht drin — sie sind selbst ein Verlauf.
- **Tippen** erzeugt je Autosave eine Zeile; die Anzeige fasst aufeinander
  folgende Einträge derselben Person innerhalb von zehn Minuten zusammen
  (erstes «vorher», letztes «nachher» je Feld).

Das Protokoll liegt **neben** der Spezifikation, nie in ihr — in keinem
Export, nicht in der JSON (siehe [Datenablage](#datenablage-im-geteilten-ordner)).

### Status je Schritt

**Entwurf → In Prüfung → Final → Angepasst → Umgesetzt → Abgenommen** — in
dieser Reihenfolge, an jedem Schritt (und an Klassen und Interaktionen im
Datenmodell). «Abgenommen» ist der Endzustand und deshalb als einziger Chip
gefüllt statt getönt. Die Verteilung steht im Kopf und ist zugleich Filter;
ein Klick auf den Chip im Baum schaltet weiter.

Der **Status der Spezifikation** wird nicht gesetzt: er ist der **kleinste**
Status ihrer Teile — der Schritte und dessen, was im Datenmodell einen Status
trägt. Steht ein Schritt noch auf «Entwurf», ist die ganze Spezifikation ein
Entwurf; erst wenn alles abgenommen ist, ist sie «Abgenommen». Oben rechts
steht er als Chip, ein Klick filtert den Ablauf danach; die Übersicht der
Prozesse und die Exporte zeigen denselben Stand.

### Was der Requirements Engineer festlegt

Die Spezifikation entsteht am BPMN. Fünf Dinge beschreibt sie darüber hinaus,
und jedes davon steht in einem Feld direkt am gewählten Element:

| am Element | Feld | landet im BPMN als |
| --- | --- | --- |
| Prozess | **Time to Live** (Tage) | `camunda:historyTimeToLive` |
| Benutzeraufgabe | **Zuständigkeit** — Gruppen und direkte Zuteilung | `camunda:candidateGroups` · `camunda:assignee` |
| Verzweigung | **Zweige** — Beschriftung und Bedingung | Name und `conditionExpression` des Sequenzflusses |
| Service-Task | **Behandelte Fehler** und reguläre Ausdrücke für Fehlercodes (jeder wird geprüft); ein Eintrag mit `=` ist ein FEEL-Ausdruck (Text oder Liste von Texten), sonst ein fester Text | `_handledErrors` · `_regexHandledErrors` — Camunda 8 eine Liste (`=["404"]`, mit Ausdrücken `=flatten(["404", codes.x])`), Camunda 7 ein Text mit Kommas (`404, ${codes.x}`) |

Diese Angaben gehen nicht nur in die Spezifikation, sondern **zurück ins
Diagramm**. Das ist kein Komfort, sondern Notwendigkeit: der Abgleich mit der
BPMN-Datei baut den Baum jedes Mal neu auf, und was nur in der Spezifikation
stünde, wäre danach weg.

Fehler, die von einem **Boundary-Event** kommen, lassen sich hier nicht
umbenennen oder löschen — Code und Pfad stehen im Diagramm, dort gehören sie
auch geändert. Bearbeitbar sind die aus `_handledErrors` / `_regexHandledErrors` und die hier neu
erfassten. Nebenpfade (Boundary-Events ohne Fehler) zählen nicht als behandelter Fehler.

**Klassen** beschreibt der Requirements Engineer an drei Stellen: am Prozess
(`In` · `Out`), an jeder Benutzeraufgabe (`In` · `Out`) und an jeder
empfangenen Nachricht (`In`). Das Nachrichten-Startereignis des Prozesses ist
davon ausgenommen — dessen Felder sind das `In` des Prozesses.

**Mappings** beschreibt er an den Service-Tasks und den Call Activities.

### Services und Teilprozesse mit vorbereitetem Mapping

Der Katalog kommt aus der **OpenAPI** der Projekte — eine Quelle für alles:
Worker, Prozesse, Benutzeraufgaben und Signale, jeweils mit ihren Ein- und
Ausgaben. Sie beschreibt, was **tatsächlich deployed** ist.

**Der Ordner gehört dazu.** Was im gewählten Ordner liegt, ist überall wählbar, bevor es
umgesetzt ist: die Services der Collections, die Service-Orchestrierungen (als Service, den ein
Schritt aufruft) und die Prozesse (für eine Call Activity und für eine Seite, mit ihrem In und
Out). Was der Katalog noch nicht hat, ist **noch nicht released** – im Auswahlfeld markiert, im
Befund eine Warnung statt eines Fehlers. Das nächste Release bringt es in den Katalog, und die
Warnung verschwindet. Ohne Katalog wird nichts markiert.

**Seite zum Benutzer-Task.** Beim Benutzer-Task legt **Seite anlegen** eine Seite an – der
Dialog «Neu» mit Titel und Pfad des Tasks, mit Login, den Feldern seines Out und einem Button
«Abschliessen»; mit KI auch eine Beschreibung für Claude. **Seite wählen** gibt einer bestehenden
Seite diesen Button am Ende, mit einem Eintrag im Verlauf der Seite.

**Admin → Katalog → Katalog lokal erzeugen → OpenAPI einlesen** nimmt einen Ordner und sammelt
alle `OpenApi.yml` darunter ein; «Dateien» wählt stattdessen einzelne. Beides
läuft im Browser, ohne Netzwerk. Für Skripte und CI dasselbe im Terminal:

```bash
node tools/openapi2catalog.ts <datei|ordner|url …> [--out model.json]
```

Aus der `OpenApi.yml` jedes Projekts liest die App:

| Operation | wird zu |
| --- | --- |
| `POST /process/<id>/async` — «Process start» | Teilprozess, Eingaben aus dem Request-Schema |
| `GET /process/…/variables` — «Process variables» | dessen Ausgaben |
| `POST /worker/<topic>` — «Worker: X» | Service; **das Topic ist der Pfad** |
| «UserTask variables / complete: X» | Benutzeraufgabe mit Ein- und Ausgaben |
| «Signal: X» / «Message: X» | Signal |

Das bringt drei Dinge, die die element-templates nicht haben: **Feld­beschreibungen**
aus den Schemas (in den Beispieldaten 1106 Felder), **`required`**, und
**Benutzeraufgaben und Signale** überhaupt. ADT-Eingaben (`enum In: case …`,
in der OpenAPI ein `oneOf`) werden zur Vereinigung ihrer Varianten
zusammengezogen. Der Vorgabe-Ausdruck ist `= name` — die Hauskonvention,
in FEEL, der Sprache der Spezifikation; in den Templates steht dafür JUEL,
mal `#{name}`, mal `#{execution.getVariable('name')}`, beides dasselbe.
Ältere Kataloge mit `#{name}` übersetzt die App beim Laden.

**JUEL wird FEEL, wo immer es geht.** Beim Öffnen einer Spezifikation werden
Mappings und Zweigbedingungen aus einem älteren Stand übersetzt, soweit es
ein FEEL-Gegenstück gibt; gespeichert wird das mit dem nächsten Autosave. Nur
was sich nicht übersetzen lässt (Bean-Aufrufe, Setter …), bleibt JUEL und
wird am Feld gemeldet.

Nicht in der OpenAPI stehen die konkreten `_handledErrors` — die liest der
Import aus dem BPMN, wo sie ohnehin gepflegt sind. `Init Worker` und das Feld
`inConfig` überspringt der Leser: Implementations-Details.

Zuvor kam der Katalog aus den Camunda **element-templates**. Die sind
inzwischen entfernt: sie enthielten auch Einträge, die es längst nicht mehr
gibt — beim Abgleich über 62 lokale OpenAPI-Dateien standen 115 Einträge nur
in den Templates, ohne Entsprechung in irgendeiner OpenAPI. Umgekehrt stimmten
von 274 gemeinsamen Einträgen 250 exakt überein, 21 unterschieden sich nur in
der Feldreihenfolge, und 3 hatten in der OpenAPI **mehr** Felder (dort fehlten
im Template die ADT-Varianten) — keiner hatte weniger.

Ein aus dem BPMN gelesener Schritt trägt oft kein Template, aber ein **Topic**
— und in der OpenAPI *ist* das Topic der Pfad und damit die Kennung. Die App
sucht deshalb über Kennung, Topic und gerufenen Prozess; so findet auch ein
importierter Schritt seinen Eintrag. Fehlen ihm Felder, die der Katalog kennt,
steht dort **«+ 16 aus Katalog»** — ein Klick übernimmt sie mit Ausdruck und
Bedeutung. Und wo ein Feld keine eigene Bedeutung hat, steht die aus dem
Katalog als Vorschlag im Eingabefeld, ohne mitgespeichert zu werden.

Die Mappings sind **bearbeitbar** — Ausdruck und fachliche Bedeutung je Zeile —
und jede Zeile hat ein **Häkchen**: Was möglich wäre, dieser Prozess aber nicht
braucht, wird **abgewählt** — so bleibt sichtbar, was es gäbe. Löschen geht
daneben ebenfalls, je Zeile über den Papierkorb.
Der Kopf zeigt dann «5 von 6», der Export listet die abgewählten getrennt als
«Nicht verwendet», und ein erneuter BPMN-Abgleich stellt sie nicht wieder her:
die Abwahl gehört der Spezifikation, wie die fachliche Bedeutung.

**Das Mapping misst sich am Datenmodell.** Hat der Schritt eine Interaktion mit
`In`/`Out`, sind deren Felder der Massstab; sonst der Katalog-Eintrag. Der Kopf
bietet dann «+ 1 aus Modell» bzw. «+ 1 aus Katalog» für das, was fehlt.
Löschen geht bei jeder Zeile — ein Feld des Massstabs steht danach wieder
unter «+ aus Modell» bereit; wer es sichtbar behalten will, wählt es ab.

**Pflichtfelder** tragen ein Sternchen: ein Feld, das im `In` der Interaktion
nicht optional ist — oder laut Katalog `required` —, muss der Service
bekommen. Die Zeile lässt sich deshalb weder abwählen noch entfernen; das
Sternchen und das Häkchen erklären das beim Überfahren. Fehlt ein
Pflichtfeld ganz oder ist es aus einem alten Stand abgewählt, steht das rot
über der Tabelle.

**Erweiterungen** sind trotzdem möglich: «+ Feld» gibt es immer, auch mit
Massstab — etwa für ein Feld, das der Service demnächst bekommt. Eine Zeile,
die das Modell noch nicht kennt, wird **gelb markiert** (Warnung, kein
Fehler), mit Zähler darüber («1 Zeile noch nicht im Modell — Erweiterung,
dort nachziehen»). Sobald das Feld im Datenmodell bzw. Katalog steht, ist
die Zeile ohne weiteres Zutun in Ordnung; bis dahin lässt sie sich auch
wieder entfernen. **Rot** bleibt dem Fehler vorbehalten: derselbe Name
zweimal in den aktiven Zeilen («Doppelt: «clientKey»»), denn die zweite
Zeile überschriebe die erste.

### FEEL-Ausdrücke — die Sprache der Spezifikation

Ein Mapping-Wert oder eine Zweigbedingung, die mit `=` beginnt, ist ein
FEEL-Ausdruck — **unabhängig von der Engine**. Die Spezifikation spricht
FEEL; was die Engine braucht, entsteht beim Export (siehe unten). Die App
prüft jeden Ausdruck **beim Tippen** und zeigt den Befund über dem Feld.
Ein FEEL-Feld ist eine Zeile — beim **Reinklicken** klappt es auf: der ganze
Ausdruck steht da, umgebrochen, und das Feld wächst beim Tippen mit (Enter
gibt eine neue Zeile; in den Pattern-Parametern übernimmt Enter, Shift+Enter
gibt die Zeile). Geprüft wird:

- **Syntax** — `= amount +` ist kein gültiges FEEL («Fehler an Position 9,
  Ausdruck unvollständig»).
- **Pfade** — `= client.addr.x` zeigt ins Leere («client hat kein Feld
  addr»); eine unbekannte Variable oder Funktion ebenso.
- **Typ** — `= client.address.zip` in ein `String`-Feld: «Ergebnis ist Zahl,
  das Feld erwartet Text». Der erwartete Typ kommt aus der In-Klasse der
  Interaktion — oder, wo der Schritt keine eigene hat, aus dem
  **Domain-Katalog**: das `<Objekt>.In` bzw. `.Out` des Service-Objekts
  (gefunden über Topic, gerufenen Prozess oder Interaktionsnamen) trägt die
  echten Scala-Typen. So werden auch importierte Prozesse geprüft. Ein
  optionales Feld nimmt auch `null`, ein `LocalDate` sowohl ein Datum als
  auch dessen Text. Ist ein Feld dort nicht `Option[…]` und hat keine
  Vorgabe, gilt es als Pflichtfeld.
- **Optional auf Pflicht** — `= accountTypes` in ein Pflichtfeld, wo
  `accountTypes` ein `Option[…]` ohne Vorgabe ist: Warnung, der Wert kann
  fehlen. Ein Feld **mit Vorgabewert** ist dagegen garantiert da, auch als
  `Option[…]` — als Quelle wie als Ziel.

Gerechnet wird mit **Beispielwerten**: aus dem Datenmodell entsteht ein
Kontext, in dem jede bekannte Variable einen zum Typ passenden Wert hat;
[feelin](https://github.com/nikku/feelin) wertet den Ausdruck darin aus. Die
Variablen sind das `In` des Prozesses, das `InitIn`, das `InConfig` (eigene
Stellschrauben und die der Schleifen), die Prozessvariablen der Spezifikation
und die Ausgaben aller Schritte — bei Letzteren ist der Typ
meist unbekannt, dort bleibt die Prüfung stumm statt falsch zu warnen. Rot
heisst Fehler. Der Tooltip des Feldes nennt bei gültigem FEEL den
Ergebnistyp. **Zweigbedingungen** werden genauso geprüft, mit erwartetem
Ergebnis Ja/Nein.

In einem **Camunda-7-Prozess** kommt eine gelbe Warnung dazu, wenn ein
Ausdruck kein JUEL-Gegenstück hat (`count(items)`, Filter, Listen,
Datumswerte) — man erfährt es beim Tippen, nicht erst beim Export.

**Vervollständigung:** `= cli` schlägt `client` vor, `client.` dessen Felder
(`name`, `address ›`), `client.addr` filtert. Je Vorschlag stehen Scala-Typ,
FEEL-Typ und Herkunft; Pfeiltasten wählen, Enter oder Tab übernimmt, Escape
schliesst. Vorgeschlagen werden nur Variablen und Pfade, keine Funktionen.

**Ausgaben** sehen zuerst das **Ergebnis des Services**: der Worker gibt
sein `Out` zurück, und dessen Felder werden zu Variablen des Jobs — die
Quelle heisst also `= accountId`, nicht `= out.accountId`. Woher das `Out`
kommt: die Out-Klasse der Interaktion, sonst das `<Objekt>.Out` aus dem
Domain-Katalog (über Topic bzw. gerufenen Prozess), sonst die
Ausgabe-Parameter des Katalog-Eintrags (ohne Typ). Dahinter stehen die
Prozessvariablen, wie in Camunda 8 auch. Der erwartete Typ ist der des
Out-Felds mit dem Namen der Zeile.

### Export: die App übersetzt in die Engine

Die Mappings leben in der Spezifikation; ins Diagramm kommen sie beim
**Export → BPMN**. Dort schreibt die App sie in die Form der Engine:

| | Camunda 8 | Camunda 7 |
| --- | --- | --- |
| Mapping | `<zeebe:ioMapping>` mit `source="=client.name"` | `<camunda:inputOutput>` mit `${client.prop("name").stringValue()}` |
| Teilprozess | ebenfalls `zeebe:ioMapping` | `<camunda:in source="client">` bzw. `sourceExpression="${client.prop("name").stringValue()}"` |
| Pfad (`a.b.c`) | `=a.b.c` | **Spin**: Orchescala legt Objekte in Camunda 7 als JSON ab — je Schritt `prop("…")`, am Ende der Wert nach dem Typ des Feldes im Datenmodell bzw. in der Domain: `stringValue()` (auch Datum), `numberValue()`, `boolValue()`; ein Objekt bzw. eine Liste bleibt der JSON-Knoten, für `count(…)` und `[1]` `elementList()`. Ohne bekannten Typ im Vergleich `value()`. `a.b != null` prüft jeden Schritt: `a != null && a.hasProp("b") && !a.prop("b").isNull()` — der Import liest das wieder als `a.b != null`. Das Ergebnis einer DMN Decision ist kein JSON (Map bzw. Liste): dort bleibt `a.b`. Den Typ kennt die App auch im Ausdruck einer Ausgabe (er liest das Ergebnis des Services: `clientKeyCardholder = debitCardDetail.basicData.clientKey` aus dem `Out`), bei Prozessvariablen, die eine Ausgabe eines Schritts sind (`debitCardDetail = debitCardDetail`), und bei Prozessvariablen mit Klassentyp. Ein älterer Text im Diagramm, der einen Pfad noch als `${a.b.c}` liest oder dem nur das Ende fehlt (`….prop("clientKey")`), wird beim Export neu geschrieben |
| Service (in der Spezifikation angelegt) | `_manualOutMapping` = `=true`, `_outputVariables` = Text `="a, b"` der Variablen, die die Ausgaben lesen (auch in FEEL-Ausdrücken; ohne: `NONE`, dann entfällt `_manualOutMapping`) | `_manualOutMapping` = `#{true}`, `_outputVariables` = `a, b` |
| Service (aus dem BPMN) | wie er war: `_manualOutMapping` bleibt; `_outputVariables` nur geändert, wenn Ausgaben an- oder abgewählt wurden; fehlte es (= alles), bleibt es weg | ebenso |
| Service (kein eigener Worker) mit eigenen Ausgaben, aber ohne `_manualOutMapping` und `_outputVariables` im Diagramm (z. B. neu gezeichnet) | wie in der Spezifikation angelegt: `_manualOutMapping` und `_outputVariables` — sonst schriebe der Worker sein ganzes `Out` als Prozessvariablen (und überschriebe etwa ein `accountKey` des Prozesses) | ebenso |
| Init-Worker | nie `_outputVariables` oder `_manualOutMapping` — er gibt das `InitIn` zurück | ebenso |
| Mock-Steuerung (nur am Teilprozess) | `_servicesMocked`, `_mockedWorkers`, `_identityCorrelation` = `=_servicesMocked` … — immer; der Export setzt `propagateAllParentVariables="false"` (Orchescala mappt explizit) | `<camunda:in source="_servicesMocked" target="_servicesMocked"/>` … — immer; dazu `impersonateUserId` (der alte Weg zur Identität — BPF/MAP starten noch ohne `_identityCorrelation`, ohne ihn riefe der Teilprozess die Services mit dem technischen Benutzer) |
| Mock am Schritt (gewählt) | zusätzlich `_outputMock` bzw. `_outputServiceMock` = `=createContractMock`, Feld im `InConfig` | dasselbe als `#{execution.getVariable('createContractMock')}` (am Teilprozess `source="createContractMock"`) |
| Service-Task | keine Mock-Steuerung — der Worker liest `_servicesMocked` selbst aus den Prozessvariablen; eine blosse Weitergabe im Diagramm fällt weg, ein fester Wert (`= true`) bleibt | ebenso |
| Steuerparameter (`_…`) | immer am Schluss der Eingaben bzw. Ausgaben | ebenso |
| Business Key am Teilprozess | nichts — der Teilprozess erbt die Business-ID der Instanz (ab 8.10); eine Eingabe `businessKey` am Schritt wird zu `zeebe:calledElement businessId="=…"` | `<camunda:in businessKey="#{execution.processBusinessKey}"/>` (immer) |
| Zweigbedingung | `=amount > 3` | `${amount > 3}` |
| Liste bzw. Kontext nur aus festen Werten, z. B. `[6026, 102]` | `=[6026, 102]` | `${JSON('[6026, 102]')}` (Spin) — auch in `camunda:in`; der Import liest `JSON('…')` / `S('…')` mit JSON-Text wieder als Liste bzw. Kontext, nicht als Text |
| Liste bzw. Kontext mit Variablen (JSON), z. B. `[{accountKey: accountKey, validUntil: "2299-12-31"}]` | `=[…]` | ein **Groovy-Skript** mit Spin: `org.camunda.spin.Spin.JSON(groovy.json.JsonOutput.toJson([['accountKey': v('accountKey'), …]]))` — `v(…)` liest Variablen und Pfade (fehlt etwas, `null`). Die erste Zeile `// FEEL: …` trägt den Ausdruck; der Abgleich liest ihn daraus zurück. Nur Werte, Variablen und Pfade; nicht in `camunda:in` |
| Variable, die fehlen darf (`x != null`, `x = []`, optional im Datenmodell) | `=x != null` | `${execution.getVariable("x") != null}` — `${x}` wirft in JUEL «Unknown property», wenn `x` nicht gesetzt ist; bei einem Pfad der Anfang: `execution.getVariable("a").prop("b")`. Nicht optional ist, was der Init-Worker immer setzt: ein Pflichtfeld des `InitIn`, seine Ausgaben, ein optionales Feld des `In` mit Vorgabe. Eine Bedingung, die sich im Diagramm nur darin unterscheidet, folgt beim Export dem heutigen Datenmodell |

FEEL → JUEL wird **strukturell** übersetzt, über den Parsebaum — nicht mit
Textersetzung, sonst würde aus `a = b` in einer Zeichenkette ein `==`. Die
Teilmenge mit JUEL-Gegenstück: Pfade, Literale, Rechnen (`Text + Text` wird
`concat`), Vergleiche (`=` → `==`, `between`, `in [...]`), `and`/`or`/`not`,
`if … then … else` (→ `? :`) und ein fester Listenindex (`items[1]` →
`items[0]`, FEEL zählt ab 1). Alles andere bleibt als FEEL im BPMN stehen und
wird im Export-Dialog als **«Stelle zum Prüfen»** gemeldet — lieber sichtbar
falsch als still verloren. Der Orchescala-Export (Markdown) zeigt die
Ausdrücke ebenfalls in Engine-Form, Nichtübersetzbares markiert.

Eine Ausgabe des Services unter ihrem eigenen Namen (`address = address`,
aus `_outputVariables` oder dem Katalog) ist beim Service aus dem BPMN **kein
Output-Parameter**: ohne manuelles Mapping setzt der Worker sie selbst —
ein zweiter Schreibvorgang wäre überflüssig und kann in parallelen Zweigen
zu Konflikten führen (`ENGINE-03005 … updated by another transaction
concurrently`); mit manuellem Mapping bleibt sie lokal wie bisher, ausser sie
wird neu angehakt. Angehakt oder abgewählt ändert sie `_outputVariables`.

Eine **ältere Spezifikation** (vor diesen Angaben importiert) weiss weder die
Art des Services noch seine Mock-Variable. Dann gilt, was das Diagramm sagt:
ohne `_manualOutMapping` nicht manuell, `_outputVariables` und
`_outputMock = getPoasMock` wie dort, und `x = x` mit x in `_outputVariables`
ohne Output-Parameter im Diagramm wird keiner — in `acme-product` legten
sonst `Get Details ClientKey` und `Get Details clientKeyCardholder` in den
zwei Zweigen eines Parallel-Gateways beide `master` und `person` an.
Ein Skript, das eine ältere Version als FEEL-Text eingepackt hat
(`= "«Groovy» …"`), bleibt im Diagramm stehen.

Angefasst werden nur Schritte, die in der Spezifikation Mapping-Zeilen haben;
abgewählte Zeilen kommen nicht ins BPMN, Steuerparameter (`_handledErrors`,
`_outputMock` …) bleiben, wie sie im Diagramm stehen. Alte JUEL-Werte aus
einem Import (`${x}`) werden unverändert übernommen — in einem
Camunda-8-Export mit Hinweis, denn dort wäre das ein fester Text.

**Import** kann beides lesen: `camunda:inputOutput` / `camunda:in` wie bisher
und für Camunda 8 `zeebe:ioMapping` (samt `_handledErrors` und `_outputMock`),
`zeebe:taskDefinition` (Topic), `zeebe:calledElement` (gerufener Prozess),
`zeebe:calledDecision` (Entscheidung) und `zeebe:assignmentDefinition`
(Gruppen, Zuständige). Eine FEEL-Quelle `=x` kommt als
`= x` in die Spezifikation — und **JUEL wird zu FEEL**: `${client.name}` wird
`= client.name`, `${a == b ? 'x' : 'y'}` wird `= if a = b then "x" else "y"`,
eine Vorlage wie `Hallo ${name}` wird `= "Hallo " + name`. Übersetzt wird
mit einem kleinen JUEL-Parser: Pfade, Literale, Rechnen (`%`/`mod` →
`modulo()`), Vergleiche (auch `eq`/`ne`/`lt`…), `&&`/`||`/`!`, `? :`,
`empty x`, Index `[0]` → `[1]` und die üblichen String-Methoden (`concat`,
`equals`, `contains`, `startsWith`, `toUpperCase`, `size`, `isEmpty` …).
Dazu die Camunda-7-Eigenheiten, die in FEEL schlicht Pfade oder Variablen
sind: Spin (`S(x)`, `JSON(x)`, `.elements()`, `.prop("k")`, `.value()`,
`.hasProp`, `.jsonPath("$.a")`), `execution.getVariable("x")` → `x`,
`execution.getProcessInstanceId()` → `string(camunda.processInstance.key)`
(die eigene Instanz in FEEL, ab Camunda 8.10 — kein Worker setzt dafür eine Variable;
`processInstanceId` und `processInstanceKey` meldet die Prüfung in C8 als Fehler),
`getBusinessKey()` → `businessKey`, `getProcessDefinition().getKey()` →
`processDefinitionKey` (so heissen sie in den Camunda-8-Prozessen),
`result.get("k")` → `result.k` und Zeitketten wie
`dateTime().toLocalDate().plusYears(1)` → `today() + duration("P1Y")`. Über
alle globex-Prozesse bleiben von gut 4000 Ausdrücken ein Dutzend übrig —
Setter, `append`, dynamische Variablennamen, `jsonPath`-Filter.
Was kein Gegenstück hat (fremde Methoden, Java-Aufrufe), bleibt als JUEL
stehen und wird am Feld gelb gemeldet — der Export übernimmt es für Camunda 7
unverändert. Ein fester Text ohne `${}` bleibt ein fester Text.

Die Beispieldaten enthalten **301 Einträge** (220 Services, 54 Teilprozesse,
19 Benutzeraufgaben, 8 Signale) aus 62 OpenAPI-Dateien.

### Camunda 7 ⇄ Camunda 8

«Camunda 7» meint das BPMN von Camunda 7 (`camunda:`-Erweiterungen, JUEL) – Operaton führt es
unverändert aus; orch-spec nennt diese Engine deshalb «Camunda 7 / Operaton» (`c7`), auch für ein
Projekt, das nur auf Camunda 7 läuft – in der Oberfläche, im Orchescala-Export und im Änderungsprotokoll
einer Umwandlung. Die Spezifikation kennt nur das BPMN; auf welcher Engine ein
Projekt läuft, steht in Orchescala (`engineType` in `PROJECT.conf`).

Ein Klick auf die Engine im Kopf («· Camunda 7 / Operaton») wandelt das Diagramm in die
andere Engine um — und zurück. Der Dialog wandelt erst zur Probe und zeigt,
was danach von Hand zu prüfen ist; umgestellt wird erst auf «Umwandeln».
Layout, IDs, Topics und Namen bleiben, nur die Erweiterungen wechseln die Form
(`src/engineConvert.ts`, Regeln wie im Migrationsleitfaden `bpmn-c7-to-c8`).

**Pattern gehen in ihrer Form für die andere Engine hinüber** (`src/patternConvert.ts`): was im
Diagramm als Pattern erkannt ist, setzt die Umwandlung danach mit seinen Parametern im BPMN der
Ziel-Engine neu ein — statt seine Ausdrücke einzeln zu übersetzen. So kommt «Identität übernehmen»
mit seinen Output-Mappings nach Camunda 8, obwohl sich `execution.getVariableTyped(…)` nicht
nach FEEL übersetzen lässt; was das Pattern ersetzt hat, steht nicht mehr unter «von Hand
prüfen». Hat ein Pattern kein BPMN für die Ziel-Engine, sagt der Dialog das. Eigene Schritte im
Ereignis-Subprozess eines Patterns (ein Task vor «canceled») bleiben darin: sie werden wie der Rest
umgewandelt und wieder angehängt, mit ihren Flüssen und IDs. Für alles übrige gelten die Regeln:

| Camunda 7 | Camunda 8 |
| --- | --- |
| `camunda:type="external"` `camunda:topic` | `zeebe:taskDefinition type` |
| `camunda:inputOutput` | `zeebe:ioMapping` (fester Text wird `="…"`) |
| `calledElement` + `camunda:in`/`out` | `zeebe:calledElement` (`propagateAll…="false"` — Orchescala mappt explizit; `variables="all"` wird gemeldet) + `zeebe:ioMapping` |
| `camunda:decisionRef` / `resultVariable` | `zeebe:calledDecision` |
| `camunda:assignee` / `candidateGroups` / `formKey` | `zeebe:userTask` + `assignmentDefinition` / `formDefinition` |
| `camunda:collection` / `elementVariable` | `zeebe:loopCharacteristics` |
| «Ergebnisse sammeln» (Orch Spec): leere `inputParameter` je lokaler Variable, End-Listener je Instanz schreibt `<liste>_<loopCounter>` (die erste auch `<liste>_n`), `camunda:asyncAfter` an `multiInstanceLoopCharacteristics` (je innere Instanz), `take`-Listener am ausgehenden Fluss sammelt ein — auf einer Camunda-7-Engine noch nicht geprüft | `outputCollection` / `outputElement` am Loop, die gelesenen Variablen als `=null`-Input je Instanz |
| `camunda:modelerTemplate` | `zeebe:modelerTemplate` (der Service-Verweis bleibt) |
| Listener `execution.setVariable("x", v)` an einem None-/Link-Event, Start- oder Boundary-Event | Output-Mapping `x` am Event |
| … an einer Aufgabe mit Ausgaben (`event="end"`) | ein weiteres Output-Mapping `x` |
| … sonst (Gateway, End-Event mit Definition, `event="start"`, Aufgabe ohne Ausgaben) | ein **None-Throw-Event** «set x» auf jedem Fluss davor (bzw. danach bei `end`) mit dem Output-Mapping — je Fluss eines, ein Join wartet so weiter auf alle Zweige |
| … an einem parallelen Fork mit einem Eingang (`event="end"`) | ein None-Throw-Event davor — er verzweigt sofort, so nicht je Zweig gleichzeitig |
| … an einem Sequenzfluss (`event="take"`) | ein None-Throw-Event «set x» auf dem Fluss |
| `${…}` in Bedingungen, Timern, Mappings | `=…` |

**Warum ein Throw-Event:** ein Output-Mapping greift beim Abschluss eines
Elements — an einem None-Event sofort, an einer Aufgabe erst, wenn sie fertig
ist (der Listener setzte die Variable beim Betreten). An einem Event-Based
Gateway und an einem Error-End-Event nimmt Camunda 8 das Mapping an und
**ignoriert es** (am Cluster geprüft). Und das erste Output-Mapping einer
Aufgabe nähme ihr die übrigen Ergebnisse — nur noch die gemappten gingen in den
Prozess. Das Throw-Event steht im Diagramm auf dem Fluss davor bzw. danach
(Lage prüfen, der Dialog meldet es); Bedingungen bleiben am Fluss. Typisch:
`readyForEvents` am Event-Based Gateway, auf das die Simulation wartet.

**Nicht übernommen** (und so gemeldet, die Variable fehlt dann; der Listener
bleibt als Kommentar am Element, für die Handarbeit): wo kein Fluss
davor bzw. danach ist, nach einem Event-Based Gateway (dort darf nur ein
Catch-Event folgen — also kein `end`-Listener am Gateway, kein `start`-Listener
an seinen Catch-Events) und bei einem unbekannten Listener-Event. Bei einer
Mehrfachausführung läuft das Event einmal, der Listener lief je Instanz; bei
mehreren Flüssen wird die Variable mehrmals gesetzt; bricht ein Boundary-Event
die Aufgabe ab, lief der `end`-Listener auch, das Event danach nicht — der
Dialog weist jeweils darauf hin. Ist ein Fluss-Stück kürzer als das Event,
bleibt es ohne Diagramm-Eintrag (gemeldet).

Ohne Gegenstück fallen still weg: `async…`, `exclusive`, Job-Prioritäten,
Retry-Zyklen, `historyTimeToLive` (zurück nach Camunda 7 kommt sie aus der
Spezifikation, ohne Angabe dort mit der Vorgabe 60 Tage). **Gemeldet** wird, was Handarbeit braucht: andere Listener,
Skripte (Groovy), nicht übersetzbare Ausdrücke, die Ergebnisform einer
Entscheidung und der Korrelationsschlüssel wartender Nachrichten
(vorgeschlagen: `=camunda.processInstance.businessId`, die Business-ID der Instanz).

Name der Nachricht (bzw. des Signals) steht am Schritt und lässt sich dort
ändern — wie Topic oder Timer gehört er der Spezifikation, der BPMN-Export
schreibt ihn in die `<bpmn:message>`. Nutzt ein anderes Element dieselbe
Nachricht, bekommt der Schritt eine eigene (bzw. die schon vorhandene mit dem
neuen Namen). Dasselbe gilt für Signal und Nachricht an einem Boundary-Event:
sie sind keine behandelten Fehler, sondern stehen am Schritt unter «Ereignisse
am Rand» — mit Name und, bei einer Nachricht, der Korrelation.

Bei einer wartenden Nachricht wählt man unter «Korrelation» einen der beiden
Wege des Gateways: `businessKey` oder `processInstanceId`. In Camunda 8 wird
daraus der Korrelationsschlüssel `=camunda.processInstance.businessId` (die Business-ID
der Instanz) bzw. `=string(camunda.processInstance.key)` (die eigene Instanz) — beides ab
Camunda 8.10. Ein altes `=processInstanceId` oder `=processInstanceKey` wird gemeldet — ein
Klick auf «processInstanceId» stellt es um. In Camunda 7 korreliert das Gateway direkt; die Wahl steht dort für die
Doku und für die Umstellung auf Camunda 8, die sie statt des Vorschlags
`=camunda.processInstance.businessId` übernimmt. Den Aufruf am Gateway
(`POST {{baseUrl}}/message/<name>?…`, wie in Postman) zeigt der
Orchescala-Export.

**On the fly** geht es auch ohne Umstellen: **Export → BPMN** hat die Wahl
«für Camunda 7 | Camunda 8». Die andere Engine wird beim Export umgewandelt
(`…-bpmn-c8.bpmn`), Spezifikation und Diagramm bleiben, wie sie sind.

### Exporte

| Export | für wen | Inhalt |
| --- | --- | --- |
| **Fachlich** | Fachbereich, Review, Abnahme | Ablauf in Prosa, Beschreibungen, offene Punkte — ohne technische Ausdrücke |
| **Orchescala** | Umsetzung und KI | Überblick als Baum, danach je Schritt ein Abschnitt mit stabiler ID: Topic, Service, Mappings, Fehler, Mocks, Zweige — bei einer wartenden Nachricht der Aufruf am Gateway |
| **Scala** | Umsetzung | das Datenmodell als Orchescala-Domain, dateiweise |
| **BPMN** | Umsetzung, Import | das Diagramm im Stand des Editors — für Camunda 7 oder 8 |
| **JSON** | Sicherung / Weiterverarbeitung | die Spezifikation selbst |

Der Orchescala-Export ist bewusst flach und explizit, damit daraus ohne
Navigieren im Baum Domain, Worker und Simulation abgeleitet werden können.

### Seiten der App – der Designer (E15)

Eine App ist eine Sammlung von Prozessen **und Seiten**: was nur liest oder einen Prozess
anstösst, ist eine Seite – öffentlich (ohne Login, über `/public` am Gateway) oder mit Login und
Rollen. Die Kopfzeile führt mit **Seiten** zu ihnen:

```
Seiten der App                                              [App] [+ Neu]
Termin buchen        /appointments/book       öffentlich
Termin bestätigen    /appointments/confirm    kundenberater   ⚠ 1
E-Mail bestätigt     /appointments/verified   öffentlich
```

Eine Seite öffnet den **Designer**, dreigeteilt:

- **Aufbau** – die Bausteine der Seite als Gliederung: Überschrift, Text, Auswahl (fest), Auswahl
  aus Liste (z. B. freie Termine), Eingabefelder, Zusammenfassung, Button, Abschnitt,
  Laden-Anzeige. Hinzufügen, verschieben, verdoppeln, entfernen; darunter die **Befunde**.
- **Vorschau** – die Seite live, mit **demselben Renderer wie die App**. Die Services liefern
  Beispieldaten aus ihrem `Out`-Typ (drei Einträge je Liste, Termine an den nächsten Tagen),
  Start, Message und Task gelingen. Ein Klick wählt den Baustein; die URL-Parameter (z. B.
  `token`) sind einstellbar.
- **Eigenschaften** – des Bausteins bzw. der Seite (Titel, Pfad, Zugang, Anfangszustand, Aktionen
  beim Laden). Die **Aktionen** – Service aufrufen, Prozess starten, Message senden,
  Benutzer-Task abschliessen, Wert setzen – wählen aus dem, was es gibt: die Worker der Domain
  (`val topicName`, aus dem Domain-Katalog), die Prozesse, Messages und Benutzer-Tasks der
  Spezifikationen. «Eingabe vorbelegen» trägt jedes Feld des `In` als `{{feld}}` ein. Pfade
  schlagen vor, was der Zustand kennt – auch die Felder der Ergebnisse.

**Wie ein Prozess** hat eine Seite eine Zuordnung zu **Firma und Projekt** und zu **Epics**
(Eigenschaften der Seite → Zuordnung; die Liste filtert nach Epic), **Kommentare** an der Seite
und an jedem Baustein (Sprechblase in der Gliederung, Panel mit Übersicht, «@», Teams,
Link `?page=<slug>&comment=<id>`) und einen **Verlauf** (Uhr in der Werkzeugleiste): wer wann was
geändert hat – von Hand oder als übernommener Entwurf von Claude (Quelle «KI (Claude)»).
Projekt, Epics und Kommentare stehen im Teil `spec` der Seiten-Datei; das Bündeln für die App
(`pages.json`) lässt ihn weg. Der Verlauf liegt daneben in `pages/<slug>.audit.jsonl`. Damit
Kommentare und Verlauf beim Verschieben am Baustein bleiben, hat jeder Baustein eine feste `id`
(der Renderer ignoriert sie); eine ältere Seite bekommt sie beim ersten Öffnen.

Die **Befunde** prüfen: unbekannte Services, Prozesse, Messages und Tasks; Pfade in Texten und
Listen, die im Zustand nicht vorkommen; ein Task-Abschluss auf einer öffentlichen Seite; doppelte
Pfade; was der Gateway öffentlich freigeben muss (`PublicAccess.workers`,
`processStarts`, `messages` – bei democompany aus `PUBLIC_WORKERS`, `PUBLIC_PROCESSES`, `PUBLIC_MESSAGES`).

**Die App zur Laufzeit:** Der Renderer (`src/pages/runtime/`) ist ein eigenes Bundle – immer
dasselbe, die Seiten kommen zur Laufzeit aus `pages.json`. Gebaut für ein Projekt:

```bash
UI_BASE=/app/<projekt>/ UI_PAGES=<spec>/pages UI_CONFIG=<config.json> \
  UI_OUT=<projekt>/03-worker/src/main/resources/ui npm run build:pages
```

Die Worker-App liefert es aus ihrem Classpath (`ui/`), der Gateway unter `/app/<projekt>/`.
`config.json` nennt den IdP (`authority`, `clientId`) – nur Seiten mit Login melden sich an.
Das Token liegt im `sessionStorage` des Tabs (Authorization Code + PKCE, erneuert nur bei Bedarf) –
lesbar für jedes Skript der Seite. Deshalb setzt der Renderer Texte nur als Text ein (kein HTML), und
was ein Aufruf darf, prüfen Gateway und Worker, nicht die Seite.
`npm run dev:pages` zeigt die Seiten eines Ordners mit dem Gateway dahinter (`GATEWAY`).

Das Format einer Seite:

```json
{
  "path": "appointments/book", "title": "Termin buchen", "access": "public",
  "state": { "step": "choose", "topic": "advice" },
  "load": [{ "do": "call", "service": "acme-shop-freeSlots", "public": true,
             "input": { "topic": "{{topic}}" }, "result": "slots" }],
  "body": [
    { "type": "pick", "bind": "appointment", "items": "slots.slots",
      "groupBy": { "path": "start", "format": "day" }, "itemLabel": "{{start|time}}–{{end|time}}" },
    { "type": "button", "label": "Anfragen", "validate": true, "actions": [
      { "do": "call", "service": "acme-shop-reserveSlot", "public": true, "result": "reservation",
        "errors": { "409": "Leider vergeben – bitte einen anderen wählen." } },
      { "do": "start", "process": "acme-shop-bookV1", "public": true, "businessKey": "{{reservation.token}}" },
      { "do": "set", "path": "step", "value": "sent" } ] }
  ]
}
```

Vorlagen: `{{pfad}}` (allein: der Wert selbst, auch ein Objekt; leere Werte fallen in Eingaben
weg), Formate `|date`, `|time`, `|datetime`, `|day`, `|label:<name>` (Texte aus `app.json`).
Bedingungen (`visible`): `pfad`, `!pfad`, `pfad == 'wert'`, `pfad != 'wert'`, mit `&&` und `||`.
Fehlertexte nach HTTP-Status – der Gateway gibt Anonymen nur den Status weiter.

### Services — Collections von REST-Services

Neben **Prozesse** und **Seiten** steht **Services**. Eine **Service Collection**
ist, was eine OpenAPI eines Service-Projekts anbietet — ganz oder ein **Teilpfad**
(`/clients`) —, so wie Orchescala es einpackt: je Operation ein ServiceTask mit
`In`/`Out` für den Prozess und `ServiceIn`/`ServiceOut` für den HTTP-Aufruf, dazu ein
ServiceWorker. Eine Collection kann **mehrere APIs** haben (`client v1`, `crm v2` …):
jeder Service gehört zu einer, und Projekt, API und Version ergeben seine Namen:

```
Projekt acme-crm · API client · Version 1
  → Paket        acme.crm.domain.client.v1
  → Super-Trait  ClientV1 (extends CompanyBpmnServiceTaskDsl)
  → Topics       acme-crm-clientV1.GetClient   (auch die Kennung im Service-Katalog)
```

- **OpenAPI importieren** liest eine OpenAPI 3 (YAML oder JSON) und listet die
  Operationen zum Ankreuzen — auf Wunsch nur die eines Teilpfads (die Collection
  merkt ihn sich). Gruppiert sind sie nach dem Teilpfad, der ihre API nennt: das
  erste feste Segment nach dem, was alle Pfade teilen (`/banks/{bankNumber}/clients/…`
  → `client`, `/crm/v2/…` → `crm v2`); API und Version sind je Gruppe änderbar. Was schon in der Collection ist, ist markiert und
  bleibt, wie es ist; was der Katalog schon kennt (gleiches Topic), steht als
  «⌁ Katalog» da. Je gewählter Operation entsteht ein Service: Pfad-, Query- und
  Header-Parameter mit Typen, Body von Anfrage und Antwort mit den Typen aus den
  Schemas (unter «Typen der API», einmal je Schema), ein erstes `In` (die Parameter
  und die Felder des Body) und `Out` (der Body unter eigenem Namen, das `etag`,
  wenn die API es sendet) — mit den Mappings `= name`.
- **In und Out ergänzen** mit dem Klassenbauer — zusätzliche Variablen, andere
  Typen, Beschreibungen.
- **Der Service** ist gegliedert wie die `ServiceWorkerDsl`, in der Reihenfolge, in
  der der Worker läuft: `In` → `apiUri(in)` (Methode, Pfad, Pfad-Parameter) →
  `querySegments(in)` → `inputHeaders(in)` → `inputMapper(in): ServiceIn` (der
  Body der Anfrage) → `ServiceResponse[ServiceOut]` (Body, Status und Header der Antwort) →
  `outputMapper(serviceOut, in): Out` → `Out` — links unter dem gewählten Service
  als Gliederung mit dem Wichtigsten je Teil (Felder, Body-Typ, gemappt/total), ein
  Klick springt hin. Die Mappings sind FEEL, geprüft wie
  im Prozess: Parameter und `ServiceIn` aus dem `In`, das `Out` aus `body`,
  `headers` und dem `In`.
- **Basispfad der Firma** (Übersicht): der Anfang jedes Pfads, den die Firma schon
  im `serviceBasePath` hat (`/banks/{bankNumber}` mit
  `serviceBasePath = s"…/banks/$bankNumber"`). Seine Platzhalter sind keine
  Parameter der Services, `apiUri` hängt nur den Rest an.
- **`def serviceBasePath` je API** (Übersicht): der Ausdruck aus dem `exports.scala`
  des Workers (`s"$filIsBasePath/…/banks/$bankNumber"`) — der Abgleich aus dem
  Projekt-Ordner übernimmt ihn, der Export schreibt ihn so. Leer: aus Basis-URL und
  Basispfad, mit `???` für die Platzhalter.
- **Header der Antwort** stehen unter `ServiceResponse` mit ihrem echten Namen; in
  FEEL heissen sie camelCase (`X-Core-Transaction-Id` → `headers.xCoreTransactionId`),
  der Worker findet sie unabhängig von Gross/Klein. Ein Out-Feld, dessen Name ein
  Header ist oder auf den er endet (`transactionId`), ist vorbelegt.
- **Bestehende importieren** übernimmt ein Projekt, dessen Services es schon gibt:
  aus dem Katalog mit allen oder einzelnen seiner APIs (die Service-Worker nach
  ihrem Topic `projekt-apiVn.Name`, `In`/`Out` aus dem Domain-Katalog) — APIs, die
  schon in einer Collection beschrieben sind, sind markiert —, oder als Datei aus
  einem anderen Ordner.
  Aus dem ServiceTask kommen Methode und Pfad (`val path`), die Bodies (`type
  ServiceIn`/`ServiceOut`) und die Typen der API (ihr Paket, z. B. `crm.v2.schema`);
  der Basispfad der Firma wird erkannt, CustomWorker ohne eigenen REST-Aufruf
  bleiben weg. Query und Header kennt der Katalog nicht — eine danach importierte
  OpenAPI **ergänzt** den Service gleichen Namens, statt einen zweiten anzulegen.
- **Abgleich** bringt eine Collection auf den Stand der Domain, ohne sie neu
  anzulegen. Gelesen wird wie beim Abgleich eines Prozesses: zuerst der eigene
  Projekt-Ordner (Admin → Katalog → Projekt-Ordner — er hat den aktuellen Stand),
  sonst der Katalog; ist der Ordner gemerkt, aber nicht lesbar, fragt der Abgleich
  nach Ordner oder ZIP, statt still den Katalog zu nehmen. «Bestehende importieren»
  liest ebenso zuerst den Projekt-Ordner. Was die Domain kennt, gilt (Anfrage, Bodies, Felder von In und
  Out, Typen der API); Mappings, eigene Felder, Query und Header, Status und
  Beschreibung bleiben. Ein Dialog zeigt vorher, was neu dazukommt, sich ändert
  oder wegfällt.
- **Export**: der Scala-Code im Hausstil von `./helper.scala serviceTask` —
  Super-Trait, je Service der ServiceTask (Topic, Pfad, In/Out, ServiceIn/Out,
  Mock, Beispiele) und der ServiceWorker (Methode, `apiUri`, Query, Header,
  `inputMapper`, `outputMapper`), die Typen unter `schema/`, `serviceBasePath`
  aus `servers` der OpenAPI. Die FEEL-Mappings werden Scala: Pfade mit `Option`
  unterwegs (`body.address.flatMap(_.city)`), `headers.etag` →
  `headers.get("etag")`, Literale nach dem Zieltyp. Ein Pflichtfeld des `Out` aus
  einem optionalen Wert wird ein Schritt, der mit `ServiceMappingError` scheitert.
  Was sich nicht übersetzen lässt, steht als `???` mit dem FEEL im Kommentar —
  der Dialog nennt die Stellen. Je API ein Paket mit eigenem Super-Trait; ein Typ
  der API liegt im `schema/` der ersten API, die ihn braucht, die anderen
  importieren ihn. **Services from Spec** kopiert
  `./helper.scala processFromSpec orchspec:…` (Format v2, `kind:
  serviceCollection`): der Helper legt an, was fehlt, vergleicht Bestehendes
  (überschreibt nie) und registriert je API die Worker in der `WorkerApp`
  (`clientV1Workers`) und die Services als Gruppe in der API-Doku (`clientV1Api`).

Ablage: `services/<projekt>[-<titel>].json`, gespeichert wie ein Prozess
(automatisch, mit Konflikterkennung).

**Service-Orchestrierung** («Neue Orchestrierung»): ein Worker, der Services der
Collections aufruft — modelliert wie ein Prozess, mit demselben BPMN-Modeler, aber
nur mit Service- und Script-Tasks, parallelen und exklusiven Gateways (anderes
meldet die Übersicht).

- **Service-Task:** der Service (aus den Collections), je Feld seines `In` ein
  FEEL-Mapping auf das In und die Ergebnisse davor, der Name seines Ergebnisses
  (ohne Angabe: der Service-Name, `getClient`).
- **Script-Task:** Zuweisungen in FEEL — danach unter ihrem Namen bekannt.
- **Exklusives Gateway:** je Zweig eine Bedingung in FEEL; der Standardfluss oder der
  eine Zweig ohne Bedingung ist das `else`. Was ein Zweig liefert, ist danach optional.
- **Übersicht:** Name (das Objekt des CustomTasks), `descr`, `In` und `Out` (auch
  `NoInput`/`NoOutput`), je Out-Feld sein Mapping, und was noch fehlt.
- **Export:** ein CustomTask (`CompanyBpmnCustomTaskDsl`) und sein CustomWorker im
  Paket der API. `runWorkZIO` ist ein `for`: ein Service-Aufruf
  `XWorker().runWorkFromWorkerUnsafe(X.In(…)).mapError(…)`, parallele Zweige mit
  `fork`/`join`, ein exklusives Gateway als `match` oder `if … then … else …`, am Ende `yield Out(…)`.
  Jeder Pfad eines Gateways ist eine eigene Methode (`pathPutClient`) mit dem, was er liest, als
  Parameter. Über die ID in ihrem Kommentar (`/** path Flow_1: … */`) findet «Mit Code abgleichen» sie
  wieder, auch umbenannt, und gleicht die Schritte des Pfads ab. Ist der Typ einer Variable nicht sicher
  (z. B. ein Feld mit Constraint), bleibt der Pfad direkt im `for`; in Schleifen bleiben die Pfade in `repeat`.
  Bedingungen werden Scala (Vergleiche, `null`, `and`/`or`/`not`, mit `Option`:
  `segment = 3` → `segment.contains(3)`); ein Pflichtwert, der unterwegs optional ist,
  wird ein Schritt, der mit `CustomError` scheitert. Der Helper schreibt und registriert
  ihn wie eine Collection (`processFromSpec`, Format v2, `kind: serviceOrchestration`).

### KI-Modus – Seiten und Prozesse mit Claude

Gibt das Studio die KI frei (sein Key in `STUDIO_AI_ANTHROPIC_API_KEY`, Symbol ✦ oben rechts), ändert
Claude auf Wunsch eine Seite oder einen Prozess als **Entwurf**: geprüft mit denselben Befunden wie im
Designer, übernommen oder verworfen vom RE. Im Browser liegt kein Key; ohne Freigabe ist von KI nichts
zu sehen. Bedienung, Schalter, welche Daten an Anthropic gehen und die gemessenen Kosten:
[docs/KI-MODUS.md](docs/KI-MODUS.md).

## Datenablage im geteilten Ordner

```
<geteilter Ordner>/
├── config/
│   └── model.json            Service-Katalog, Domain-Typen, Anmeldung, Benachrichtigungen
├── users.json                wer hier arbeitet — Vorschläge bei «@» in Kommentaren
├── pages/
│   ├── app.json              Titel, Startseite und Texte für Werte der App
│   └── <slug>.json           eine Seite (siehe «Seiten der App»)
├── services/
│   └── <slug>.json           eine Service Collection (siehe «Services»)
├── api-catalog/
│   ├── index.json            Quellen, APIs und ihre Operationen (siehe «API-Katalog»)
│   └── <quelle>.<api>.json   die OpenAPI einer API
└── processes/
    ├── <slug>.json           die Spezifikation
    ├── <slug>.bpmn           das Diagramm dazu (im Editor bearbeitbar)
    └── <slug>.audit.jsonl    ihr Änderungsprotokoll (Verlauf), eine Zeile je Eintrag
```

Fehlen `config/model.json` oder `processes/`, legt die App sie an. Eine
vorhandene, aber defekte `model.json` wird nie überschrieben. Auch eine
defekte `users.json` nicht: sie wird vor dem nächsten Eintrag unverändert
als `users.broken-<Zeitstempel>.json` gesichert, dann beginnt die Liste neu
(klappt die Sicherung nicht, bleibt alles, wie es ist). Die Stammdaten
liegen in `config/`, damit dort in SharePoint nur Admins schreiben
([docs/SHAREPOINT-SETUP.md, Teil 3b](docs/SHAREPOINT-SETUP.md#teil-3b--stammdaten-schützen-config)). Ältere
Ordner mit der `model.json` im Hauptordner laufen weiter; der Admin-Bereich
weist darauf hin, sie von Hand nach `config/` zu verschieben. Änderungen werden ca. eine
Sekunde nach der letzten Eingabe automatisch gespeichert; Konflikte werden
über lastModified bzw. ETag erkannt.

Das **Änderungsprotokoll** wird nur angehängt, und erst, wenn die
Spezifikation gespeichert ist — schlägt das fehl, geht es mit dem nächsten
Speichern nochmals. Wer gleichzeitig anhängt, bekommt einen Konflikt
(lastModified bzw. ETag) und liest neu. Über 2000 Einträge wandert der ältere
Teil in ein Archiv `<slug>.audit-<Zeitstempel>.jsonl`; die laufende Datei
behält die letzten 1000. Eine kaputte Zeile kostet nur sich selbst. Die
Liste der Spezifikationen liest nur `.json` und sieht die Protokolle nicht.

**Ordner der Firma.** Jede Firma hat einen vorgesehenen Ordner für Orch Spec,
nach Konvention `00-docs/testdata/spec` im Firmenprojekt (`docsSpecDir` im
`CompanyOrchescalaDevHelper`). `./helper.scala prepareDocs` legt ihn an, und die
lokale Vorschau der Doku-Site liefert ihn als `spec/folder.json` (nur aus dem
Speicher, nicht in der Site). Die Startseite zeigt ihn dann unter «Lokaler
Ordner» mit einem Knopf zum Kopieren — im Ordner-Dialog unter macOS mit ⌘⇧G
einfügen. Ein Browser kann keinen Ordner vorgegeben bekommen: verknüpft wird
einmal je Vorschau-Port, danach merkt ihn sich der Browser. Ohne Vorschau
(Dev-Server, publizierte Site) gibt es keine `folder.json` und keinen Hinweis.

## Anmeldung (Microsoft Entra ID)

Wie im arch-review: MSAL im Browser, Authorization Code Flow + PKCE, kein
eigener Server. Konfiguriert wird unter **Admin → Anmeldung** (Tenant-ID,
Client-ID, Rollen, aktiv); die Einstellung liegt als `auth` in der
`config/model.json`. Drei Stufen über Entra-App-Rollen: **Admin** (alles, auch
Spezifikationen löschen), **Editor** (Spezifikationen bearbeiten), **Viewer**
(nur lesen). Für den
SharePoint-Modus erzeugt der Admin einen **Einrichtungs-Link**, der Anmeldung
und Ordner in einem Schritt setzt.

**Am Orch Studio** (`06-orch-studio`) ist es eine zweite Anmeldung, die des Studios: Hat es ein Login,
lädt orch-spec nur mit einer Sitzung, fragt `GET /auth/me` und zeigt oben, wer angemeldet ist, und die
Rolle. Mit `spec.view` ist orch-spec nur zum Lesen – samt dem Kommentar «An die Entwicklung» –, mit
`spec.edit` gilt, was orch-spec selbst erlaubt. Autor von Kommentaren und Läufen ist dann die Person
des Studios, wenn in orch-spec selbst niemand angemeldet ist. Ohne Studio, oder mit einem ohne Login,
ändert sich nichts.

**Die Spez im Studio.** Ein Studio hält eine Spez für seine Projekte, die das so eingestellt haben
(`"spec": "studio"`): Dann zeigt die Startkarte neben SharePoint und dem lokalen Ordner den Speicher
**Studio** – eine Karte, mit den Projekten darin. Es sind dieselben Dateien (`config/model.json`, `processes/`, `pages/`,
…), gelesen und geschrieben über `/spec/…` des Studios (`src/platform/studioBackend.ts`); Konflikte
laufen wie im Ordner über die Version der Datei. Die Sperre eines offenen Laufs hält dort das Studio:
Es lehnt das Schreiben ab, auch für jemanden, der den Lauf nicht gestartet hat. **«Ins Studio»** in der
Kopfzeile (wer bearbeiten darf, mit einem Ordner oder SharePoint offen) kopiert alle Textdateien des
offenen Ordners in die Spez des Studios; hat die schon Dateien, erst nach «Ersetzen». Der Ordner
selbst bleibt, wie er ist; zurück geht es mit dem Export. Ohne Studio öffnet orch-spec wie bisher einen
lokalen Ordner oder SharePoint.

**Das Projekt als Filter** (Schritt 6.9). Die Listen – Prozesse, Services, Seiten – zeigen alles, was in der Spez
liegt; im Kopf jeder Liste lässt sich ein Projekt wählen und wieder ausschalten («Alle Projekte»). Es ist ein Filter
für alle Listen, wie die Epics, und bleibt im Tab über ein Neuladen (`src/platform/projectFilter.ts`). In der Spez des
Studios bietet er auch die Projekte des Studios an, die noch nichts haben. Mit einem Projekt im Filter ist es für einen
neuen Prozess, eine neue Collection oder Orchestrierung vorgeschlagen, eine neue Seite bekommt es, und «Auf
Testumgebung» gilt ihm, solange nichts anderes offen ist. Findet das Studio seine Projekte in Git (Schritt 6.8),
zeigt der Admin-Bereich unter **Projekte aus Git**, welche es sind, wann es die Repos zuletzt las und was dabei
schiefging; **«Neu lesen»** liest sie sofort (`POST /platform/refresh`, mit `spec.edit`).

Die Anmeldung lässt sich per URL nicht umgehen, auch im Dev-Server nicht;
wer sich ausgesperrt hat, setzt in der `config/model.json` `auth.enabled` auf
`false`. Im Dev-Server schreibt `?teamsmock` Teams-Nachrichten in die
Konsole statt sie zu senden, `&teamsdelay=<Sekunden>` verkürzt die
Wartezeit.

Anleitungen:

- [docs/ENTRA-SETUP.md](docs/ENTRA-SETUP.md) — App-Registrierung,
  Umleitungs-URIs, Berechtigungen (Dateien, Verzeichnissuche, Teams),
  App-Rollen, Einrichtung in der App, Fehlermeldungen
- [docs/ENTRA-ADMIN-ANLEITUNG.md](docs/ENTRA-ADMIN-ANLEITUNG.md) — die
  kompakte Fassung für die Entra-Administration
- [docs/SHAREPOINT-SETUP.md](docs/SHAREPOINT-SETUP.md) — Site und Ordner,
  Berechtigungen je Rolle, `config/` schützen, verbinden und
  Einrichtungs-Link verteilen

## Werkzeuge (CLI)

Dieselbe Logik wie in der App, für Skripte und CI:

```bash
node tools/bpmn2spec.ts <datei.bpmn> [ziel.json]
```

Erzeugt bzw. aktualisiert eine Spezifikation aus einer BPMN-Datei. Existiert
die Zieldatei, bleiben die fachlichen Texte erhalten und es wird ein
Änderungsbericht ausgegeben.

```bash
node tools/site2catalog.ts <url-oder-datei> [--out model.json]
```

Holt die Prozesse von der Doku-Site (Startseite oder eine `catalog.html`) in
den Domain-Katalog. In Node greift kein CORS — wo der Browser scheitert, kommt
man hier immer an den Katalog und exportiert ihn anschliessend als Datei.

```bash
node tools/domain2catalog.ts <ordner…> [--out model.json]
node tools/domain2catalog.ts --from model.json
```

Liest die Orchescala-Domain ein und schreibt den Domain-Katalog in die
`model.json` — dieselbe Logik wie in der App, aber mit Pfaden statt
Ordnerauswahl. Ein Ordner darf ein Projekt sein oder ein Ordner darüber; dann
kommen alle Projekte darunter, alphabetisch. **Die Reihenfolge ist der
Vorrang**; verworfene Pakete stehen am Ende der Ausgabe.

Jeder Lauf schreibt die **Projektliste samt Pfaden** in die `model.json` —
dieselbe Liste, die der Admin-Bereich zeigt und sortiert. `--from` nimmt sie
von dort und liest in genau dieser Reihenfolge, ohne weitere Argumente. Beim
Exportieren des Katalogs bleiben die Pfade zurück; die Reihenfolge reist mit.

So sind die Beispieldaten entstanden:

```bash
node tools/bpmn2spec.ts ~/dev-globex/projects/globex-savings/src/main/resources/camunda/savings-openSavingsV1.bpmn sample-data/processes/globex-savings-opensavingsv1.json
node tools/openapi2catalog.ts ~/git-temp ~/dev-globex/projects --out sample-data/model.json
node tools/domain2catalog.ts ~/dev-initech/projects ~/dev-globex/projects --out sample-data/model.json
```

Die Ausgabe zeigt, was jedes Projekt beigetragen hat, und was die
Vorrang-Regel verworfen hat:

```
  117  initech-core-banking
  696  globex-core-banking
  …
verworfen: globex.core.banking.domain.client.v1 (13 Typen) — Vorrang hat initech.core.banking.domain.client.v1
```

## Aufbau

| Datei | Zweck |
| --- | --- |
| `src/types.ts` | Datenmodell: `ProcessSpec`, `Step`, `Branch`, `LoopSpec`, `ServiceDef` |
| `src/bpmn.ts` | BPMN → Baum (Post-Dominator, Schleifen, Link-Ereignisse, Fehler-/Nebenpfade) und `mergeSpec` |
| `tools/fixtures/edge-cases.bpmn` | Prüffall: paralleles Gateway, leere Namen, Nebenpfad |
| `src/scala.ts` | Datenmodell → Orchescala-Domain, plus die Prüfungen |
| `src/domainScan.ts` | Scala-Quellen → Domain-Katalog (case class, enum, In/Out) |
| `src/openApi.ts` | OpenAPI → Services, Prozesse, Benutzeraufgaben, Signale |
| `src/siteCatalog.ts` | Doku-Site → Prozesse mit `In`/`Out` |
| `src/serviceTypes.ts` | Verweise auf Katalog-Typen, plus Ableitung aus dem Servicenamen |
| `src/exporters.ts` | die drei Exporte |
| `src/patterns.ts` | Pattern: Pattern-BPMN lesen, einfügen, erkennen, entfernen |
| `src/xmlFormat.ts` | Einrückung beim Schreiben ins BPMN (Mappings, Pattern) |
| `src/components/PatternAdmin.tsx` | Pattern im Admin: Liste, Editor, Datei |
| `src/store.tsx` | Ordner, Laden/Speichern, Konflikte |
| `src/audit.ts`, `src/components/AuditPanel.tsx` | Änderungsprotokoll: Vergleich zweier Stände, Ablage, Verlauf |
| `src/backend.ts`, `src/graph.ts` | lokaler Ordner bzw. SharePoint über Graph |
| `src/platform/studioBackend.ts`, `src/platform/takeOver.ts`, `src/platform/TakeOverDialog.tsx` | der Speicher «Studio» über `/spec/…` und «Ins Studio übernehmen» |
| `src/platform/projectFilter.ts`, `src/platform/GitProjectsAdmin.tsx` | das Projekt als Filter der Listen; die Projekte aus Git im Admin (Schritte 6.8, 6.9) |
| `src/auth.tsx` | Entra-Anmeldung (MSAL) |
| `src/components/BpmnEditor.tsx` | bpmn-js im Editor, Abgleich in beide Richtungen |
| `src/clipboard.ts`, `src/copyPaste.ts`, `src/bpmnClipboard.ts` | Kopieren und Einfügen: Zwischenablage über Tabs, was mitwandert, der Baum von bpmn-js als JSON |
| `src/components/` | Liste, Prozessansicht, Detailspalte, Klassenbauer, Export, Admin |
| `src/pages/runtime/` | der Renderer der Seiten – App-Bundle (`vite.pages.config.ts`) und Vorschau im Designer |
| `src/pages/designer/` | der Designer: Liste, Editor, Eigenschaften, Aktionen; `model.ts` – Ziele, Beispieldaten, Bausteine, Befunde |
| `src/ai/` | der KI-Modus: Schalter über das Studio, Agent mit Claude, Werkzeuge auf Seiten- und Prozess-Entwurf, Chat – siehe [docs/KI-MODUS.md](docs/KI-MODUS.md) |

## Offene Punkte

- **Pattern im Ablauf.** Ein Pattern hängt sich heute an ein Element an
  (Erweiterungen, Boundary-Ereignisse) oder bringt eigene Blöcke mit. Was sich
  **in den Sequenzfluss einfügt** — der Signal-Wurf «stop escalation» nach der
  Aufgabe, der Init-Worker nach dem Start —, fehlt noch; dafür müsste die App
  den Fluss auftrennen und das Layout dahinter verschieben.
- **Pattern aus dem Diagramm übernehmen.** Ein Pattern entsteht im Admin von
  Hand; schneller wäre: ein Element im Prozess wählen und «als Pattern
  speichern» — samt dem, was an ihm hängt.

- **Confluence-Import.** Die bestehende Spezifikation liegt als Confluence-HTML
  vor; ein Importer, der Überschriften, Tabellen und Diagramm-Verweise in
  `description`/`open` je Schritt überträgt, fehlt noch. Damit würde aus einer
  vorhandenen Spez. auf einen Schlag eine App-Spezifikation.
- **DMN.** Entscheidungen stehen inzwischen im Katalog (kind `rule`, aus den
  `Dmn:`-Operationen der OpenAPI) und ein Business-Rule-Task bietet **nur** sie
  zur Auswahl an — die Auflösung läuft über die `camunda:decisionRef`. Was
  weiter fehlt: die Entscheidungstabelle selbst darstellen und exportieren.
- **Schritte aus dem Ablauf heraus anlegen.** Der Weg BPMN → Spezifikation
  läuft, und das Diagramm lässt sich in der App bearbeiten. Was fehlt: aus dem
  Baum heraus einen Schritt anlegen oder löschen — dafür müsste die App einen
  BPMN-Graphen samt Layout erzeugen (Position der Elemente, Verläufe der
  Kanten). Erst damit liesse sich ein Prozess rein in der Spezifikation
  entwerfen.
- **Rückweg Scala → Datenmodell.** Der Domain-Katalog liest die Typen der
  Service-Projekte ein; ein bestehendes `In` eines eigenen Prozesses in den
  Klassenbauer zu übernehmen (mit Feldern, Vorgaben und Einschränkungen) fehlt
  noch — der Scanner erfasst heute Namen und Feldnamen, nicht die vollen
  Typausdrücke.
- **Schritte von Hand ergänzen.** Aktuell entsteht der Ablauf aus der BPMN;
  ein rein fachlicher Entwurf ohne BPMN lässt sich noch nicht bearbeiten.
- **Diagramm.** Eine kleine Übersichtsgrafik (Mermaid) neben dem Baum wäre der
  nächste sinnvolle Schritt.
