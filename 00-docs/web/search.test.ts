import {describe, expect, it} from 'vitest';
import {allDocs, type Doc} from './docs';
import {renderDoc} from './markdown';
import {
  highlightParts,
  search,
  SEARCH_LIMIT,
  searchIndex,
  type SearchSection,
  sectionsOf,
  snippetOf,
  termsOf,
} from './search';

let n = 0;
const docOf = (markdown: string, title = 'Page'): Doc => ({
  id: `test/search${n++}`,
  dir: 'test',
  title,
  description: '',
  markdown,
});

const headingIdsOf = (doc: Doc) => sectionsOf(doc).flatMap(s => (s.headingId ? [s.headingId] : []));

describe('sectionsOf', () => {
  const doc = docOf(
    [
      '# Worker',
      'Intro text about workers.',
      '## Custom Worker',
      'Runs **custom** code.',
      '```scala',
      'val x = ZIO.succeed(1)',
      '```',
      '## Custom Worker',
      'The same heading again.',
      '<details><summary>More</summary>',
      '<h3>Hidden Chapter</h3>',
      '<p>Text in raw HTML.</p>',
      '</details>',
      '',
      '| a | b |',
      '|---|---|',
      '| cell1 | cell2 |',
    ].join('\n'),
    'Worker',
  );
  const sections = sectionsOf(doc);

  it('splits a page into its chapters - the text above the first chapter has no anchor', () => {
    expect(sections.map(s => s.heading)).toEqual(['Worker', 'Custom Worker', 'Custom Worker', 'Hidden Chapter']);
    expect(sections[0].headingId).toBeUndefined();
    expect(sections[0].text).toBe('Intro text about workers.');
  });
  it('has the code of the page too', () => {
    expect(sections[1].text).toContain('ZIO.succeed(1)');
  });
  it('starts a chapter at a heading in raw HTML', () => {
    expect(sections[3].text).toContain('Text in raw HTML.');
    expect(sections[2].text).not.toContain('Text in raw HTML.');
  });
  it('keeps the words of table cells apart', () => {
    expect(sections[3].text).toContain('cell1 cell2');
  });
  it('has the heading ids of the rendered page - duplicates with their suffix', () => {
    expect(headingIdsOf(doc)).toEqual(['custom-worker', 'custom-worker-1', 'hidden-chapter']);
    expect(renderDoc(doc).ids).toEqual(expect.arrayContaining(headingIdsOf(doc)));
  });
});

describe('searchIndex', () => {
  it('links only to anchors the rendered pages have', () => {
    const idsOf = new Map(allDocs.map(doc => [doc.id, renderDoc(doc).ids]));
    for (const s of searchIndex()) {
      if (s.headingId) expect(idsOf.get(s.doc.id), `${s.doc.id}#${s.headingId}`).toContain(s.headingId);
    }
  });
});

const section = (heading: string, text: string, title = 'Page', headingId?: string): SearchSection => ({
  doc: docOf('', title),
  heading,
  headingId: headingId ?? heading.toLowerCase().replace(/\s+/g, '-'),
  text,
});

describe('search', () => {
  const sections = [
    section('Mocking', 'A service worker can be mocked with a mock.'),
    section('Service Worker', 'Calls a REST API.', 'Workers'),
    section('Custom Worker', 'Runs your service code.', 'Workers'),
    section('Simulation', 'Nothing about it.'),
  ];

  it('finds nothing for an empty query', () => {
    expect(search('   ', sections)).toEqual({hits: [], total: 0});
  });
  it('finds the chapters with all words - a match in the heading first', () => {
    const {hits, total} = search('service worker', sections);
    expect(total).toBe(3);
    expect(hits[0].section.heading).toBe('Service Worker');
    expect(hits.map(h => h.section.heading).sort()).toEqual(['Custom Worker', 'Mocking', 'Service Worker']);
  });
  it('links to the anchor of the chapter', () => {
    const [hit] = search('rest', sections).hits;
    expect(hit.href).toMatch(/\/test\/search\d+\/#service-worker$/);
  });
  it('ignores the case', () => {
    expect(search('SERVICE', sections).total).toBe(search('service', sections).total);
  });
  it('shows at most the limit - and counts all hits', () => {
    const many = Array.from({length: SEARCH_LIMIT + 5}, (_, i) => section(`Chapter ${i}`, 'worker'));
    const {hits, total} = search('worker', many);
    expect(hits.length).toBe(SEARCH_LIMIT);
    expect(total).toBe(SEARCH_LIMIT + 5);
  });
  it('counts the page title once at the top of a page', () => {
    const top: SearchSection = {doc: docOf('', 'Gateway'), heading: 'Gateway', text: 'intro'};
    const chapter = section('Gateway Routes', 'intro', 'Gateway');
    expect(search('gateway', [top, chapter]).hits[0].section).toBe(chapter);
  });
  it('finds nothing for a word that is nowhere', () => {
    expect(search('xyzzy', sections).total).toBe(0);
  });
});

describe('snippetOf', () => {
  const words = (prefix: string, count: number) => Array.from({length: count}, (_, i) => `${prefix}${i}`).join(' ');

  it('shows the text around a match in the middle', () => {
    const snippet = snippetOf(`${words('a', 60)} the match is here ${words('b', 60)}`, ['match']);
    expect(snippet).toContain('the match is here');
    expect(snippet.startsWith('… ')).toBe(true);
    expect(snippet.endsWith(' …')).toBe(true);
  });
  it('shows a match at the start', () => {
    const snippet = snippetOf(`match ${words('b', 80)}`, ['match']);
    expect(snippet.startsWith('match ')).toBe(true);
    expect(snippet.endsWith(' …')).toBe(true);
  });
  it('shows a match near the end - with a full snippet before it', () => {
    const snippet = snippetOf(`${words('a', 80)} the last match`, ['match']);
    expect(snippet.endsWith('the last match')).toBe(true);
    expect(snippet.length).toBeGreaterThan(150);
  });
  it('cuts at words only', () => {
    const text = `${words('a', 40)} match ${words('b', 40)}`;
    const snippet = snippetOf(text, ['match']).replace(/^… | …$/g, '');
    for (const word of snippet.split(' ')) expect(text.split(' ')).toContain(word);
  });
  it('starts at the beginning for a match in the heading only', () => {
    expect(snippetOf('short text', ['nothing'])).toBe('short text');
  });
});

describe('termsOf', () => {
  it('splits into distinct lower case words', () => {
    expect(termsOf('  Worker  worker Mocking ')).toEqual(['worker', 'mocking']);
  });
});

describe('highlightParts', () => {
  it('marks the matches at the odd indexes, in any case', () => {
    expect(highlightParts('The Service worker', ['service', 'worker'])).toEqual(['The ', 'Service', ' ', 'worker', '']);
  });
  it('marks what search finds - the longest term first', () => {
    expect(highlightParts('workers', ['work', 'workers'])).toEqual(['', 'workers', '']);
  });
  it('leaves a text without match whole', () => {
    expect(highlightParts('nothing', ['xyz'])).toEqual(['nothing']);
  });
});
