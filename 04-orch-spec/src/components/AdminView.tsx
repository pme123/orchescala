// Admin: appearance, catalog, patterns, epics, sign-in, notifications.
//
// The sections, in the order in which they are needed:
//
//  1. **Appearance** — customer and logo for the header.
//  2. **Catalog** — import, export, look up. This is the
//     section that counts in **every** environment; in the banking zone it is the
//     only one. Generating locally from it is optional and collapsed.
//  3. **API catalog** — OpenAPIs of the systems the company calls, to create services from.
//  4. **Patterns** — recurring BPMN building blocks, selectable on the elements.
//  5. **Epics** — brackets over several processes (e.g. a change), to be
//     assigned on the process and filtered in the overview.
//  6. **Sign-in** — Entra ID.
//  7. **Notifications** — Teams message on @-mentions in comments.
//  8. **Projects from Git** — only with a studio that finds its projects there: «Neu lesen».
//
// At the top a status bar: one card per section with its state, a click
// jumps there. So one sees at a glance what is set up.
//
// The master data lives in `config/model.json`, so that in SharePoint only
// admins write there. If it is still in the main folder, a notice shows at the top —
// moving it is done by hand.
//
// No browsing through the whole catalog: the classes of a process are
// in its specification under «Datenmodell». What remains here is the search, for the one
// question that comes up here — is it in there?
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, BookOpen, ChevronLeft, ExternalLink, Flag, GitBranch, Image, KeyRound, Library, MessageSquare, Palette, Puzzle, RefreshCw, Repeat } from 'lucide-react';
import { LEGACY_MODEL_PATH, useStore } from '../store';
import { GUID_RE, setupLink, usePermissions } from '../auth';
import type { CatalogFile } from '../catalogImport';
import BrandingForm from './BrandingForm';
import { appProblem } from '../pages/runtime/validate';
import { draftAfterSave, ThemeEditor } from '../pages/designer/ThemeEditor';
import type { Theme } from '../pages/runtime/spec';
import ApiCatalogAdmin, { apiCatalogState } from './ApiCatalogAdmin';
import { useApiCatalog } from '../apiCatalog/useApiCatalog';
import CatalogBuild from './CatalogBuild';
import { isBefore, localOverrides, stampLabel, withoutLocalProject } from '../catalogMerge';
import { useConfirm } from './Confirm';
import CatalogSearch from './CatalogSearch';
import CatalogTransfer from './CatalogTransfer';
import PatternAdmin, { patternState } from './PatternAdmin';
import EpicAdmin, { epicState } from './EpicAdmin';
import TypeMapperAdmin, { typeMapperState } from './TypeMapperAdmin';
import { AdminSection, FieldLabel, SaveRow, StateChip, Switch, flashOf, useFlash, type AdminTone } from './adminUi';
import { KindChip, catalogCounts } from './CatalogSearch';
import type { Model, TeamsNotifySettings } from '../types';
import { DEFAULT_TEAMS_DELAY_MINUTES, DEFAULT_TEAMS_TEMPLATE } from '../teams';
import { cls } from '../ui';
import GitProjectsAdmin, { gitProjectsState } from '../platform/GitProjectsAdmin';
import { usePlatformConfig } from '../platform/usePlatform';

interface Zustand { tone: AdminTone; label: string; detail?: string }

