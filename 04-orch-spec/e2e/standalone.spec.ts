// orch-spec works without a server (E28): every later step of the studio in TypeScript must keep
// this green. The built app, served statically, opens a local folder (the browser's own file
// system, OPFS - the same LocalBackend as a folder on disk), shows a process and creates a page.
// Without a studio there is no AI and no request to the studio besides its three questions whether one is
// there: `GET /ai/config`, `GET /auth/me` and `GET /platform/config`.
//
// The cross-check fakes the studio's answer: then the AI shows - so «no AI» above is not just a
// selector that never matches.
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const FOLDER = path.resolve(import.meta.dirname, '../tests/fixtures/spec-folder');
const folderFiles = ['config/model.json', 'processes/order.json', 'processes/order.bpmn'];

/** What orch-spec shows of the AI - the header, the process view, the page designer. */
const AI = {
  header: 'button[title^="KI-Modus an"]',
  process: 'button[title^="Claude – den Ablauf"]',
  page: 'button[title^="Claude - die Seite"]',
};

type Watch = { errors: string[]; studio: string[] };

/** Uncaught errors and console errors of the page, and every request to the studio's paths. A
  * missing studio answers 404 on /ai/config - the browser logs that, it is no error of orch-spec. */
function watch(page: Page): Watch {
  const w: Watch = { errors: [], studio: [] };
  page.on('pageerror', (e) => w.errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (m.text().startsWith('Failed to load resource') && /\/((ai|platform)\/config|auth\/me)$/.test(m.location().url)) return;
    // a file the spec of the studio does not have (404) - an answer like any other, the browser logs it
    if (m.text().startsWith('Failed to load resource') && /\/spec\/file\?/.test(m.location().url)) return;
    w.errors.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/ai/') || p.startsWith('/spec/') || p.startsWith('/worker/') || p.startsWith('/platform/') || p.startsWith('/auth/')) w.studio.push(`${r.method()} ${p}`);
  });
  return w;
}

/** The fixture folder into the browser's file system, then orch-spec opens it as its folder. */
async function openFolder(page: Page, edit: (files: Record<string, string>) => Record<string, string> = (f) => f, query = '') {
  const files = edit(Object.fromEntries(folderFiles.map((f) => [f, fs.readFileSync(path.join(FOLDER, f), 'utf8')])));
  await page.goto(`/?opfs${query}`);
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    for (const [file, text] of Object.entries(files)) {
      const parts = file.split('/');
      let dir = root;
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    }
  }, files);
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();
}

// the step in the list of the flow - not its label in the BPMN diagram (an SVG <tspan>): which of
// the two comes first depends on when the diagram is drawn, and in the diagram bpmn-js' hit
// area takes the click
const approveOrderStep = (page: Page) =>
  page.getByText('approve order').and(page.locator('span')).first();

async function openProcess(page: Page) {
  await page.getByText('acme-demo-orderV1').click();
  await expect(approveOrderStep(page)).toBeVisible();
}

async function createPage(page: Page) {
  await page.getByRole('button', { name: 'Seiten', exact: true }).click();
  await page.getByRole('button', { name: 'Neu', exact: true }).click();
  await page.getByPlaceholder('Termin buchen').fill('Termin buchen');
  await page.getByPlaceholder('appointments/book').fill('termin');
  await page.getByRole('button', { name: 'Anlegen' }).click();
}

/** The files in pages/ of the browser's file system - what orch-spec saved. */
const savedPages = (page: Page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    try {
      for await (const [name] of (await root.getDirectoryHandle('pages')).entries()) names.push(name);
    } catch { /* no pages/ yet */ }
    return names;
  });

/** The fixture with «check order» as a DMN decision of the process instead of a worker. */
function withDecision(files: Record<string, string>): Record<string, string> {
  const spec = JSON.parse(files['processes/order.json']);
  spec.interactions = spec.interactions.map((i: { id: string }) => (i.id === 'ia-check' ? { ...i, kind: 'decision' } : i));
  spec.steps = spec.steps.map((s: { id: string; topic?: string }) => {
    if (s.id !== 'CheckOrderTask') return s;
    const { topic: _, ...rest } = s;
    return { ...rest, kind: 'rule' };
  });
  const bpmn = files['processes/order.bpmn']
    .replace(/<bpmn:serviceTask id="CheckOrderTask"[^>]*>/,
      '<bpmn:businessRuleTask id="CheckOrderTask" name="check order" camunda:decisionRef="acme-demo-orderV1-checkOrder" camunda:mapDecisionResult="singleEntry">')
    .replace('</bpmn:serviceTask>', '</bpmn:businessRuleTask>');
  // a changed fixture fails here, not later as a timeout in the UI
  if (!bpmn.includes('<bpmn:businessRuleTask id="CheckOrderTask"') || bpmn.includes('<bpmn:serviceTask id="CheckOrderTask"'))
    throw new Error('withDecision: the fixture has no service task CheckOrderTask to turn into a decision');
  if (!spec.interactions.some((i: { kind: string }) => i.kind === 'decision'))
    throw new Error('withDecision: the fixture has no interaction ia-check');
  return { ...files, 'processes/order.json': JSON.stringify(spec), 'processes/order.bpmn': bpmn };
}

test('without a studio: folder, process and page work, no AI', async ({ page }) => {
  const w = watch(page);
  const config = page.waitForResponse('**/ai/config');
  await openFolder(page);
  // the checks for «no AI» below come after orch-spec read the answer - a static server has no studio
  expect((await config).status()).toBe(404);

  await openProcess(page);
  await expect(page.locator(AI.process)).toHaveCount(0);

  await createPage(page);
  await expect.poll(() => savedPages(page)).toContain('termin.json');
  await expect(page.locator(AI.page)).toHaveCount(0);

  await expect(page.locator(AI.header)).toHaveCount(0);
  expect(w.errors).toEqual([]);
  // asked once whether there is a studio, and once whether it has runs - nothing else went to it; no
  // button of a run
  await expect(page.getByRole('button', { name: 'Auf Testumgebung' })).toHaveCount(0);
  expect(w.studio).toEqual(['GET /ai/config', 'GET /auth/me', 'GET /platform/config']);
});

