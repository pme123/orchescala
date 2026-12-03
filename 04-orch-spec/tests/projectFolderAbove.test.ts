// A project whose remembered folder is the one above it (`…/projects` instead
// of `…/projects/democompany-services`): the build reads the project inside it.
// Before, it read all projects below through this one, and the others counted
// 0 types (same packages).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { grantAccess, intoProject, projectsInFolder, rebuild } from '../src/projects';
import type { ProjectFolder } from '../src/types';

type Tree = { [name: string]: Tree | string };

/** a folder in memory — subfolders as objects, files as text; `denied` (at any depth) throws NotAllowedError */
function dir(name: string, tree: Tree, denied: string[] = []): FileSystemDirectoryHandle {
  return {
    kind: 'directory', name,
    queryPermission: async () => 'granted',
    getDirectoryHandle: async (n: string) => {
      const sub = tree[n];
      if (denied.includes(n)) throw new DOMException(n, 'NotAllowedError');
      if (sub === undefined) throw new DOMException(n, 'NotFoundError');
      if (typeof sub === 'string') throw new DOMException(n, 'TypeMismatchError');
      return dir(n, sub, denied);
    },
    entries: async function* () {
      for (const [n, v] of Object.entries(tree)) {
        yield [n, typeof v === 'string' ? { kind: 'file', name: n, getFile: async () => ({ text: async () => v }) } : dir(n, v)];
      }
    },
  };
}

const g = globalThis as unknown as { indexedDB: unknown };
const realIndexedDb = g.indexedDB;
after(() => { g.indexedDB = realIndexedDb; });

/** IndexedDB with the remembered handles — only what getHandle needs */
function fakeIndexedDb(handles: Record<string, unknown>) {
  const request = <T>(result: T) => {
    const req: { result: T; onsuccess?: () => void } = { result };
    setTimeout(() => req.onsuccess?.());
    return req;
  };
  g.indexedDB = {
    open: () => request({
      transaction: () => {
        const tx: { oncomplete?: () => void; objectStore: () => object } = {
          objectStore: () => ({
            get: (key: string) => request(handles[key] ?? null),
            put: (value: unknown, key: string) => { handles[key] = value; setTimeout(() => tx.oncomplete?.()); },
          }),
        };
        return tx;
      },
    }),
  };
}

/** a project with one class in its own package */
const project = (name: string, cls: string): Tree => ({
  '01-domain': { src: { main: { scala: { acme: { [name]: { domain: { [`${cls}.scala`]: `package acme.${name}.domain\n\ncase class ${cls}(id: String)\n` } } } } } } },
});

const projects = dir('projects', {
  'acme-services': project('services', 'Client'),
  'acme-customer': project('customer', 'Advisor'),
  'acme-cards': project('cards', 'Card'),
});

test('a project remembered with the folder above it counts only its own types', async () => {
  const list: ProjectFolder[] = [
    { id: 'p-services', name: 'acme-services' },
    { id: 'p-customer', name: 'acme-customer' },
    { id: 'p-cards', name: 'acme-cards' },
  ];
  fakeIndexedDb({
    // services: the folder above — customer and cards: their own
    'project:p-services': projects,
    'project:p-customer': await projects.getDirectoryHandle('acme-customer'),
    'project:p-cards': await projects.getDirectoryHandle('acme-cards'),
  });
  const r = await rebuild(list, () => {});
  assert.deepEqual(r.projects.map(p => [p.name, p.types]), [['acme-services', 1], ['acme-customer', 1], ['acme-cards', 1]]);
  assert.equal(r.files, 3);
  assert.deepEqual(r.types.map(t => t.name).sort(), ['Advisor', 'Card', 'Client']);
  // each project read gets the scan time — merging with the catalog, the later scan wins
  assert.ok(r.projects.every(p => typeof p.scannedAt === 'string' && !Number.isNaN(Date.parse(p.scannedAt))));
  // and its types name the project folder the time belongs to
  assert.deepEqual([...new Set(r.types.map(t => t.source?.split('/')[0]))].sort(), ['acme-cards', 'acme-customer', 'acme-services']);
});

