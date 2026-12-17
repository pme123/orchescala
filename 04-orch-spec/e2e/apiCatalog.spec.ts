// The API catalog, the whole way in the built app: the bookmark of the admin area runs on a page of
// the provider's catalogue (faked here), its file is imported, and a collection is created from it.
// The built app matters: the script is the source of a function (`toString`) - minified it must
// still use nothing from outside of itself.
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const FOLDER = path.resolve(import.meta.dirname, '../tests/fixtures/spec-folder');
const CATALOGUE = 'https://xp.finnova.com/interface-catalog/';

const swagger = (field: string) => ({
  swagger: '2.0', info: { title: 'Boxes', version: '1' }, consumes: ['application/json'], produces: ['application/json'],
  paths: Object.fromEntries(['GetBox1', 'CloseBox1'].map((n) => [`/api/Demo/v1/Box/${n}`, {
    post: {
      operationId: `Box_${n}`, parameters: [{ name: 'body', in: 'body', schema: { $ref: `#/definitions/${n}Request` } }],
      responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Box' } } },
    },
  }])),
  definitions: {
    GetBox1Request: { type: 'object', properties: { [field]: { type: 'string' } } },
    CloseBox1Request: { type: 'object', properties: { key: { type: 'string' } } },
    Box: { type: 'object', properties: { number: { type: 'string' } } },
  },
});

async function fakeCatalogue(page: Page, version: string, field: string) {
  await page.context().route(`${CATALOGUE}**`, (route) => {
    const url = route.request().url();
    if (url.endsWith('/docs/sidebar.html'))
      return route.fulfill({ contentType: 'text/html', body: [['demo.html', 'Demo'], ['demo/box.html', 'Box'], [`demo/box/${version}/box.swagger.html`, 'Box.swagger']]
        .map(([p, t]) => `<a href="/interface-catalog/docs/api-catalogue/${p}">${t}</a>`).join('') });
    if (url.endsWith(`/demo/box/${version}/box.swagger.json`)) return route.fulfill({ json: swagger(field) });
    return url.endsWith('/docs/api-catalogue.html') ? route.fulfill({ contentType: 'text/html', body: '<main>Catalogue</main>' }) : route.fulfill({ status: 404 });
  });
}

/** Runs the bookmark on the catalogue - the file it saves. */
async function loadWithBookmark(page: Page): Promise<string> {
  // the app sets the address just after it shows the link (React refuses a `javascript:` one)
  const bookmark = page.getByText('Finnova-APIs laden');
  await expect(bookmark).toHaveAttribute('href', /^javascript:/);
  const href = await bookmark.getAttribute('href');
  const provider = await page.context().newPage();
  await provider.goto(`${CATALOGUE}docs/api-catalogue.html`);
  const saved = provider.waitForEvent('download');
  await provider.evaluate(decodeURIComponent(href!.slice('javascript:'.length)));
  const file = path.join(test.info().outputDir, `${Date.now()}-${(await saved).suggestedFilename()}`);
  await (await saved).saveAs(file);
  await provider.close();
  return file;
}

