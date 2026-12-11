import {describe, expect, it} from 'vitest';
import {allDocs, findDoc} from './docs';
import {renderDoc} from './markdown';
import {search, searchIndex, sectionsOf, snippetOf, termsOf} from './search';

describe('sectionsOf', () => {
  const worker = findDoc('functionalityDsls/worker')!;
  const sections = sectionsOf(worker);

  it('splits a page into its chapters', () => {
    expect(sections.map(s => s.heading)).toEqual(expect.arrayContaining(['Custom Worker', 'Service Worker', 'apiUri']));
  });
  it('the text above the first chapter has no anchor', () => {
    expect(sections[0].headingId).toBeUndefined();
    expect(sections[0].heading).toBe(worker.title);
  });
  it('uses the heading ids of the rendered page', () => {
    for (const doc of allDocs) {
      const ids = renderDoc(doc).ids;
      for (const s of sectionsOf(doc)) if (s.headingId) expect(ids, `${doc.id}#${s.headingId}`).toContain(s.headingId);
    }
  });
  it('has the code of the page too', () => {
    expect(searchIndex().some(s => s.text.includes('ZIO'))).toBe(true);
  });
});

describe('search', () => {
  it('finds nothing for an empty query', () => {
    expect(search('   ')).toEqual([]);
  });
  it('finds chapters with all words, the heading first', () => {
    const hits = search('service worker');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].section.heading.toLowerCase()).toContain('service worker');
    for (const hit of hits) {
      const all = `${hit.section.doc.title} ${hit.section.heading} ${hit.section.text}`.toLowerCase();
      expect(all).toContain('service');
      expect(all).toContain('worker');
    }
  });
  it('links to the anchor of the chapter', () => {
    const hit = search('apiUri').find(h => h.section.heading === 'apiUri')!;
    expect(hit.href).toBe('/orchescala/functionalityDsls/worker/#apiuri');
  });
  it('ignores the case', () => {
    expect(search('SIMULATION').length).toBe(search('simulation').length);
  });
  it('finds nothing for a word that is nowhere', () => {
    expect(search('xyzzy-not-in-the-docs')).toEqual([]);
  });
});

describe('snippetOf', () => {
  const text = 'a '.repeat(100) + 'the match is here ' + 'b '.repeat(100);
  it('shows the text around the match', () => {
    const snippet = snippetOf(text, ['match']);
    expect(snippet).toContain('the match is here');
    expect(snippet.startsWith('… ')).toBe(true);
    expect(snippet.endsWith(' …')).toBe(true);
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