/** The state per section — the same source for the status bar and the card header. */
function zustaende(model: Model, generated: CatalogFile | null): Record<'branding' | 'catalog' | 'patterns' | 'epics' | 'typeMappers' | 'auth' | 'teams', Zustand> {
  const services = (model.services ?? []).length, types = (model.domainTypes ?? []).length;
  const gen = generated ? (generated.services ?? []).length + (generated.domainTypes ?? []).length : 0;
  const auth = model.auth;
  const authOk = !!auth?.enabled && GUID_RE.test(auth.tenantId.trim()) && GUID_RE.test(auth.clientId.trim());
  const teams = model.notifications?.teams;
  return {
    branding: model.company
      ? { tone: 'ok', label: model.company, detail: model.logo ? 'Name und Logo gesetzt' : 'Name gesetzt, kein Logo' }
      : { tone: 'warn', label: 'nicht eingerichtet', detail: 'Die Kopfzeile heisst «Orch Spec»' },
    catalog: generated
      ? { tone: 'ok', label: 'mitgeliefert', detail: `${(generated.services ?? []).length} Services · ${(generated.domainTypes ?? []).length} Typen` }
      : services + types > 0
        ? { tone: 'ok', label: `${services} Services · ${types} Typen`, detail: 'importiert oder lokal erzeugt' }
        : { tone: 'warn', label: 'leer', detail: gen ? '' : 'Katalog importieren oder lokal erzeugen' },
    patterns: patternState(model),
    epics: epicState(model),
    typeMappers: typeMapperState(model),
    auth: !auth?.enabled
      ? { tone: 'off', label: 'aus', detail: 'ohne Anmeldung, jeder darf alles' }
      : authOk
        ? { tone: 'ok', label: 'aktiv', detail: 'Microsoft Entra ID' }
        : { tone: 'error', label: 'IDs fehlen', detail: 'Tenant- oder Client-ID ist keine GUID' },
    teams: !teams?.enabled
      ? { tone: 'off', label: 'aus', detail: 'keine Teams-Nachricht bei Erwähnungen' }
      : authOk
        ? { tone: 'ok', label: 'aktiv', detail: `nach ${teams.delayMinutes ?? DEFAULT_TEAMS_DELAY_MINUTES} Minuten` }
        : { tone: 'warn', label: 'aktiv, ohne Anmeldung', detail: 'Senden braucht die Anmeldung (Entra ID)' },
  };
}