test('a studio that does not answer does not hold orch-spec up', async ({ page }) => {
  // /ai/config never answers - the folder opens and the process shows while it is still pending.
  // An orch-spec that waits for the studio never gets there and fails on the test's timeout.
  const w = watch(page);
  await page.route('**/ai/config', () => { /* left pending */ });
  const asked = page.waitForRequest('**/ai/config');
  await openFolder(page);
  await asked;
  await openProcess(page);
  await expect(page.locator(AI.process)).toHaveCount(0);
  await expect(page.locator(AI.header)).toHaveCount(0);
  expect(w.errors).toEqual([]);
});

test('cross-check: with a studio the AI shows', async ({ page }) => {
  await page.route('**/ai/config', (route) => route.fulfill({
    json: {
      enabled: true, provider: 'anthropic', model: 'claude-opus-5-5',
      tasks: ['uiCreator', 'processCreator'],
      skills: { uiCreator: { name: 'uiCreator-anthropic', version: 1 }, processCreator: { name: 'processCreator-anthropic', version: 2 } },
    },
  }));
  await openFolder(page);
  await expect(page.locator(AI.header)).toBeVisible();

  await openProcess(page);
  await expect(page.locator(AI.process)).toBeVisible();

  await createPage(page);
  await expect(page.locator(AI.page)).toBeVisible();
});

test('while Claude works on a draft, the process stays as it is - editing again after it', async ({ page }) => {
  await page.route('**/ai/config', (route) => route.fulfill({
    json: { enabled: true, provider: 'anthropic', model: 'claude-opus-5-5', tasks: ['processCreator'], skills: { processCreator: { name: 'processCreator-anthropic', version: 2 } } },
  }));
  // Claude does not answer: the turn runs until it is stopped
  const asked = page.waitForRequest('**/ai/processCreator/turn');
  await page.route('**/ai/processCreator/turn', () => {});
  await openFolder(page);
  await openProcess(page);
  const title = page.getByPlaceholder('Fachlicher Titel');
  await expect(title).toBeEnabled();

  await page.locator(AI.process).click();
  await page.getByPlaceholder('Was soll sich am Ablauf ändern?').fill('Nach der Freigabe den Kunden informieren');
  await page.getByTitle('Senden (Enter)').click();
  await asked;
  await expect(page.getByText('Claude arbeitet')).toBeVisible();
  // an edit now would make the draft refuse to be taken over
  await expect(title).toBeDisabled();

  await page.getByTitle('Anhalten').click();
  await expect(page.getByText('Claude arbeitet')).toBeHidden();
  await expect(title).toBeEnabled();
});

test('the loop on the studio: one request /ai/<task>/turn, its events and its draft', async ({ page }) => {
  const w = watch(page);
  await page.route('**/ai/config', (route) => route.fulfill({
    json: { enabled: true, provider: 'anthropic', model: 'claude-opus-5-5', tasks: ['processCreator'], skills: { processCreator: { name: 'processCreator-anthropic', version: 2 } } },
  }));
  const sent: Record<string, unknown>[] = [];
  await page.route('**/ai/processCreator/turn', (route) => {
    const body = route.request().postDataJSON() as { history: unknown[]; prompt: string; draft: { spec: { title: string } } };
    sent.push(body);
    const draft = { ...body.draft, spec: { ...body.draft.spec, title: 'Bestellung freigeben' } };
    const usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, requests: 1, fallbacks: [] };
    const lines = [
      { kind: 'usage', usage },
      { kind: 'text', text: 'Ich habe den Titel geändert.' },
      { kind: 'result', result: {
        history: [...body.history, { role: 'user', content: body.prompt }, { role: 'assistant', content: [{ type: 'text', text: 'Ich habe den Titel geändert.' }] }],
        draft, usage, stop: 'done', text: 'Ich habe den Titel geändert.', errors: [],
      } },
    ];
    return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' });
  });
  await openFolder(page);
  await openProcess(page);
  await page.locator(AI.process).click();
  await page.getByPlaceholder('Was soll sich am Ablauf ändern?').fill('Nenne den Prozess «Bestellung freigeben»');
  await page.getByTitle('Senden (Enter)').click();
  await expect(page.getByText('Ich habe den Titel geändert.').first()).toBeVisible();
  await expect(page.getByText('Entwurf – Unterschiede')).toBeVisible();
  // the context of the tools went along - the catalog of the folder; nothing else went to the studio
  expect(Object.keys(sent[0])).toEqual(['context', 'system', 'history', 'prompt', 'draft']);
  expect(Object.keys(sent[0].context as object)).toEqual(['model', 'services']);
  expect(w.studio).toEqual(['GET /ai/config', 'GET /auth/me', 'GET /platform/config', 'POST /ai/processCreator/turn']);
  expect(w.errors).toEqual([]);
});

/** A page of the folder as saved - its JSON. */
const savedPage = (page: Page, slug: string) =>
  page.evaluate(async (s) => {
    const root = await navigator.storage.getDirectory();
    const file = await (await (await root.getDirectoryHandle('pages')).getFileHandle(`${s}.json`)).getFile();
    return JSON.parse(await file.text()) as { title: string; path: string; body: { type: string; actions?: { do: string; taskKey?: string }[] }[] };
  }, slug);
const completes = (p: Awaited<ReturnType<typeof savedPage>>) =>
  p.body.flatMap((b) => b.actions ?? []).filter((a) => a.do === 'completeTask').map((a) => a.taskKey);

