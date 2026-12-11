import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {applyWidth, nextWidth, storedWidth, WIDTH_KEY, WIDTHS, widthOf} from './width';

const memoryStorage = (values: Record<string, string> = {}) => ({
  values,
  getItem: (key: string) => values[key] ?? null,
  setItem: (key: string, value: string) => void (values[key] = value),
  removeItem: (key: string) => void delete values[key],
});

const fakeRoot = () => {
  const props: Record<string, string> = {};
  return {
    props,
    style: {
      setProperty: (name: string, value: string) => void (props[name] = value),
      removeProperty: (name: string) => void delete props[name],
    } as unknown as CSSStyleDeclaration,
  };
};

describe('width', () => {
  it('cycles normal → wide → full → normal', () => {
    expect(nextWidth('normal')).toBe('wide');
    expect(nextWidth('wide')).toBe('full');
    expect(nextWidth('full')).toBe('normal');
  });
  it('reads only the known values - anything else is normal', () => {
    expect(widthOf('wide')).toBe('wide');
    expect(widthOf('full')).toBe('full');
    for (const other of [null, 'normal', 'constructor', 'toString', '']) expect(widthOf(other)).toBe('normal');
    expect(storedWidth(memoryStorage({[WIDTH_KEY]: 'full'}))).toBe('full');
  });
  it('sets the variable and keeps the choice - normal removes both', () => {
    const storage = memoryStorage();
    const root = fakeRoot();
    applyWidth('wide', root, storage);
    expect(root.props['--docs-width']).toBe(WIDTHS.wide);
    expect(storage.values[WIDTH_KEY]).toBe('wide');
    applyWidth('normal', root, storage);
    expect(root.props).toEqual({});
    expect(storage.values).toEqual({});
  });
});

describe('the script in index.html', () => {
  const html = fs.readFileSync(path.resolve(import.meta.dirname, '../index.html'), 'utf-8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  const run = (stored: string | null) => {
    const root = fakeRoot();
    const document = {documentElement: {dataset: {}, style: root.style}};
    new Function('localStorage', 'document', script)(memoryStorage(stored === null ? {} : {[WIDTH_KEY]: stored}), document);
    return root.props['--docs-width'];
  };

  it('sets the same widths before the first paint as width.ts', () => {
    expect(run('wide')).toBe(WIDTHS.wide);
    expect(run('full')).toBe(WIDTHS.full);
  });
  it('sets nothing for normal, nothing kept or an unknown value', () => {
    for (const other of ['normal', null, 'constructor', 'toString']) expect(run(other)).toBeUndefined();
  });
});