test('a remembered folder without a subfolder of the project name stays as it is', async () => {
  // e.g. the folder was renamed on disk — read it as before
  const renamed = dir('acme-services-old', project('services', 'Client'));
  assert.equal(await intoProject(renamed, 'acme-services'), renamed);
  const exact = dir('acme-services', project('services', 'Client'));
  assert.equal(await intoProject(exact, 'acme-services'), exact);
  const other = dir('elsewhere', { notes: 'text' });
  assert.equal(await intoProject(other, 'acme-services'), other);
});

test('a folder above other projects that the project is not in gives no folder - not all of them as this one', async () => {
  // `~/dev-a/projects` remembered for a project of `~/dev-b/projects`
  assert.equal(await intoProject(projects, 'other-core'), null);
  fakeIndexedDb({
    'project:p-core': projects,
    'project:p-services': await projects.getDirectoryHandle('acme-services'),
  });
  const r = await rebuild([{ id: 'p-core', name: 'other-core' }, { id: 'p-services', name: 'acme-services' }], () => {});
  assert.deepEqual(r.missing.map(p => p.name), ['other-core']);
  assert.deepEqual(r.projects.map(p => [p.name, p.types]), [['other-core', 0], ['acme-services', 1]]);
});

test('granting access: a remembered folder above that the project is not in is chosen anew', async () => {
  const core = dir('other-core', project('core', 'Core'));
  const handles: Record<string, unknown> = { 'project:p-core': projects };
  fakeIndexedDb(handles);
  const w = globalThis as unknown as { window?: unknown };
  const realWindow = w.window;
  w.window = { showDirectoryPicker: async () => core };
  try {
    assert.equal(await grantAccess({ project: { id: 'p-core', name: 'other-core' } }), true);
  } finally {
    w.window = realWindow;
  }
  assert.equal(handles['project:p-core'], core);
});

test('a project folder with a subfolder of its own name stays the project', async () => {
  const foo = dir('foo', { ...project('foo', 'Foo'), foo: { 'readme.txt': 'inner' } });
  assert.equal(await intoProject(foo, 'foo'), foo);
});

test('a project folder under another name stays the project, even with a subfolder of the name', async () => {
  const renamed = dir('Acme-Services', { ...project('services', 'Client'), 'acme-services': { 'readme.txt': 'inner' } });
  assert.equal(await intoProject(renamed, 'acme-services'), renamed);
});

test('a project name that is a file in the folder above keeps the folder', async () => {
  const above = dir('projects', { 'acme-services': 'a file' });
  assert.equal(await intoProject(above, 'acme-services'), above);
});

test('denied access to the project inside gives no folder, not the one above', async () => {
  const above = dir('projects', { 'acme-services': project('services', 'Client') }, ['acme-services']);
  assert.equal(await intoProject(above, 'acme-services'), null);
});

test('granting access to a project with the folder above it remembers the project inside', async () => {
  const handles: Record<string, unknown> = {};
  fakeIndexedDb(handles);
  const w = globalThis as unknown as { window?: unknown };
  const realWindow = w.window;
  w.window = { showDirectoryPicker: async () => projects };
  try {
    assert.equal(await grantAccess({ project: { id: 'p-cards', name: 'acme-cards' } }), true);
  } finally {
    w.window = realWindow;
  }
  assert.equal((handles['project:p-cards'] as FileSystemDirectoryHandle).name, 'acme-cards');
});

test('granting access fails when the project inside the folder above is denied - nothing remembered', async () => {
  const handles: Record<string, unknown> = {};
  fakeIndexedDb(handles);
  const w = globalThis as unknown as { window?: unknown };
  const realWindow = w.window;
  const above = dir('projects', { 'acme-cards': project('cards', 'Card') }, ['acme-cards']);
  w.window = { showDirectoryPicker: async () => above };
  try {
    // an id of its own: a folder chosen in the session (the test before) is remembered in memory too
    assert.equal(await grantAccess({ project: { id: 'p-denied', name: 'acme-cards' } }), false);
  } finally {
    w.window = realWindow;
  }
  assert.equal(handles['project:p-denied'], undefined);
});