export default function AdminView({ onBack }: { onBack: () => void }) {
  const { isDark, model, saveModel, storage, specs, pages, generatedCatalog, modelPath } = useStore();
  const c = cls(isDark);
  const apiCatalog = useApiCatalog();
  const platform = usePlatformConfig();
  const gitProjects = gitProjectsState(platform);

  if (!model) return null;
  const z = zustaende(model, generatedCatalog);
  const bereiche = [
    { id: 'branding', icon: <Image size={13} />, title: 'Auftritt', z: z.branding },
    { id: 'catalog', icon: <BookOpen size={13} />, title: 'Katalog', z: z.catalog },
    { id: 'api-catalog', icon: <Library size={13} />, title: 'API-Katalog', z: apiCatalogState(apiCatalog) },
    { id: 'patterns', icon: <Puzzle size={13} />, title: 'Pattern', z: z.patterns },
    { id: 'epics', icon: <Flag size={13} />, title: 'Epics', z: z.epics },
    { id: 'type-mappers', icon: <Repeat size={13} />, title: 'Typ-Mapper', z: z.typeMappers },
    { id: 'auth', icon: <KeyRound size={13} />, title: 'Anmeldung', z: z.auth },
    { id: 'teams', icon: <MessageSquare size={13} />, title: 'Teams', z: z.teams },
    ...(gitProjects ? [{ id: 'git-projects', icon: <GitBranch size={13} />, title: 'Projekte aus Git', z: gitProjects }] : []),
  ];
  const springe = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="max-w-5xl mx-auto px-6 py-6 space-y-5">
      <div>
        <button onClick={onBack} className={`flex items-center gap-1 text-[11px] ${c.muted} hover:underline`}>
          <ChevronLeft size={12} /> Prozesse
        </button>
        <h1 className={`text-base font-semibold mt-1 ${c.text}`}>Administration</h1>
        <p className={`text-[11px] ${c.muted}`}>Einstellungen für alle, gespeichert in <span className="font-mono">{modelPath}</span> des Ordners.</p>
      </div>

      <ModelLocation isDark={isDark} />

      {/* Status bar: one card per section, a click jumps there */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {bereiche.map(b => (
          <button key={b.id} onClick={() => springe(b.id)} title={[b.z.label, b.z.detail].filter(Boolean).join(' — ')}
            className={`min-w-0 text-left rounded-lg border px-3 py-2 space-y-1 transition-colors ${c.border2} ${c.hover}`}>
            <span className={`flex items-center gap-1.5 text-[11px] font-semibold ${c.text}`}>
              <span className={c.muted2}>{b.icon}</span>{b.title}
            </span>
            <span className="block"><StateChip tone={b.z.tone} label={b.z.label} isDark={isDark} /></span>
            {b.z.detail && <span className={`block text-[10px] truncate ${c.muted}`}>{b.z.detail}</span>}
          </button>
        ))}
      </div>

      <AdminSection id="branding" icon={<Image size={13} />} title="Auftritt" isDark={isDark}
        state={<StateChip tone={z.branding.tone} label={z.branding.label} isDark={isDark} />}
        hint="Name und Logo stehen links in der Kopfzeile."
        more="Ohne Namen heisst die App dort schlicht «Orch Spec». Das Logo liegt als Data-URI in der model.json — eine zweite Datei im geteilten Ordner wäre umständlicher, eine Adresse von aussen gäbe es in der Bankenzone nicht. Deshalb muss es klein bleiben (bis 200 KB).">
        <BrandingForm model={model} isDark={isDark} onSave={saveModel} />
      </AdminSection>

      <AdminSection id="app-theme" icon={<Palette size={13} />} title="Theme der App" isDark={isDark}
        state={<AppThemeState isDark={isDark} />}
        hint="Farben, Schrift, Ecken und Logo der Seiten - z.B. aus der Website der Bank importiert."
        more="Gilt für die Seiten der App (pages/app.json, theme) - in der App und in der Vorschau des Designers. Eine Theme-Datei macht der Skill orch-theme-from-site aus der Website der Bank; importieren, prüfen, speichern. Das Logo liegt als data:-URI im Theme (bis 200 KB), die Schrift ist ein Stapel von Systemschriften - in der Bankenzone gibt es keine Adresse von aussen.">
        <AppThemeForm isDark={isDark} />
      </AdminSection>

      <AdminSection id="catalog" icon={<BookOpen size={13} />} title="Katalog" isDark={isDark}
        state={<StateChip tone={z.catalog.tone} label={z.catalog.label} isDark={isDark} title={z.catalog.detail} />}
        hint="Services und Domain-Typen, an denen sich die Spezifikationen messen — importieren, exportieren, nachschlagen."
        more={generatedCatalog
          ? <>Der Katalog kommt mit der App: <span className="font-semibold">catalog.generated.json</span>{' '}
              ({(generatedCatalog.services ?? []).length} Services · {(generatedCatalog.domainTypes ?? []).length} Typen,
              bei jedem Release neu erzeugt) — der ausgelieferte Stand der Projekte, nie in die model.json
              geschrieben. Was du unten lokal aufbaust (Projekt-Ordner, OpenAPI), überschreibt ihn für diese
              Projekte; was überschrieben ist, steht unter «Lokal überschreibt». Altbestand aus früheren
              Importen bleibt dahinter.</>
          : <>Der Weg dorthin, wo die Quellen nicht liegen: draussen exportieren, hier importieren. Der Import
              ersetzt den Katalog — er ergänzt ihn nicht, sonst blieben Einträge stehen, die es längst nicht
              mehr gibt. Wo die Quellen liegen, lässt er sich lokal erzeugen (unten, zugeklappt).</>}>
        <CatalogState model={model} generated={generatedCatalog} isDark={isDark} />
        <CatalogOverrides model={model} generated={generatedCatalog} isDark={isDark} onSave={saveModel} />
        <CatalogTransfer model={model} specs={specs.map(s => s.data)} isDark={isDark} canEdit onSave={saveModel} />
        <CatalogBuild model={model} isDark={isDark} canEdit onSave={saveModel} generated={!!generatedCatalog} />
        <CatalogSearch model={model} isDark={isDark} />
      </AdminSection>

      <ApiCatalogAdmin catalog={apiCatalog} model={model} isDark={isDark} />

      <PatternAdmin model={model} isDark={isDark} onSave={saveModel}
        state={<StateChip tone={z.patterns.tone} label={z.patterns.label} isDark={isDark} title={z.patterns.detail} />} />

      <EpicAdmin model={model} specs={specs.map(s => s.data)} pages={pages.map(p => p.data.spec ?? {})} isDark={isDark} onSave={saveModel}
        state={<StateChip tone={z.epics.tone} label={z.epics.label} isDark={isDark} title={z.epics.detail} />} />

      <TypeMapperAdmin model={model} isDark={isDark} onSave={saveModel}
        state={<StateChip tone={z.typeMappers.tone} label={z.typeMappers.label} isDark={isDark} title={z.typeMappers.detail} />} />

      <AuthSettingsForm model={model} isDark={isDark} onSave={saveModel} folderUrl={storage?.webUrl}
        state={<StateChip tone={z.auth.tone} label={z.auth.label} isDark={isDark} title={z.auth.detail} />} />

      <TeamsSettingsForm model={model} isDark={isDark} onSave={saveModel}
        state={<StateChip tone={z.teams.tone} label={z.teams.label} isDark={isDark} title={z.teams.detail} />} />

      <GitProjectsAdmin config={platform} isDark={isDark} />
    </div>
  );
}