test('a user task gets its page: a new one from the dialog «Neu» filled in, or one that is there', async ({ page }) => {
  const w = watch(page);
  await openFolder(page);
  // one page that is there - without the task
  await createPage(page);
  await expect.poll(() => savedPages(page)).toContain('termin.json');

  await page.getByRole('button', { name: 'Prozesse', exact: true }).first().click();
  await openProcess(page);
  await approveOrderStep(page).click();

  // an existing page: it gets a button «Abschliessen» for the task
  await page.getByTitle(/Eine bestehende Seite schliesst «ApproveOrderUT» ab/).selectOption({ label: 'Termin buchen' });
  await expect(page.getByText(/schliesst jetzt «ApproveOrderUT» ab/)).toBeVisible();
  expect(completes(await savedPage(page, 'termin'))).toEqual(['ApproveOrderUT']);

  // another ID by hand: the page still has the old one - said, the page stays as it is
  const id = page.getByLabel('ID der Benutzeraufgabe');
  await id.fill('ApproveUT');
  await id.press('Enter');
  await expect(page.getByText(/Diese Seite schliesst noch «ApproveOrderUT» ab.*«Termin buchen»/)).toBeVisible();
  expect(completes(await savedPage(page, 'termin'))).toEqual(['ApproveOrderUT']);
  await id.fill('ApproveOrderUT');
  await id.press('Enter');
  await expect(id).toHaveValue('ApproveOrderUT');

  // a new page: the dialog «Neu» with the title of the step and a path for the task
  await page.getByRole('button', { name: 'Seite anlegen' }).click();
  await expect(page.getByPlaceholder('Termin buchen')).toHaveValue('approve order');
  await expect(page.getByPlaceholder('appointments/book')).toHaveValue('tasks/approve-order-ut');
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await expect.poll(() => savedPages(page)).toContain('approve-order-ut.json');
  const created = await savedPage(page, 'approve-order-ut');
  expect([created.title, created.body.map((b) => b.type), completes(created)]).toEqual(['approve order', ['heading', 'fields', 'button'], ['ApproveOrderUT']]);
  expect(w.errors).toEqual([]);
});