test('the build also reads the generated OpenAPI of each project - not the Postman variant', async () => {
  const withApi = dir('apis', {
    'acme-services': { ...project('services', 'Client'), '03-api': { 'OpenApi.yml': 'openapi: 3.1.0\n', 'PostmanOpenApi.yml': 'openapi: 3.1.0\n' } },
    'acme-cards': project('cards', 'Card'),
  });
  fakeIndexedDb({
    'project:p-services': await withApi.getDirectoryHandle('acme-services'),
    'project:p-cards': await withApi.getDirectoryHandle('acme-cards'),
  });
  const r = await rebuild([{ id: 'p-services', name: 'acme-services' }, { id: 'p-cards', name: 'acme-cards' }], () => {});
  assert.deepEqual(r.apis.map(a => [a.project, a.name]), [['acme-services', 'OpenApi.yml']]);
  // acme-cards has no 03-api: no error
  assert.deepEqual(r.apiErrors, []);
});

test('the OpenAPI: OpenApi.yml before .yaml and .json - whatever order the folder lists them in', async () => {
  const withApi = dir('apis', {
    'acme-services': { ...project('services', 'Client'), '03-api': { 'openapi.json': '{}', 'OpenApi.yaml': 'y', 'OpenApi.yml': 'openapi: 3.1.0\n' } },
  });
  fakeIndexedDb({ 'project:p-services': await withApi.getDirectoryHandle('acme-services') });
  const r = await rebuild([{ id: 'p-services', name: 'acme-services' }], () => {});
  assert.deepEqual(r.apis.map(a => a.name), ['OpenApi.yml']);
});

test('an 03-api that cannot be read: the build goes on - the project is reported, not skipped silently', async () => {
  const withApi = dir('apis', {
    'acme-services': { ...project('services', 'Client'), '03-api': { 'OpenApi.yml': 'openapi: 3.1.0\n' } },
  }, ['03-api']);
  fakeIndexedDb({ 'project:p-services': await withApi.getDirectoryHandle('acme-services') });
  const r = await rebuild([{ id: 'p-services', name: 'acme-services' }], () => {});
  assert.deepEqual(r.apis, []);
  assert.deepEqual(r.apiErrors.map(e => [e.project, e.error.split(':')[0]]), [['acme-services', 'NotAllowedError']]);
  assert.equal(r.projects[0].types, 1);
});

test('a readable root that holds none of its projects counts as without access - one choice, not one per project', async () => {
  const list: ProjectFolder[] = [
    { id: 'w-services', name: 'acme-services', root: 'wrong' },
    { id: 'w-cards', name: 'acme-cards', root: 'wrong' },
  ];
  fakeIndexedDb({ 'root:wrong': dir('wrong', { notes: 'text' }) });
  const r = await rebuild(list, () => {});
  assert.equal(r.missing.length, 2);
  assert.deepEqual(r.rootsWithoutAccess, ['wrong']);
});

test('choosing the folder for a root: one without its projects is not remembered as that root, the right one is', async () => {
  const handles: Record<string, unknown> = {};
  fakeIndexedDb(handles);
  const w = globalThis as unknown as { window?: unknown };
  const realWindow = w.window;
  const target = { root: 'r-projects', holds: ['acme-services', 'acme-cards'] };
  try {
    w.window = { showDirectoryPicker: async () => dir('elsewhere', { notes: 'text' }) };
    let picked = '';
    assert.equal(await grantAccess(target, async d => { picked = d.name; }), true);
    assert.equal(picked, 'elsewhere');
    assert.equal(handles['root:r-projects'], undefined);
    w.window = { showDirectoryPicker: async () => projects };
    assert.equal(await grantAccess(target), true);
    assert.equal(handles['root:r-projects'], projects);
  } finally {
    w.window = realWindow;
  }
});