/** the model.json part of the merged model - what is built locally or imported */
const ownPart = (m: Model): Model => ({
  ...m,
  services: m.services.filter(s => !s.generated),
  domainTypes: m.domainTypes?.filter(t => !t.generated),
  domainDefaults: m.domainDefaults?.filter(d => !d.generated),
  domainMappers: m.domainMappers?.filter(d => !d.generated),
});

const when = stampLabel;

/**
 * What the local build overrides of the delivered catalog, per project - so an old local state
 * does not hide a newer delivery unnoticed. «zurück zur Auslieferung» takes the project's local
 * entries out of the model.json and the project out of the local list.
 */
function CatalogOverrides({ model, generated, isDark, onSave }: {
  model: Model; generated: CatalogFile | null; isDark: boolean;
  onSave: (m: Model) => Promise<{ ok: true } | { ok: false; message: string }>;
}) {
  const c = cls(isDark);
  const confirm = useConfirm();
  const [msg, setMsg] = useState('');
  // the model as it is after the confirm - a rebuild or an edit while it was open is not lost
  const latest = useRef(model);
  useEffect(() => { latest.current = model; }, [model]);
  const own = ownPart(model);
  const rows = localOverrides(own, generated);
  if (!rows.length && !msg) return null;
  const back = async (project: string) => {
    setMsg('');
    if (!await confirm({
      title: `«${project}» zurück zur Auslieferung?`,
      text: 'Die lokal aufgebauten Services und Typen des Projekts gehen aus der model.json, mit den Beispielwerten der Packages, die nur dieses Projekt hat – und das Projekt aus der Liste «Projekt-Ordner». Danach gilt wieder der mitgelieferte Katalog.',
      confirmLabel: 'Zurück zur Auslieferung',
    })) return;
    const res = await onSave(withoutLocalProject(ownPart(latest.current), project));
    setMsg(res.ok ? `«${project}»: wieder der mitgelieferte Stand.` : res.message);
  };
  return (
    <div className={`rounded border px-3 py-2 space-y-1 ${c.border2}`}>
      <div className={`text-[10px] uppercase tracking-wider ${c.text}`}>Lokal überschreibt</div>
      {rows.map(r => (
        <div key={r.project} className="flex items-center gap-2 flex-wrap text-[11px]">
          <span className={`font-mono ${c.text}`}>{r.project}</span>
          <span className={c.muted}>
            {[r.services ? `${r.services} Service${r.services === 1 ? '' : 's'}` : '', r.types ? `${r.types} Typ${r.types === 1 ? '' : 'en'}` : ''].filter(Boolean).join(', ')}
            {' · '}lokal {when(r.localAt, r.deliveredAt)}, Auslieferung {when(r.deliveredAt, r.localAt)}
          </span>
          {isBefore(r.localAt, r.deliveredAt) && (
            <span className="text-[10px] text-amber-600 flex items-center gap-1"><AlertTriangle size={10} /> die Auslieferung ist neuer</span>
          )}
          <button onClick={() => void back(r.project)} title="Die lokalen Einträge des Projekts entfernen — dann gilt wieder der mitgelieferte Katalog"
            className={`ml-auto text-[10px] px-2 py-0.5 rounded border ${c.btn}`}>zurück zur Auslieferung</button>
        </div>
      ))}
      {msg && <p className={`text-[10px] ${c.muted}`}>{msg}</p>}
    </div>
  );
}

/**
 * Status row of the catalog: where it comes from and what is in it, one
 * chip per kind in the colours of the data model — the same as in the search hits.
 */