/** A text file of the browser's file system - what orch-spec saved. */
const savedText = (page: Page, file: string) =>
  page.evaluate(async (file) => {
    let dir = await navigator.storage.getDirectory();
    const parts = file.split('/');
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    return (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
  }, file);

test('the ID of a user task: it stays when the label changes, and can be changed by hand', async ({ page }) => {
  const w = watch(page);
  await openFolder(page);
  await openProcess(page);
  await approveOrderStep(page).click();
  const id = page.getByLabel('ID der Benutzeraufgabe');
  await expect(id).toHaveValue('ApproveOrderUT');

  // another label: the same ID
  const name = page.locator('input[value="approve order"]');
  await name.fill('approve the order');
  await page.keyboard.press('Enter');
  await expect(id).toHaveValue('ApproveOrderUT');

  // not valid, taken by another element: said, not taken over
  await id.fill('1Approve');
  await id.press('Enter');
  await expect(page.getByText(/Nur Buchstaben ohne Umlaute.*Nicht übernommen/)).toBeVisible();
  await id.fill('');
  await id.pressSequentially('Approve UT');
  await id.press('Enter');
  await expect(page.getByText(/Nur Buchstaben ohne Umlaute.*Nicht übernommen/)).toBeVisible();
  await id.fill('CheckOrderTask');
  await id.press('Enter');
  await expect(page.getByText(/«CheckOrderTask» gibt es im Prozess schon.*Nicht übernommen/)).toBeVisible();

  // by hand: in the specification, its interaction and the diagram - and back again
  for (const next of ['ApproveUT', 'ApproveOrderUT', 'ApproveTheOrderUT']) {
    await id.fill(next);
    await id.press('Enter');
    await expect(page.getByText(/Nicht übernommen/)).toHaveCount(0);
    await expect(id).toHaveValue(next);
  }
  await expect.poll(() => savedText(page, 'processes/order.bpmn')).toContain('<bpmn:userTask id="ApproveTheOrderUT" name="approve the order"');
  await expect.poll(async () => {
    const spec = JSON.parse(await savedText(page, 'processes/order.json'));
    return spec.interactions.filter((i: { kind: string }) => i.kind === 'userTask').map((i: { key: string; stepId: string }) => [i.key, i.stepId]);
  }).toEqual([['ApproveTheOrderUT', 'ApproveTheOrderUT']]);
  expect(await savedText(page, 'processes/order.bpmn')).not.toContain('"ApproveOrderUT"');
  // the diagram is saved: its IDs are taken, those given up are free
  await id.fill('ApproveOrderUT');
  await id.press('Enter');
  await expect(id).toHaveValue('ApproveOrderUT');
  await expect(page.getByText(/Nicht übernommen/)).toHaveCount(0);
  expect(w.errors).toEqual([]);
});

// The DMN editor (dmn-js) is a lazy chunk - the build succeeds even when the bundler puts its
// modules in the wrong order; it only fails when a table opens (`Class extends value undefined`).
// The runs of the studio (E25): the studio is faked - its config, the preview, the status as it moves.
test('the runs of the studio: «Auf Testumgebung» with the preview, the spec of the project locked while the run is open, the comment to development, go on, «Übergeben», «Freigeben»', async ({ page }) => {
  const w = watch(page);
  const run = (over: Record<string, unknown>) => ({
    runId: '20261118-0900', kind: 'test', project: 'acme-demo', state: 'running', startedBy: 're@acme.ch', work: 'filiale', workBranch: 'orch-spec/acme-demo/filiale',
    step: { index: 5, of: 8, name: 'Kompilieren und testen', since: '2026-11-18T09:00:10Z' },
    steps: ['Projekt', 'Auschecken', 'Branch', 'Merge', 'Kompilieren und testen', 'Release', 'Deploy auf Test', 'Simulationen, Import prüfen']
      .map((name, i) => ({ name, state: i < 4 ? 'ok' : i === 4 ? 'running' : 'pending', ...(i < 4 ? { durationMs: 1000 } : {}), expectedMs: i === 4 ? 180000 : 4000 })),
    version: null, testUrl: null, pullRequest: null, tests: null, simulations: null, merge: { merged: 3, create: 1 }, waitingFor: null, error: null, ...over,
  });
  const work = { work: 'filiale', branch: 'orch-spec/acme-demo/filiale', rounds: [] as unknown[], pullRequest: null as unknown };
  // what the studio answers on `status` - the routes below move it on
  const studio: { status: unknown; work: unknown } = { status: null, work: null };
  const sent: Record<string, { files?: { path: string; text: string }[]; previewId?: string; work?: string; summary?: string }> = {};
  const releases: unknown[] = [];
  // the folder holds the spec of a second project - the run of acme-demo leaves it free and does not send it
  const withOther = (f: Record<string, string>) => ({
    ...f,
    'processes/invoice.json': JSON.stringify({
      ...JSON.parse(f['processes/order.json'].replaceAll('acme-demo-orderV1', 'other-demo-invoiceV1')),
      slug: 'invoice', name: 'invoiceV1', title: 'Invoice', project: 'other-demo',
    }),
    'processes/invoice.bpmn': f['processes/order.bpmn'].replaceAll('acme-demo-orderV1', 'other-demo-invoiceV1').replace('name="Order"', 'name="Invoice"'),
  });
  const files = withOther(Object.fromEntries(folderFiles.map((f) => [f, fs.readFileSync(path.join(FOLDER, f), 'utf8')])));
  await page.route('**/platform/config', (route) => route.fulfill({ json: { enabled: true, projects: [{ name: 'acme-demo', testUrl: 'http://localhost:8889/app/acme-demo/', handOver: true }] } }));
  await page.route('**/platform/acme-demo/status', (route) => route.fulfill({ json: studio }));
  await page.route('**/platform/acme-demo/preview', (route) => {
    sent.preview = route.request().postDataJSON();
    // on the branch the process still has its old title
    const before = Object.entries(files).map(([file, text]) => ({ path: file, text: file === 'processes/order.json' ? JSON.stringify({ ...JSON.parse(text), title: 'Bestellung' }) : text }));
    return route.fulfill({ json: { previewId: 'p20261118-090001', work: null, plan: { summary: { create: 1, merged: 3, unchanged: 12, conflict: 0 }, conflicts: [], files: [{ path: 'src/Order.scala', action: 'merged' }, { path: 'src/CheckOrder.scala', action: 'merged', drift: 'only' }] }, before } });
  });
  await page.route('**/platform/acme-demo/test', (route) => {
    sent.test = route.request().postDataJSON();
    Object.assign(studio, { status: run({}), work });
    return route.fulfill({ status: 202, json: studio });
  });
  await page.route('**/platform/acme-demo/continue', (route) => {
    Object.assign(studio, {
      status: run({ state: 'ok', step: null, version: '0.1.0-20261118-0900', testUrl: 'http://localhost:8889/app/acme-demo/', tests: { passed: 32, failed: 0 }, simulations: { passed: 4, failed: 0 },
        steps: run({}).steps.map((s) => ({ ...s, state: 'ok', durationMs: 2000 })) }),
      work: { ...work, rounds: [{ runId: '20261118-0900', version: '0.1.0-20261118-0900' }] },
    });
    return route.fulfill({ status: 202, json: studio });
  });
  await page.route('**/platform/acme-demo/hand-over', (route) => {
    const pullRequest = { url: 'https://github.com/acme/demo/pull/14', number: 14, merged: false };
    Object.assign(studio, { status: { ...(studio.status as object), pullRequest }, work: { ...(studio.work as object), pullRequest } });
    return route.fulfill({ json: studio });
  });

  // «Freigeben»: the first time the pull request still waits for its review, then it is merged
  await page.route('**/platform/acme-demo/release', (route) => {
    releases.push(route.request().postDataJSON());
    const names = ['Übergeben und gemergt?', 'Auschecken', 'Release', 'Doku und Katalog', 'Aufräumen', 'Abschliessen'];
    const released = (over: Record<string, unknown>) => run({ runId: '20261118-1000', kind: 'release', step: null, merge: null, tag: null, removed: [], warnings: [], ...over });
    const pullRequest = { url: 'https://github.com/acme/demo/pull/14', number: 14, merged: true };
    Object.assign(studio, releases.length === 1
      ? {
        status: released({ state: 'error', pullRequest: { ...pullRequest, merged: false }, steps: names.map((name, i) => ({ name, state: i ? 'pending' : 'failed' })),
          error: { step: names[0], message: 'Der Pull Request wartet auf Review: https://github.com/acme/demo/pull/14', log: '', conflicts: [] } }),
      }
      : {
        status: released({ state: 'ok', pullRequest, version: '0.1.0', tag: 'v0.1.0', docs: '2026.1118.100000', removed: ['0.1.0-20261118-0900'], steps: names.map((name) => ({ name, state: 'ok', durationMs: 2000 })),
          warnings: ['Diese Version liess sich nicht löschen: 0.1.0-20261118-0930.'] }),
        work: null,
      });
    return route.fulfill({ status: 202, json: studio });
  });

  await openFolder(page, withOther, '&runpoll=200');
  const header = page.getByRole('button', { name: 'Auf Testumgebung' });
  const dialog = page.getByRole('dialog');
  await expect(header).toBeVisible();
  await expect(page.getByRole('button', { name: 'Übergeben' })).toHaveCount(0);

  // the comment to development is there at any time - without a run it names the project and where the spec is
  const comment = page.getByRole('button', { name: 'An die Entwicklung', exact: true });
  await comment.click();
  await expect(dialog).toContainText('Kommentar an die Entwicklung – acme-demo');
  await expect(dialog.locator('[data-comment="facts"]')).toHaveText(`Projekt: acme-demo\n\nTest-Umgebung: http://localhost:8889/app/acme-demo/\norch-spec: ${new URL('/', page.url()).href}`, { useInnerText: true });
  await expect(dialog.locator('[data-comment="log"]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Schliessen' }).last().click();

  // the preview: what is new for the RE, what the merge does - and the name of the work, as it is the first run
  await header.click();
  await expect(dialog.locator('[data-run="plan"]')).toHaveText('1 neu · 3 gemergt');
  await expect(dialog.locator('[data-run="diff"]')).toContainText('Prozess Order');
  await expect(dialog.locator('[data-run="diff"]')).toContainText('Bestellung');
  // and what the merge changes although the RE did not: the code differed from the spec before
  await expect(dialog.locator('[data-run="drift"]')).toContainText('Eine Datei ändert sich nicht wegen dieser Änderung');
  const start = dialog.getByRole('button', { name: 'Auf Testumgebung' });
  await expect(start).toBeDisabled();
  // what is typed becomes a name for the branch; one that does not begin with a letter or digit stays an error
  const workInput = dialog.getByPlaceholder('termin-filiale');
  await workInput.fill('Meine Arbeit');
  await expect(workInput).toHaveValue('meine-arbeit');
  await expect(start).toBeEnabled();
  await workInput.fill(' Arbeit');
  await expect(workInput).toHaveValue('-arbeit');
  await expect(start).toBeDisabled();
  await expect(dialog).toContainText('Der Name beginnt mit einem Buchstaben oder einer Ziffer.');
  await workInput.fill('filiale');
  await start.click();
  // the spec of the project went to the studio - not the process of the other project in the folder -, then the start with the preview
  expect(sent.preview.files!.map((f) => f.path)).toEqual(['config/model.json', 'processes/order.bpmn', 'processes/order.json']);
  expect([sent.test.previewId, sent.test.work]).toEqual(['p20261118-090001', 'filiale']);
  expect(sent.test.summary).toMatch(/^Orch Spec: filiale\n\n[~+-] Prozess Order/);
  // the branch still holds the other project's process: that it goes from there is no change of the RE
  expect(sent.test.summary).not.toMatch(/Invoice|invoice/);
  expect(sent.test.summary).toMatch(/\n\nNicht von dieser Änderung – der Code wich schon vorher von der Spez ab:\n- src\/CheckOrder\.scala$/);

  // the run: its steps in the dialog, in the header the step it is in - and the spec of its project is locked
  await expect(dialog).toContainText('Auf die Testumgebung – läuft');
  await expect(dialog.locator('[data-step="running"]')).toHaveText(/Kompilieren und testen/);
  await dialog.getByRole('button', { name: 'Schliessen' }).last().click();
  const chip = page.locator('[data-run-state]');
  await expect(chip).toHaveText(/5\/8 Kompilieren und testen/);
  await expect(header).toHaveCount(0);
  await expect(chip).toHaveAttribute('title', /die Spez des Projekts «acme-demo» ist gesperrt/);
  // only that project: the process of the other project in the folder stays open to edit and to delete
  const title = page.getByPlaceholder('Fachlicher Titel');
  const remove = page.getByTitle('Spezifikation löschen (Admin)');
  await expect(remove).toHaveCount(1);
  await page.getByText('other-demo-invoiceV1').click();
  await expect(title).toBeEnabled();
  await page.getByRole('button', { name: 'Prozesse', exact: true }).first().click();
  await openProcess(page);
  await expect(title).toBeDisabled();

  // a test fails: the run waits, the spec stays locked; after the fix it goes on
  studio.status = run({
    state: 'waiting', waitingFor: 'developer', tests: { passed: 31, failed: 1 },
    steps: run({}).steps.map((s, i) => (i === 4 ? { ...s, state: 'failed', durationMs: 13000 } : s)),
    error: {
      step: 'Kompilieren und testen', message: 'Ein Test ist fehlgeschlagen.', conflicts: [],
      log: 'started (check http://localhost:9999/cockpit/#/process-instance/42)\n\u001b[31m**** OrderWorkerTest FAILED ******\u001b[0m\ndone',
    },
  });
  await expect(chip).toHaveAttribute('data-run-state', 'waiting');
  await expect(title).toBeDisabled();
  await chip.click();
  await expect(dialog).toContainText('Kompilieren und testen: Ein Test ist fehlgeschlagen.');
  await expect(dialog).toContainText('31 Tests ok, 1 fehlgeschlagen');
  // the log as a terminal shows it: the colour instead of its escape sequence, the address as a link
  await dialog.getByText('Log', { exact: true }).click();
  const log = dialog.locator('[data-run="log"]');
  await expect(log).toHaveText('started (check http://localhost:9999/cockpit/#/process-instance/42)\n**** OrderWorkerTest FAILED ******\ndone', { useInnerText: true });
  await expect(log.locator('span', { hasText: 'OrderWorkerTest FAILED' })).toHaveClass(/text-rose-/);
  const address = log.getByRole('link', { name: 'http://localhost:9999/cockpit/#/process-instance/42' });
  await expect(address).toHaveAttribute('href', 'http://localhost:9999/cockpit/#/process-instance/42');
  await expect(address).toHaveAttribute('target', '_blank');
  // the dialog is as wide as the viewer drags it - and keeps that width when it opens again
  const narrow = (await dialog.boundingBox())!;
  const edge = (await dialog.getByRole('separator', { name: 'Breite ändern' }).last().boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 150, edge.y + edge.height / 2, { steps: 4 });
  await page.mouse.up();
  const wider = (await dialog.boundingBox())!;
  expect(wider.width).toBeGreaterThan(narrow.width + 250);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Schliessen' }).last().click();
  await chip.click();
  expect(Math.round((await dialog.boundingBox())!.width)).toBe(Math.round(wider.width));
  await dialog.getByRole('separator', { name: 'Breite ändern' }).first().dblclick();
  expect(Math.round((await dialog.boundingBox())!.width)).toBe(Math.round(narrow.width));
  // the comment to development from the waiting run: the error, the links and the end of the log are prepared.
  // Teams is not set up in this folder - the RE copies the comment and sends it themselves
  await dialog.locator('[data-run="comment"]').click();
  const facts = dialog.locator('[data-comment="facts"]');
  await expect(facts).toContainText('Der Lauf 20261118-0900 auf die Test-Umgebung wartet auf die Entwicklung.');
  await expect(facts).toContainText('Arbeit: filiale – Branch orch-spec/acme-demo/filiale\nSchritt: Kompilieren und testen\nFehler: Ein Test ist fehlgeschlagen.\nTests: 31 ok, 1 fehlgeschlagen', { useInnerText: true });
  await expect(dialog.locator('[data-comment="log"]')).toHaveText('started (check http://localhost:9999/cockpit/#/process-instance/42)\n**** OrderWorkerTest FAILED ******\ndone', { useInnerText: true });
  await expect(dialog.locator('[data-comment="no-teams"]')).toContainText('nicht eingeschaltet');
  await expect(dialog.getByRole('button', { name: 'Senden' })).toHaveCount(0);
  await dialog.getByRole('textbox').fill('Bitte den Test anschauen.');
  await dialog.getByRole('checkbox').uncheck();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await dialog.getByRole('button', { name: 'Kopieren' }).click();
  await expect(dialog.getByRole('button', { name: 'Kopiert' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/^Bitte den Test anschauen\.\n\nDer Lauf 20261118-0900 auf die Test-Umgebung wartet auf die Entwicklung\.\n\nProjekt: acme-demo\n/);
  expect(copied).toMatch(/\norch-spec: http:\/\/localhost:\d+\/$/);
  await dialog.getByRole('button', { name: 'Schliessen' }).last().click();
  // the run is still waiting, and the comment is there in the header too
  await expect(comment).toBeVisible();
  await chip.click();
  await dialog.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(dialog.locator('[data-run="facts"]')).toHaveText('32 Tests ok · 4 Simulationen ok · Version 0.1.0-20261118-0900');
  await expect(dialog.getByRole('link', { name: 'Test-Umgebung' })).toHaveAttribute('href', 'http://localhost:8889/app/acme-demo/');

  // «Übergeben»: the pull request
  await dialog.getByRole('button', { name: 'Übergeben' }).click();
  await dialog.getByRole('button', { name: 'Übergeben' }).click();
  await expect(dialog.getByRole('link', { name: /Pull Request #14/ })).toHaveAttribute('href', 'https://github.com/acme/demo/pull/14');
  await dialog.getByRole('button', { name: 'Schliessen' }).last().click();
  // the run is over: the spec is free again, the buttons are back
  await expect(title).toBeEnabled();
  await expect(chip).toHaveText(/Auf Test: 0\.1\.0-20261118-0900/);
  await expect(header).toBeVisible();
  await expect(page.getByRole('button', { name: 'Übergeben' })).toBeVisible();

  // «Freigeben»: for a work that was handed over. While the pull request waits it ends - without a lock
  const release = page.getByRole('button', { name: 'Freigeben' });
  await release.click();
  await expect(dialog).toContainText('schliesst die Arbeit');
  await expect(dialog.locator('[data-release="review"]')).toBeVisible();
  await dialog.getByRole('button', { name: 'Freigeben' }).click();
  await expect(dialog).toContainText('Freigeben – gescheitert');
  await expect(dialog).toContainText('Übergeben und gemergt?: Der Pull Request wartet auf Review');
  await expect(dialog.locator('[data-step="failed"]')).toHaveCount(1);
  expect(releases[0]).toEqual({});
  await expect(chip).toHaveText(/Freigeben gescheitert/);
  await expect(title).toBeEnabled();
  // again, from the dialog of the run: the work is released and closed
  await dialog.getByRole('button', { name: 'Nochmals freigeben' }).click();
  await dialog.getByRole('button', { name: 'Freigeben', exact: true }).click();
  await expect(dialog).toContainText('Freigegeben');
  await expect(dialog.locator('[data-run="facts"]')).toHaveText('Version 0.1.0 · Tag v0.1.0 · Doku und Katalog 2026.1118.100000 · eine Version der Runden entfernt');
  await expect(dialog.locator('[data-run="warning"]')).toHaveText('Diese Version liess sich nicht löschen: 0.1.0-20261118-0930.');
  await expect(dialog.locator('[data-step="ok"]')).toHaveCount(6);
  await dialog.getByRole('button', { name: 'Schliessen' }).last().click();
  await expect(chip).toHaveText(/Freigegeben: 0\.1\.0/);
  // the work is closed: a new one begins with «Auf Testumgebung»
  await expect(header).toBeVisible();
  await expect(page.getByRole('button', { name: 'Übergeben' })).toHaveCount(0);
  await expect(release).toHaveCount(0);
  expect(w.errors).toEqual([]);
});

test('the login of the studio: spec.view reads and comments, spec.edit has the buttons of the runs; the logout is the studio\'s', async ({ page }) => {
  const w = watch(page);
  const hans = { name: 'Hans Beispiel', email: 'hans.beispiel@acme.ch', roles: ['spec.view'], edit: false };
  const erika = { name: 'Erika Muster', email: 'erika.muster@acme.ch', roles: ['spec.edit'], edit: true };
  const session: { user: unknown } = { user: hans };
  await page.route('**/auth/me', (route) => route.fulfill({ json: { enabled: true, user: session.user } }));
  await page.route('**/auth/logout', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Abgemeldet</h1>' }));
  await page.route('**/platform/config', (route) => route.fulfill({ json: { enabled: true, projects: [{ name: 'acme-demo', handOver: true }] } }));
  await page.route('**/platform/acme-demo/status', (route) => route.fulfill({ json: { status: null, work: null } }));

  // spec.view: who it is and the role, the comment to development - no run
  await openFolder(page);
  const account = page.locator('[data-account="studio"]');
  const comment = page.getByRole('button', { name: 'An die Entwicklung', exact: true });
  const test = page.getByRole('button', { name: 'Auf Testumgebung' });
  await expect(account).toContainText('Hans Beispiel');
  await expect(account).toContainText('spec.view');
  await expect(comment).toBeVisible();
  await expect(test).toHaveCount(0);

  // spec.edit: the buttons of the runs too
  session.user = erika;
  await page.reload();
  await expect(account).toContainText('Erika Muster');
  await expect(account).toContainText('spec.edit');
  await expect(test).toBeVisible();
  await expect(comment).toBeVisible();

  // the logout goes to the studio, which ends the session at the provider too
  await account.getByTitle('Abmelden').click();
  await expect(page.getByRole('heading', { name: 'Abgemeldet' })).toBeVisible();
  expect(w.studio.filter((r) => r.startsWith('POST'))).toEqual(['POST /auth/logout']);
  expect(w.errors).toEqual([]);
});

test('the spec in the studio: «Ins Studio übernehmen» copies the folder there, the storage «Studio» opens it and saves over REST', async ({ page }) => {
  const w = watch(page);
  // the one spec of the studio, in memory - its routes as 06-orch-studio answers them
  const store = new Map<string, { text: string; version: number }>();
  await page.route('**/platform/config', (route) => route.fulfill({ json: { enabled: true, projects: [{ name: 'acme-demo', handOver: false }], studioSpec: { projects: ['acme-demo'] } } }));
  await page.route('**/platform/acme-demo/status', (route) => route.fulfill({ json: { status: null, work: null } }));
  const previews: { files: { path: string; text: string }[] }[] = [];
  await page.route('**/platform/acme-demo/preview', (route) => {
    previews.push(route.request().postDataJSON());
    return route.fulfill({ json: { previewId: 'p1', work: null, plan: { summary: { create: 0, merged: 1, unchanged: 3, conflict: 0 }, conflicts: [], files: [] }, before: [] } });
  });
  await page.route(/\/spec\/files?\?/, (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/spec/files') {
      const dir = url.searchParams.get('dir') ?? '';
      const rest = [...store.entries()].filter(([p]) => p.startsWith(dir ? `${dir}/` : '')).map(([p, f]) => ({ rest: p.slice(dir ? dir.length + 1 : 0), version: String(f.version) }));
      return route.fulfill({ json: {
        files: rest.filter((e) => !e.rest.includes('/')).map((e) => ({ name: e.rest, version: e.version })),
        dirs: [...new Set(rest.filter((e) => e.rest.includes('/')).map((e) => e.rest.split('/')[0]))],
      } });
    }
    const file = url.searchParams.get('path') ?? '';
    const current = store.get(file);
    const match = req.headers()['if-match']?.replace(/"/g, '');
    if (req.method() === 'GET') {
      return current
        ? route.fulfill({ contentType: 'text/plain; charset=utf-8', body: current.text, headers: { etag: `"${current.version}"` } })
        : route.fulfill({ status: 404, json: { error: `In der Spez im Studio gibt es «${file}» nicht.` } });
    }
    if (match !== undefined && String(current?.version) !== match)
      return route.fulfill({ status: 409, json: { error: 'Die Datei wurde inzwischen geändert.', reason: 'conflict', ...(current ? { currentVersion: String(current.version) } : {}) } });
    if (req.method() === 'DELETE') {
      store.delete(file);
      return route.fulfill({ json: {} });
    }
    if (req.headers()['if-none-match'] === '*' && current) return route.fulfill({ status: 409, json: { error: 'Die Datei gibt es schon.', reason: 'exists' } });
    const version = (current?.version ?? 0) + 1;
    store.set(file, { text: req.postData() ?? '', version });
    return route.fulfill({ json: { version: String(version) } });
  });

  // a local folder: the studio keeps a spec, so the folder can move there
  await openFolder(page);
  await page.getByTitle(/^Die Spez dieses Ordners ins Studio übernehmen/).click();
  const dialog = page.getByRole('dialog', { name: 'Ins Studio übernehmen' });
  await expect(dialog).toContainText('Projekt mit der Spez im Studio: acme-demo');
  await expect(dialog).not.toContainText('Ordner im Studio');
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(dialog).toContainText(/\d+ Dateien übernommen\./);
  expect([...store.keys()]).toEqual(expect.arrayContaining(folderFiles));
  expect(store.get('processes/order.bpmn')!.text).toBe(fs.readFileSync(path.join(FOLDER, 'processes/order.bpmn'), 'utf8'));

  // from now on the spec is the studio's: the process is there, a new page is saved over REST
  await dialog.getByRole('button', { name: 'Aus dem Studio öffnen' }).click();
  const chip = page.getByTitle(/^Die Spez liegt im Studio/);
  await expect(chip).toBeVisible();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();
  // in the studio there is nothing to take over
  await expect(page.getByTitle(/^Die Spez dieses Ordners ins Studio übernehmen/)).toHaveCount(0);
  await createPage(page);
  await expect.poll(() => [...store.keys()].filter((k) => k.startsWith('pages/') && k.endsWith('.json') && k !== 'pages/app.json').length).toBeGreaterThan(0);
  expect(await savedPages(page)).toEqual([]);

  // «Auf Testumgebung» as from a folder: the spec of the project goes to the run - read from the studio
  await page.getByRole('button', { name: 'Auf Testumgebung' }).click();
  await expect.poll(() => previews.length).toBe(1);
  // (the new page names no project yet - it is nobody's, as in a folder)
  expect(previews[0].files.map((f) => f.path)).toEqual(['config/model.json', 'processes/order.bpmn', 'processes/order.json']);
  expect(previews[0].files.map((f) => f.text)).toEqual(['config/model.json', 'processes/order.bpmn', 'processes/order.json'].map((f) => store.get(f)!.text));
  await page.getByRole('dialog').getByRole('button', { name: /Abbrechen|Schliessen/ }).last().click();

  // the next visit opens the spec of the studio again - and the start offers it, once
  await page.reload();
  await expect(chip).toBeVisible();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();
  await chip.click();
  await expect(page.getByText(/^Die Spez liegt im Studio, nicht auf diesem Rechner/)).toHaveCount(1);
  await page.getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();

  // taking over again: the spec of the studio has files - only replaced when asked
  await chip.click();
  await page.getByRole('button', { name: /Ordner wählen|Wieder verbinden/ }).first().click();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();
  await page.getByTitle(/^Die Spez dieses Ordners ins Studio übernehmen/).click();
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(dialog).toContainText(/In der Spez im Studio liegen schon \d+ Dateien\./);
  const pagesBefore = [...store.keys()].filter((k) => k.startsWith('pages/')).length;
  expect(pagesBefore).toBeGreaterThan(0);
  await dialog.getByRole('button', { name: 'Ersetzen' }).click();
  await expect(dialog).toContainText(/im Studio entfernt\./);
  expect([...store.keys()].filter((k) => k.startsWith('pages/') && k !== 'pages/app.json')).toEqual([]);
  expect(w.errors).toEqual([]);
});

// The spec of the studio holds several projects: the lists show all of them, a project is a filter - also one that
// has nothing yet. The studio knows a project in lower case only: what is created is named as in the spec, also
// when the name stands in a collection alone, which is read after the processes.
test('the project as a filter: all entries without it, one for all lists, suggested for what is created; «Neu lesen» in the admin area', async ({ page }) => {
  const w = watch(page);
  const order = fs.readFileSync(path.join(FOLDER, 'processes/order.json'), 'utf8');
  const files: Record<string, string> = {
    'config/model.json': fs.readFileSync(path.join(FOLDER, 'config/model.json'), 'utf8'),
    'processes/order.json': order,
    'processes/order.bpmn': fs.readFileSync(path.join(FOLDER, 'processes/order.bpmn'), 'utf8'),
    'services/accounts.json': JSON.stringify({ kind: 'serviceCollection', version: 1, status: 'draft', slug: 'accounts', title: 'Konten', project: 'acme-accountsNeo', api: 'accounts', apiVersion: 1, services: [], types: [] }),
    'services/orders.json': JSON.stringify({ kind: 'serviceCollection', version: 1, status: 'draft', slug: 'orders', title: 'Bestellungen', project: 'acme-demo', api: 'orders', apiVersion: 1, services: [], types: [] }),
  };
  const config = (names: string[], readAt: string) => ({ enabled: true, projects: names.map((name) => ({ name, handOver: false })), studioSpec: { projects: names }, discovery: { readAt, problems: [], push: false } });
  await page.route('**/platform/config', (route) => route.fulfill({ json: config(['acme-accountsneo', 'acme-demo'], '2026-12-21T06:00:00Z') }));
  await page.route('**/platform/refresh', (route) => route.fulfill({ json: config(['acme-accountsneo', 'acme-demo', 'acme-loans'], '2026-12-21T06:05:00Z') }));
  await page.route('**/platform/*/status', (route) => route.fulfill({ json: { status: null, work: null } }));
  await page.route(/\/spec\/files?\?/, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') return route.fulfill({ json: { version: '2' } });
    if (url.pathname === '/spec/files') {
      const dir = url.searchParams.get('dir') ?? '';
      const names = Object.keys(files).filter((f) => path.posix.dirname(f) === dir).map((f) => ({ name: path.posix.basename(f), version: '1' }));
      return route.fulfill({ json: { files: names, dirs: dir ? [] : ['config', 'processes', 'services'] } });
    }
    const file = url.searchParams.get('path') ?? '';
    if (file.startsWith('services/')) await new Promise((later) => setTimeout(later, 1000));
    return file in files
      ? route.fulfill({ contentType: 'text/plain; charset=utf-8', body: files[file], headers: { etag: '"1"' } })
      : route.fulfill({ status: 404, json: { error: 'nicht da' } });
  });
  await page.goto('/?opfs');
  await page.getByRole('button', { name: 'Öffnen', exact: true }).click();
  const nav = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  const filter = page.getByLabel('Projekt filtern');

  // everything first - and the choice has the project without a process too
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();
  await expect(filter).toHaveValue('');
  await expect(filter.locator('option')).toHaveText(['Alle Projekte', 'acme-accountsneo (0)', 'acme-demo (1)']);
  await nav('Services');
  await expect(page.getByText('Konten', { exact: true })).toBeVisible();
  await expect(page.getByText('Bestellungen', { exact: true })).toBeVisible();

  // one filter for all lists, over a reload too
  await filter.selectOption('acme-accountsNeo');
  await expect(page.getByText('Konten', { exact: true })).toBeVisible();
  await expect(page.getByText('Bestellungen', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Kein Prozess passt zu Suche und Filter.')).toBeVisible();
  await expect(page.getByText('acme-demo-orderV1')).toHaveCount(0);

  // suggested for what is created, as the spec writes it - and free to change
  await page.getByRole('button', { name: 'Neu', exact: true }).click();
  await expect(page.getByPlaceholder('company', { exact: true })).toHaveValue('acme');
  await expect(page.getByPlaceholder('project', { exact: true })).toHaveValue('accountsNeo');
  await page.getByPlaceholder('project', { exact: true }).fill('demo');
  await expect(page.getByPlaceholder('project', { exact: true })).toHaveValue('demo');
  await nav('Services');
  await page.getByRole('button', { name: 'Neue Orchestrierung' }).click();
  await expect(page.getByRole('combobox', { name: 'Projekt', exact: true })).toHaveValue('acme-accountsNeo');

  // off again: everything
  await nav('Prozesse');
  await page.getByRole('button', { name: 'Alle Projekte zeigen' }).click();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();

  // «Neu lesen»: a project that is new in Git is there to choose
  await nav('Admin');
  const git = page.locator('#git-projects');
  await expect(git).toContainText('2 Projekte');
  await git.getByRole('button', { name: 'Neu lesen' }).click();
  await expect(git).toContainText('acme-loans');
  await nav('Prozesse');
  await expect(filter.locator('option')).toHaveText(['Alle Projekte', 'acme-accountsneo (0)', 'acme-demo (1)', 'acme-loans (0)']);
  expect(w.errors).toEqual([]);
});

// Any change to the chunk rules in vite.config.ts must keep this green.
test('a DMN table opens in the built app: the chunks of the DMN editor load in order', async ({ page }) => {
  const w = watch(page);
  await openFolder(page, withDecision);
  await openProcess(page);
  await page.getByText('check order').and(page.locator('span')).first().click();
  await page.getByRole('button', { name: 'Neu anlegen' }).click();
  await expect(page.getByText('Hit policy:')).toBeVisible();
  await page.getByRole('button', { name: 'View DRD' }).click();
  await expect(page.locator('.djs-container').last()).toBeVisible();
  expect(w.errors).toEqual([]);
});
