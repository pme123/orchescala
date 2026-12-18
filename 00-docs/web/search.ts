// Full-text search over all pages: each page is split into its chapters (h1 - h4), so a hit
// leads to the heading it is under. The index is built once, in the browser (see App.tsx).
import type {Element, Root, RootContent} from 'hast';
import {toString} from 'hast-util-to-string';
import {allDocs, type Doc, docUrl} from './docs';
import {baseProcessor} from './markdown';

/** A chapter of a page: the text from its heading to the next heading. */
export type SearchSection = {
  doc: Doc;
  /** the anchor of the heading - none for the text above the first chapter */
  headingId?: string;
  heading: string;
  text: string;
};

export type SearchHit = {
  section: SearchSection;
  href: string;
  /** the part of the text around the first match */
  snippet: string;
  score: number;
};

/** The most hits shown. */
export const SEARCH_LIMIT = 50;

const isHeading = (node: Root | RootContent): boolean =>
  node.type === 'element' && /^h[1-4]$/.test(node.tagName) && typeof node.properties.id === 'string';

const clean = (text: string) =>
  text
    .replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The chapters of a page, with the heading ids of the rendered page (the same processor - markdown.tsx).
 * Headings in raw HTML (`<details>` …) start a chapter too.
 */
export function sectionsOf(doc: Doc): SearchSection[] {
  const processor = baseProcessor();
  const tree = processor.runSync(processor.parse(doc.markdown)) as Root;
  const sections: SearchSection[] = [];
  let current: SearchSection = {doc, heading: doc.title, text: ''};
  const parts: string[] = [];
  const close = () => {
    current.text = clean(parts.join(''));
    if (current.text || current.headingId) sections.push(current);
    parts.length = 0;
  };
  const walk = (node: Root | RootContent) => {
    if (isHeading(node)) {
      const heading = node as Element;
      close();
      // the h1 is the title of the page - its text belongs to the top of the page
      current =
        heading.tagName === 'h1'
          ? {doc, heading: doc.title, text: ''}
          : {doc, headingId: heading.properties.id as string, heading: clean(toString(heading)), text: ''};
    } else if (node.type === 'text') parts.push(node.value);
    else if ('children' in node) {
      node.children.forEach(walk);
      if (node.type === 'element') parts.push(' '); // words of two blocks or cells stay apart
    }
  };
  walk(tree);
  close();
  return sections;
}

let index: SearchSection[] | undefined;

/** All chapters of all pages, in the order of the navigation - built on the first call. */
export const searchIndex = (): SearchSection[] => (index ??= allDocs.flatMap(sectionsOf));

/** Whether the index is built - the dialog shows "loading" until then instead of blocking. */
export const isSearchIndexReady = () => index !== undefined;

/**
 * Builds the index when the browser is idle (after the page is shown) - so neither the page nor the
 * first search waits for it.
 */
export function prepareSearchIndex() {
  if (index || typeof window === 'undefined') return;
  const build = () => void searchIndex();
  if ('requestIdleCallback' in window) window.requestIdleCallback(build, {timeout: 2000});
  else setTimeout(build, 200);
}

/** The words of a query, lower case. */
export const termsOf = (query: string): string[] => [
  ...new Set(
    query
      .toLowerCase()
      .split(/\s+/)
      .filter(t => t.length > 0),
  ),
];

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The text in parts, the matches of the terms at the odd indexes - the same matches as `search`
 * (lower case `includes`), so a hit always shows its words marked.
 */
export function highlightParts(text: string, terms: string[]): string[] {
  const lower = text.toLowerCase();
  // the same length after toLowerCase (not so for a few letters like İ): the positions are the same
  if (lower.length !== text.length || terms.length === 0) return [text];
  const parts: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; ) {
    const term = terms.filter(t => lower.startsWith(t, i)).sort((a, b) => b.length - a.length)[0];
    if (term) {
      parts.push(text.slice(from, i), text.slice(i, i + term.length));
      i += term.length;
      from = i;
    } else i++;
  }
  parts.push(text.slice(from));
  return parts;
}

const count = (text: string, term: string) => {
  let n = 0;
  for (let i = text.indexOf(term); i >= 0 && n < 10; i = text.indexOf(term, i + term.length)) n++;
  return n;
};

/** The text around the first match: about `length` characters, cut at words - the match is always in it. */
export function snippetOf(text: string, terms: string[], length = 180): string {
  const lower = text.toLowerCase();
  const matches = terms.map(t => ({at: lower.indexOf(t), length: t.length})).filter(m => m.at >= 0);
  const first = matches.sort((a, b) => a.at - b.at)[0] ?? {at: 0, length: 0};
  const matchEnd = first.at + first.length;
  // 50 characters before the match - less if the match is near the end, so the snippet is still full
  let start = Math.max(0, Math.min(first.at - 50, text.length - length));
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space >= 0 && space < first.at) start = space + 1;
  }
  let end = Math.max(Math.min(text.length, start + length), matchEnd);
  if (end < text.length) {
    const before = text.lastIndexOf(' ', end);
    const after = text.indexOf(' ', end);
    end = before >= matchEnd ? before : after < 0 ? text.length : after;
  }
  return (start > 0 ? '… ' : '') + text.slice(start, end) + (end < text.length ? ' …' : '');
}

/**
 * The chapters that contain all words of the query, the best first: matches in the heading and the
 * page title count most, then a match of the whole query, the start of a word and how often it occurs.
 * `total` is the number of all hits, `hits` the best `limit` of them.
 */
export function search(
  query: string,
  sections = searchIndex(),
  limit = SEARCH_LIMIT,
): {hits: SearchHit[]; total: number} {
  const terms = termsOf(query);
  if (terms.length === 0) return {hits: [], total: 0};
  const wordStarts = terms.map(t => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(t)}`, 'u'));
  const phrase = query.trim().toLowerCase().replace(/\s+/g, ' ');
  const hits: {section: SearchSection; score: number}[] = [];
  sections.forEach((section, order) => {
    const title = section.doc.title.toLowerCase();
    const heading = section.heading.toLowerCase();
    const text = section.text.toLowerCase();
    if (!terms.every(t => title.includes(t) || heading.includes(t) || text.includes(t))) return;
    let score = 0;
    terms.forEach((t, i) => {
      // the top of a page has the page title as its heading - counted once, as title
      if (section.headingId && heading.includes(t)) score += wordStarts[i].test(heading) ? 12 : 8;
      if (title.includes(t)) score += 6;
      if (text.includes(t)) score += Math.min(count(text, t), 5) + (wordStarts[i].test(text) ? 2 : 0);
    });
    if (terms.length > 1 && (heading.includes(phrase) || text.includes(phrase))) score += 10;
    // the top of a page is a good hit for words of its title
    if (!section.headingId && terms.every(t => title.includes(t))) score += 5;
    score -= order / 10_000; // equal scores: in the order of the navigation
    hits.push({section, score});
  });
  const best = hits.sort((a, b) => b.score - a.score).slice(0, limit);
  return {
    // the link and the snippet only for the hits shown
    hits: best.map(({section, score}) => ({
      section,
      score,
      href: docUrl(section.doc.id) + (section.headingId ? `#${section.headingId}` : ''),
      snippet: snippetOf(section.text, terms),
    })),
    total: hits.length,
  };
}