function CatalogState({ model, generated, isDark }: { model: Model; generated: CatalogFile | null; isDark: boolean }) {
  const c = cls(isDark);
  const counts = catalogCounts(model);
  const total = (model.services ?? []).length + (model.domainTypes ?? []).length;
  const alt = generated
    ? (model.services ?? []).filter(s => !s.generated).length + (model.domainTypes ?? []).filter(t => !t.generated).length
    : 0;
  return (
    <div className={`flex items-center gap-2 flex-wrap rounded border px-3 py-2 ${c.border2}`}>
      <span className={`text-[10px] uppercase tracking-wider ${c.text}`}>Quelle</span>
      <StateChip isDark={isDark} tone={generated ? 'ok' : total ? 'ok' : 'warn'}
        label={generated ? 'mitgeliefert' : total ? 'importiert / lokal erzeugt' : 'leer'}
        title={generated ? 'catalog.generated.json — Teil des App-Builds, bei jedem Release neu' : undefined} />
      {generated && <span className={`text-[10px] font-mono ${c.muted}`}>catalog.generated.json</span>}
      {generated && alt > 0 && <span className={`text-[10px] ${c.muted}`}>· dazu {alt} aus der model.json</span>}
      <span className={`ml-auto flex items-center gap-1 flex-wrap ${c.muted}`}>
        {counts.map(([kind, n]) => <KindChip key={kind} kind={kind} isDark={isDark} count={n} />)}
        {!total && <span className="text-[10px]">nichts drin</span>}
      </span>
    </div>
  );
}

// Teams notification on @-mentions and replies in comments —
// the same mechanism as in arch-review (see useTeamsNotify).
/**
 * Where the master data lives if it is not `config/model.json` — there
 * only admins get write permission in SharePoint (docs/SHAREPOINT-SETUP.md,
 * part 3b). If it is still in the main folder or an old copy sits next to it,
 * a notice shows here; moving is done by hand (that way SharePoint keeps
 * the version history).
 */
