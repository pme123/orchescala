// Full-text search over all pages: each page is split into its chapters (h1 - h4), so a hit
// leads to the heading it is under. The index is built in the browser on the first search.
import type {Element, Root, RootContent} from 'hast';
import {toString} from 'hast-util-to-string';
import rehypeRaw from 'rehype-raw';
import rehypeSlug from 'rehype-slug';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import {unified} from 'unified';
import {allDocs, type Doc, docUrl} from './docs';
import {remarkMdoc} from './markdown';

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

const isHeading = (node: RootContent): node is Element =>
  node.type === 'element' && /^h[1-4]$/.test(node.tagName) && typeof node.properties.id === 'string';

const clean = (text: string) =>
  text
    .replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The chapters of a page - with the same heading ids as the rendered page (rehype-slug). */
export function sectionsOf(doc: Doc): SearchSection[] {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdoc)
    .use(remarkRehype, {allowDangerousHtml: true})
    .use(rehypeRaw)
    .use(rehypeSlug);
  const tree = processor.runSync(processor.parse(doc.markdown)) as Root;
  const sections: SearchSection[] = [];
  let current: SearchSection = {doc, heading: doc.title, text: ''};
  const parts: string[] = [];
  const close = () => {
    current.text = clean(parts.join(' '));
    if (current.text || current.headingId) sections.push(current);
    parts.length = 0;
  };
  for (const node of tree.children) {
    if (isHeading(node)) {
      close();
      // the h1 is the title of the page - its text belongs to the top of the page
      current =
        node.tagName === 'h1'
          ? {doc, heading: doc.title, text: ''}
          : {doc, headingId: node.properties.id as string, heading: clean(toString(node)), text: ''};
    } else parts.push(toString(node));
  }
  close();
  return sections;
}

let index: SearchSection[] | undefined;

/** All chapters of all pages, in the order of the navigation. */
export const searchIndex = (): SearchSection[] => (index ??= allDocs.flatMap(sectionsOf));

/** The words of a query, lower case. */
export const termsOf = (query: string): string[] => [
  ...new Set(
    query
      .toLowerCase()
      .split(/\s+/)
      .filter(t => t.length > 0),
  ),
];

const count = (text: string, term: string) => {
  let n = 0;
  for (let i = text.indexOf(term); i >= 0 && n < 10; i = text.indexOf(term, i + term.length)) n++;
  return n;
};

const startsWord = (text: string, term: string) =>
  new RegExp(`(^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(text);

/** The text around the first match: about 180 characters, cut at words. */
export function snippetOf(text: string, terms: string[], length = 180): string {
  const lower = text.toLowerCase();
  const first = Math.min(...terms.map(t => lower.indexOf(t)).filter(i => i >= 0));
  const at = Number.isFinite(first) ? first : 0;
  let start = Math.max(0, at - 50);
  if (start > 0) {
    const space = text.indexOf(' ', start);
    start = space >= 0 && space < at ? space + 1 : start;
  }
  let end = Math.min(text.length, start + length);
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    end = space > at ? space : end;
  }
  return (start > 0 ? '… ' : '') + text.slice(start, end) + (end < text.length ? ' …' : '');
}

/**
 * The chapters that contain all words of the query, the best first: matches in the page title
 * and the heading count most, then a match of the whole query, the start of a word and how often it occurs.
 */
export function search(query: string, sections = searchIndex(), limit = 50): SearchHit[] {
  const terms = termsOf(query);
  if (terms.length === 0) return [];
  const phrase = query.trim().toLowerCase().replace(/\s+/g, ' ');
  const hits: SearchHit[] = [];
  sections.forEach((section, order) => {
    const title = section.doc.title.toLowerCase();
    const heading = section.heading.toLowerCase();
    const text = section.text.toLowerCase();
    if (!terms.every(t => title.includes(t) || heading.includes(t) || text.includes(t))) return;
    let score = 0;
    for (const t of terms) {
      if (heading.includes(t)) score += startsWord(heading, t) ? 12 : 8;
      if (title.includes(t)) score += 6;
      if (text.includes(t)) score += Math.min(count(text, t), 5) + (startsWord(text, t) ? 2 : 0);
    }
    if (terms.length > 1 && (heading.includes(phrase) || text.includes(phrase))) score += 10;
    // the top of a page is a good hit for words of its title
    if (!section.headingId && terms.every(t => title.includes(t))) score += 5;
    score -= order / 10_000; // equal scores: in the order of the navigation
    const href = docUrl(section.doc.id) + (section.headingId ? `#${section.headingId}` : '');
    hits.push({section, href, snippet: snippetOf(section.text, terms), score});
  });
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