test('load the catalogue, create a collection from it, load a new release', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?opfs');
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    for (const [file, text] of Object.entries(files)) {
      const [dir, name] = file.split('/');
      const w = await (await (await root.getDirectoryHandle(dir, { create: true })).getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    }
  }, Object.fromEntries(['config/model.json', 'processes/order.json', 'processes/order.bpmn'].map((f) => [f, fs.readFileSync(path.join(FOLDER, f), 'utf8')])));
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.getByText('acme-demo-orderV1')).toBeVisible();

  // Admin: the source, its bookmark, its file
  const admin = page.getByRole('button', { name: /^Admin/ }).first();
  await admin.click();
  await page.getByRole('button', { name: 'Finnova-Katalog', exact: true }).click();
  await fakeCatalogue(page, '260605', 'from');
  const input = page.getByLabel('Dateien für Finnova');
  await input.setInputFiles(await loadWithBookmark(page));
  const dialog = page.getByRole('dialog', { name: 'Import in den API-Katalog' });
  await expect(dialog.getByText('1 neu', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('import.png') });
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByText(/1 API · 2 Operationen · Stand neuste Version/)).toBeVisible();
  // the source belongs to a project: chosen from the list, it is saved
  const sourceProject = page.getByTestId('project-of-finnova').getByRole('combobox', { name: 'Projekt' });
  await sourceProject.fill('acme-de');
  await page.getByRole('option', { name: /acme-demo/ }).click();
  await expect(page.getByTestId('project-of-finnova').getByText('Neue Collections aus diesen APIs kommen in dieses Projekt.')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('api-catalog');
    return (JSON.parse(await (await (await dir.getFileHandle('index.json')).getFile()).text()) as { sources: { project?: string }[] }).sources[0].project;
  })).toBe('acme-demo');
  // typed key by key past a known name, it is saved when leaving the field - not on the way
  const savedProject = () => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('api-catalog');
    return (JSON.parse(await (await (await dir.getFileHandle('index.json')).getFile()).text()) as { sources: { project?: string }[] }).sources[0].project;
  });
  await sourceProject.fill('acme-demo-x');
  await sourceProject.press('Tab');
  await expect.poll(savedProject).toBe('acme-demo-x');
  await sourceProject.fill('');
  await sourceProject.pressSequentially('acme-demo-y', { delay: 50 });
  await expect(sourceProject).toHaveValue('acme-demo-y');
  expect(await savedProject()).toBe('acme-demo-x');
  await sourceProject.press('Tab');
  await expect.poll(savedProject).toBe('acme-demo-y');
  await expect(sourceProject).toHaveValue('acme-demo-y');
  await sourceProject.fill('acme-de');
  await page.locator('#project-acme-demo').click();
  await expect.poll(savedProject).toBe('acme-demo');
  await page.locator('#api-catalog').scrollIntoViewIfNeeded();
  await page.locator('#api-catalog').screenshot({ path: test.info().outputPath('admin.png') });

  // Services: a collection from it
  await page.getByRole('button', { name: 'Services', exact: true }).click();
  await page.getByRole('button', { name: 'Neue Collection' }).click();
  await page.getByRole('button', { name: 'Aus dem API-Katalog …' }).click();
  await page.getByPlaceholder('Service, API oder Operation …').fill('closebox');
  await page.getByRole('dialog', { name: 'Aus dem API-Katalog' }).getByRole('button', { name: /Box/ }).click();
  await expect(page.getByPlaceholder('Kunden-API')).toHaveValue('Demo Box');
  await expect(page.getByPlaceholder('client', { exact: true })).toHaveValue('demo.box');
  // the project comes from the source …
  const project = page.getByRole('combobox', { name: 'Projekt' });
  await expect(project).toHaveValue('acme-demo');
  // … and can be chosen anew: those this app knows, typing filters, the keyboard chooses
  await project.fill('dem');
  await expect(page.getByRole('option', { name: /acme-demo/ })).toBeVisible();
  await project.press('ArrowDown');
  await project.press('Enter');
  await expect(project).toHaveValue('acme-demo');
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.getByRole('button', { name: 'Anlegen und importieren' }).click();
  await page.getByRole('button', { name: 'alle sichtbaren' }).click();
  await page.screenshot({ path: test.info().outputPath('operations.png') });
  await page.getByRole('button', { name: '2 übernehmen' }).click();
  const collection = () => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('services');
    return JSON.parse(await (await (await dir.getFileHandle('acme-demo-demo-box.json')).getFile()).text()) as { services: unknown[]; source?: { catalog?: unknown } };
  });
  await expect.poll(async () => (await collection()).source?.catalog).toEqual({ source: 'finnova', api: 'demo/box', version: '260605' });
  expect((await collection()).services).toHaveLength(2);

  // a collection from before the catalog has no link - the admin area knows its API and links it
  await page.waitForTimeout(1500); // the autosave of the collection is done
  await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('services');
    const file = await dir.getFileHandle('acme-demo-demo-box.json');
    const spec = JSON.parse(await (await file.getFile()).text());
    delete spec.source.catalog;
    const w = await file.createWritable();
    await w.write(JSON.stringify(spec));
    await w.close();
  });

  // a new release: the import names the collection, the collection the new state
  await page.reload();
  const again = page.getByRole('button', { name: 'Ordner wählen' });
  await expect(again.or(admin).first()).toBeVisible();
  if (await again.isVisible()) await again.click();
  await admin.click();
  const links = page.getByTestId('api-links');
  await expect(links.getByText('nicht verknüpft')).toBeVisible();
  await links.getByRole('button', { name: '1 verknüpfen' }).click();
  await expect(links.getByText('1 Collection verknüpft')).toBeVisible();
  await links.screenshot({ path: test.info().outputPath('links.png') });
  expect((await collection()).source?.catalog).toEqual({ source: 'finnova', api: 'demo/box', version: '260605' });
  expect((await collection()).services).toHaveLength(2);
  await page.context().unroute(`${CATALOGUE}**`);
  await fakeCatalogue(page, '261013', 'since');
  await page.getByRole('button', { name: 'Vom Finnova-Katalog laden' }).click();
  await input.setInputFiles(await loadWithBookmark(page));
  await expect(dialog.getByText('Betroffene Collections')).toBeVisible();
  await expect(dialog.getByText(/Demo Box.*geändert PostGetBox1/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('changed.png') });
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Services', exact: true }).click();
  await page.getByText('Demo Box').first().click();
  await page.getByRole('button', { name: 'OpenAPI importieren' }).click();
  await expect(page.getByText(/neuen Stand \(260605 → 261013\)/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('newer.png') });
  const update = page.getByRole('dialog', { name: 'Update der Collection' });
  await page.getByRole('button', { name: 'Update ansehen …' }).click();
  await expect(update.getByTestId('recommendation')).toContainText('Major');
  await update.getByRole('button', { name: 'Abbrechen' }).click();

  // … and the update from the admin area: only the changed service, then the collection is up to date
  await page.reload();
  await expect(again.or(admin).first()).toBeVisible();
  if (await again.isVisible()) await again.click();
  await admin.click();
  await links.getByRole('button', { name: 'Update auf 261013 · Major …' }).click();
  await expect(update.getByTestId('recommendation')).toContainText('acme-demo');
  await expect(update.getByText('PostGetBox1')).toBeVisible();
  await expect(update.getByText('PostCloseBox1')).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('update.png') });
  await update.getByRole('button', { name: 'Update übernehmen' }).click();
  await expect(links.getByText(/ist auf dem Stand 261013/)).toBeVisible();
  await expect(links.getByRole('button', { name: /Update auf/ })).toBeHidden();
  const after = await collection() as { source?: { catalog?: unknown }; services: unknown[]; types: { name: string; fields?: { name: string }[] }[] };
  expect(after.source?.catalog).toEqual({ source: 'finnova', api: 'demo/box', version: '261013' });
  expect(after.types.find((t) => t.name === 'GetBox1Request')?.fields?.map((f) => f.name)).toEqual(['since']);
  expect(after.services).toHaveLength(2);
  expect(errors).toEqual([]);
});