function ModelLocation({ isDark }: { isDark: boolean }) {
  const { modelPath, legacyModelLeftover, storage } = useStore();
  const c = cls(isDark);
  const alt = modelPath === LEGACY_MODEL_PATH;
  if (!alt && !legacyModelLeftover) return null;
  const sp = storage?.kind === 'sharepoint';
  const mono = (t: string) => <span className="font-mono">{t}</span>;
  return (
    <div className={`flex items-start gap-2 rounded-lg border p-3 text-[11px] ${isDark ? 'border-amber-500/40 bg-amber-500/10 text-amber-200' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
      <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 space-y-1.5">
        <p className="leading-relaxed">
          {alt
            ? <>Die Stammdaten liegen noch im Hauptordner ({mono('model.json')}). Von Hand in den Unterordner{' '}
                {mono('config/')} verschieben{sp
                  ? <> — dort lassen sich in SharePoint eigene Rechte vergeben: nur Admins schreiben, alle anderen lesen
                      (Anleitung SharePoint-Setup, Teil 3b). Verschieben statt kopieren, so bleibt der Versionsverlauf.</>
                  : <> — das ist die Standard-Ablage; wird der Ordner später über SharePoint geteilt, bekommt {mono('config/')} dort eigene Rechte.</>}
                {' '}Danach die Seite neu laden.</>
            : <>Neben {mono('config/model.json')} liegt noch eine alte {mono('model.json')} im Hauptordner. Es gilt die in{' '}
                {mono('config/')} — die alte von Hand löschen, sonst ist unklar, welche zählt.</>}
        </p>
        <div className="flex items-center gap-2 flex-wrap">
          {sp && storage?.webUrl && (
            <a href={storage.webUrl} target="_blank" rel="noopener noreferrer"
              className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded border ${c.btn}`}>
              <ExternalLink size={11} /> Ordner in SharePoint öffnen
            </a>
          )}
          <button onClick={() => window.location.reload()}
            className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded border ${c.btn}`}>
            <RefreshCw size={11} /> Seite neu laden
          </button>
        </div>
      </div>
    </div>
  );
}

const PLATZHALTER: Array<[string, string]> = [
  ['{{empfaenger}}', 'die erwähnte Person, als @-Mention'],
  ['{{von}}', 'wer kommentiert hat'],
  ['{{prozess}}', 'Titel des Prozesses'],
  ['{{anzahl}}', 'Anzahl Kommentare in dieser Nachricht'],
  ['{{kommentare}}', 'Block je Kommentar: Stelle, Text, «Kommentar öffnen»-Link'],
  ['{{link}}', 'Link auf den Prozess'],
];

function TeamsSettingsForm({ model, isDark, onSave, state }: {
  model: Model; isDark: boolean; state: React.ReactNode;
  onSave: (m: Model) => Promise<{ ok: true } | { ok: false; message: string }>;
}) {
  const c = cls(isDark);
  const gespeichert = model.notifications?.teams ?? { enabled: false };
  const [draft, setDraft] = useState<TeamsNotifySettings>(gespeichert);
  const [flash, setFlash] = useFlash();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const update = (patch: Partial<TeamsNotifySettings>) => { setDraft(d => ({ ...d, ...patch })); setFlash(null); };

  const speichern = async (next: TeamsNotifySettings) => {
    setFlash(flashOf(await onSave({ ...model, notifications: { ...(model.notifications ?? {}), teams: next } })));
  };
  // The switch in the header saves immediately — with what is in the draft
  const schalten = (on: boolean) => { const next = { ...draft, enabled: on }; setDraft(next); void speichern(next); };

  /** Insert a placeholder at the cursor position — without a template, first take over the default */
  const einfuegen = (ph: string) => {
    const el = areaRef.current;
    const text = draft.template ?? DEFAULT_TEAMS_TEMPLATE;
    const start = el?.selectionStart ?? text.length, end = el?.selectionEnd ?? text.length;
    const next = draft.template == null ? `${text}${text.endsWith('\n') ? '' : '\n'}${ph}` : `${text.slice(0, start)}${ph}${text.slice(end)}`;
    update({ template: next });
    const pos = draft.template == null ? next.length : start + ph.length;
    window.setTimeout(() => { el?.focus(); el?.setSelectionRange(pos, pos); }, 0);
  };

  return (
    <AdminSection id="teams" icon={<MessageSquare size={13} />} title="Benachrichtigungen (Teams)" isDark={isDark}
      state={state}
      action={<Switch on={draft.enabled === true} onChange={schalten} isDark={isDark} />}
      hint="Wer in einem Kommentar per «@» erwähnt wird oder eine Antwort bekommt, erhält eine Teams-Chat-Nachricht."
      more={<>Gesendet wird von der kommentierenden Person selbst (Microsoft Graph, 1:1-Chat, mit @-Mention und
        Link auf den Kommentar), nach der Wartezeit, gesammelt je Empfänger/in, jede Erwähnung nur einmal.
        Braucht in der App-Registrierung die delegierten Berechtigungen <span className="font-mono">Chat.Create</span>,{' '}
        <span className="font-mono">ChatMessage.Send</span> und <span className="font-mono">User.ReadBasic.All</span>;
        jede Person stimmt beim ersten Mal selbst zu.</>}>
      <div className="space-y-3">
        <div>
          <FieldLabel isDark={isDark} hint="nach dem letzten Kommentar — so werden mehrere Erwähnungen zu einer Nachricht">Wartezeit</FieldLabel>
          <div className="relative w-28">
            <input type="number" min={0} max={120} value={draft.delayMinutes ?? DEFAULT_TEAMS_DELAY_MINUTES}
              onChange={e => update({ delayMinutes: Math.max(0, Number(e.target.value) || 0) })}
              className={`w-full text-[11px] pl-2 pr-10 py-1.5 rounded border outline-none ${c.input}`} />
            <span className={`absolute right-2 top-1/2 -translate-y-1/2 text-[10px] pointer-events-none ${c.muted}`}>Min.</span>
          </div>
        </div>
        <div>
          <FieldLabel isDark={isDark} hint={draft.template == null ? 'leer = Standard' : undefined}>Vorlage Nachricht</FieldLabel>
          <textarea ref={areaRef} value={draft.template ?? ''} rows={5}
            onChange={e => update({ template: e.target.value || undefined })}
            placeholder={`Leer = Standard:\n${DEFAULT_TEAMS_TEMPLATE}`}
            className={`w-full text-[11px] px-2 py-1.5 rounded border outline-none resize-y font-mono ${c.input}`} />
          {/* Placeholders as chips — a click inserts at the cursor position */}
          <div className="flex items-center gap-1 flex-wrap mt-1.5">
            <span className={`text-[10px] ${c.muted}`}>Platzhalter:</span>
            {PLATZHALTER.map(([ph, was]) => (
              <button key={ph} type="button" onClick={() => einfuegen(ph)} title={`${was} — Klick fügt es an der Cursorposition ein`}
                className={`text-[10px] font-mono px-1.5 py-0.5 rounded border transition-colors ${
                  isDark ? 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20' : 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'}`}>
                {ph}
              </button>
            ))}
          </div>
        </div>
        <SaveRow onSave={() => void speichern(draft)} flash={flash} isDark={isDark}>
          {draft.template != null && (
            <button type="button" onClick={() => update({ template: undefined })} className={`text-[10px] ${c.muted} hover:underline`}>
              Standard-Vorlage verwenden
            </button>
          )}
        </SaveRow>
      </div>
    </AdminSection>
  );
}

function AuthSettingsForm({ model, isDark, onSave, folderUrl, state }: {
  model: Model; isDark: boolean; folderUrl?: string; state: React.ReactNode;
  onSave: (m: Model) => Promise<{ ok: true } | { ok: false; message: string }>;
}) {
  const c = cls(isDark);
  const a = model.auth ?? { enabled: false, tenantId: '', clientId: '' };
  const [draft, setDraft] = useState(a);
  const [flash, setFlash] = useFlash();
  const [copied, setCopied] = useState(false);
  const guidOk = (v: string) => GUID_RE.test(v.trim());
  const valid = guidOk(draft.tenantId) && guidOk(draft.clientId);
  const set = (patch: Partial<typeof draft>) => { setDraft(d => ({ ...d, ...patch })); setFlash(null); };

  const speichern = async (next: typeof draft) => { setFlash(flashOf(await onSave({ ...model, auth: next }))); };
  const schalten = (on: boolean) => { const next = { ...draft, enabled: on }; setDraft(next); void speichern(next); };

  const guidField = (k: 'tenantId' | 'clientId', label: string) => {
    const v = draft[k];
    const bad = v.trim() !== '' && !guidOk(v);
    const leer = v.trim() === '' && draft.enabled;
    return (
      <div key={k}>
        <FieldLabel isDark={isDark}>{label}</FieldLabel>
        <input value={v} onChange={e => set({ [k]: e.target.value })}
          placeholder="00000000-0000-0000-0000-000000000000" spellCheck={false}
          className={`w-full text-[11px] px-2 py-1.5 rounded border outline-none font-mono ${c.input} ${
            bad || leer ? (isDark ? 'border-rose-500/60 focus:border-rose-400' : 'border-rose-400 focus:border-rose-500') : ''}`} />
        {bad && <p className={`text-[10px] mt-1 ${isDark ? 'text-rose-300' : 'text-rose-700'}`}>Keine GUID — erwartet werden 8-4-4-4-12 Hexziffern, wie im Azure-Portal unter «Übersicht».</p>}
        {leer && <p className={`text-[10px] mt-1 ${isDark ? 'text-rose-300' : 'text-rose-700'}`}>Fehlt — mit aktiver Anmeldung kommt sonst niemand hinein.</p>}
      </div>
    );
  };

  return (
    <AdminSection id="auth" icon={<KeyRound size={13} />} title="Anmeldung" isDark={isDark}
      state={state}
      action={<Switch on={draft.enabled} onChange={schalten} isDark={isDark} />}
      hint="Anmeldung über Microsoft Entra ID — Tenant- und Client-ID der App-Registrierung."
      more="Beides sind öffentliche Werte, keine Geheimnisse. Mit «an» braucht auch der lokale Ordner eine Anmeldung; für SharePoint ist sie immer nötig. Die drei Rollen sind App-Rollen der Registrierung: wer keine hat, sieht nichts.">
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {guidField('tenantId', 'Verzeichnis-ID (Tenant)')}
          {guidField('clientId', 'Anwendungs-ID (Client)')}
        </div>
        <div>
          <FieldLabel isDark={isDark} hint="App-Rollen der Registrierung — Wert (value) der Rolle">Rollen</FieldLabel>
          <div className="grid grid-cols-3 gap-2">
            {([['adminRole', 'Admin', 'z. B. OrchSpec.Admin'], ['reviewerRole', 'Bearbeiten', 'z. B. OrchSpec.Reviewer'], ['viewerRole', 'Lesen', 'z. B. OrchSpec.Viewer']] as const).map(([k, label, ph]) => (
              <div key={k}>
                <span className={`block text-[10px] mb-1 ${c.muted}`}>{label}</span>
                <input value={draft[k] ?? ''} onChange={e => set({ [k]: e.target.value })} placeholder={ph} spellCheck={false}
                  className={`w-full text-[11px] px-2 py-1.5 rounded border outline-none font-mono ${c.input}`} />
              </div>
            ))}
          </div>
        </div>
        <SaveRow onSave={() => void speichern(draft)} flash={flash} isDark={isDark}>
          {valid && (
            <button
              onClick={() => {
                void navigator.clipboard.writeText(setupLink(draft.tenantId.trim(), draft.clientId.trim(), folderUrl));
                setCopied(true); window.setTimeout(() => setCopied(false), 2000);
              }}
              title="Link für die Benutzer: richtet Anmeldung und Ordner in einem Schritt ein"
              className={`flex items-center gap-1.5 text-[11px] px-3 py-1.5 rounded border ${c.btn}`}>
              <KeyRound size={12} /> {copied ? 'Kopiert' : 'Einrichtungs-Link kopieren'}
            </button>
          )}
        </SaveRow>
      </div>
    </AdminSection>
  );
}

/** The state of the app's theme - for the section header. */
function AppThemeState({ isDark }: { isDark: boolean }) {
  const { pagesApp } = useStore();
  const t = pagesApp?.data.theme;
  return <StateChip tone={t ? 'ok' : 'off'} label={t ? 'eigenes Theme' : 'z9nai-Stil'} isDark={isDark} />;
}

/** Edit and save the app's theme - in pages/app.json, next to title, start page and texts. */
function AppThemeForm({ isDark }: { isDark: boolean }) {
  const { pagesApp, savePagesApp, pages } = useStore();
  const perm = usePermissions();
  // the theme is part of the app of the pages - locked with the project its pages belong to
  const canEdit = perm.canEdit && !pages.some((p) => perm.lockedFor(p.data.spec?.project));
  const c = cls(isDark);
  // only a change creates a draft - until then the theme as it is loaded (also later): a
  // pages/app.json that arrives after opening is thus not replaced by «kein Theme» on save
  const [draft, setDraft] = useState<{ theme: Theme | undefined } | null>(null);
  const theme = draft ? draft.theme : pagesApp?.data.theme;
  const [msg, setMsg] = useState<string | null>(null);
  const changed = draft !== null && JSON.stringify(draft.theme ?? null) !== JSON.stringify(pagesApp?.data.theme ?? null);
  return (
    <div className="space-y-3">
      <ThemeEditor isDark={isDark} theme={theme} onChange={(t) => { setDraft({ theme: t }); setMsg(null); }} canEdit={canEdit} />
      {canEdit && (
        <div className="flex items-center gap-2">
          <button type="button" disabled={!changed}
            onClick={async () => {
              const app = { ...(pagesApp?.data ?? {}), theme };
              // the same check as on loading and building - otherwise the file could no longer be opened afterwards
              const problem = appProblem(app);
              if (problem) return setMsg(`So nicht speicherbar: ${problem}`);
              // savePagesApp answers with a status - if it still throws (an error of the storage), we say so
              const r = await savePagesApp(app, pagesApp?.version ?? null)
                .catch((e: unknown) => ({ status: 'error' as const, message: e instanceof Error ? e.message : String(e) }));
              // what is saved is what applied at the click - a change since then stays a draft
              // without a loaded pages/app.json (version null) saving only creates it anew - one that
              // exists it does not overwrite («Die Datei gibt es schon»)
              if (r.status === 'saved') setDraft((d) => draftAfterSave(d, theme));
              setMsg(r.status === 'saved' ? 'gespeichert' : r.status === 'conflict' ? 'pages/app.json wurde inzwischen geändert - neu laden.' : r.message);
            }}
            className={`text-[11px] px-3 py-1.5 rounded border border-transparent disabled:opacity-40 ${c.btnPrimary}`}>
            Speichern
          </button>
          {msg && <span className={`text-[10px] ${msg === 'gespeichert' ? 'text-emerald-600' : 'text-rose-500'}`}>{msg}</span>}
        </div>
      )}
    </div>
  );
}