test('a folder further up covers every folder with projects below it - each one a root of its own', async () => {
  const handles: Record<string, unknown> = {};
  fakeIndexedDb(handles);
  const all = dir('dev', {
    'dev-acme': { 'up-projects': { 'acme-services': project('services', 'Client'), 'acme-cards': project('cards', 'Card') }, docs: { 'readme.md': 'text' } },
    'dev-other': { 'up-more': { 'other-core': project('core', 'Core') } },
    '.git': { 'up-hidden': { 'x-y': project('y', 'Y') } },
  });
  const found = await projectsInFolder(all);
  assert.deepEqual(found.map(f => [f.project.name, f.project.root]), [
    ['acme-cards', 'up-projects'], ['acme-services', 'up-projects'], ['other-core', 'up-more'],
  ]);
  assert.equal((handles['root:up-projects'] as FileSystemDirectoryHandle).name, 'up-projects');
  assert.equal((handles['root:up-more'] as FileSystemDirectoryHandle).name, 'up-more');
  // and the build reads them through these roots
  const r = await rebuild(found.map(f => f.project), () => {});
  assert.equal(r.missing.length, 0);
  assert.deepEqual(r.types.map(t => t.name).sort(), ['Card', 'Client', 'Core']);
});

test('a folder two levels up chosen for a root without access: its projects are read again', async () => {
  const handles: Record<string, unknown> = {};
  fakeIndexedDb(handles);
  const list: ProjectFolder[] = [
    { id: 'g-services', name: 'acme-services', root: 'gp-projects (2)' },
    { id: 'g-cards', name: 'acme-cards', root: 'gp-projects (2)' },
    { id: 'g-core', name: 'other-core', root: 'gp-projects (3)' },
  ];
  const all = dir('dev', {
    'dev-acme': { 'gp-projects': { 'acme-services': project('services', 'Client'), 'acme-cards': project('cards', 'Card') } },
    'dev-other': { 'gp-projects': { 'other-core': project('core', 'Core') } },
  });
  assert.equal((await rebuild(list, () => {})).missing.length, 3);
  const w = globalThis as unknown as { window?: unknown };
  const realWindow = w.window;
  w.window = { showDirectoryPicker: async () => all };
  let found: Awaited<ReturnType<typeof projectsInFolder>> = [];
  try {
    assert.equal(await grantAccess({ root: 'gp-projects (2)', holds: ['acme-services', 'acme-cards'] }, async d => { found = await projectsInFolder(d, list); }), true);
  } finally {
    w.window = realWindow;
  }
  assert.deepEqual(found.map(f => [f.project.name, f.project.root]).sort(), [
    ['acme-cards', 'gp-projects (2)'], ['acme-services', 'gp-projects (2)'], ['other-core', 'gp-projects (3)'],
  ]);
  const r = await rebuild(list, () => {});
  assert.deepEqual(r.missing.map(p => p.name), []);
});

test('a project listed under the root of another folder of the same name does not hand that folder the root', async () => {
  const handles: Record<string, unknown> = {};
  fakeIndexedDb(handles);
  const list: ProjectFolder[] = [
    { id: 'm-services', name: 'acme-services', root: 'mx-projects (2)' },
    { id: 'm-cards', name: 'acme-cards', root: 'mx-projects (2)' },
    // really lies in another folder called mx-projects
    { id: 'm-core', name: 'other-core', root: 'mx-projects (2)' },
  ];
  const acme = dir('mx-projects', { 'acme-services': project('services', 'Client'), 'acme-cards': project('cards', 'Card') });
  const other = dir('mx-projects', { 'other-core': project('core', 'Core') });
  assert.deepEqual((await projectsInFolder(acme, list)).map(f => f.project.root), ['mx-projects (2)', 'mx-projects (2)']);
  assert.deepEqual((await projectsInFolder(other, list)).map(f => f.project.root), ['mx-projects']);
  assert.equal(handles['root:mx-projects (2)'], acme);
  assert.equal(handles['root:mx-projects'], other);
});
