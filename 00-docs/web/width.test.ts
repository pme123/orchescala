import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {WIDTHS} from './App';

describe('page width', () => {
  it('index.html sets the same widths before the first paint as App.tsx', () => {
    const html = fs.readFileSync(path.resolve(import.meta.dirname, '../index.html'), 'utf-8');
    expect(html).toContain(`{wide: '${WIDTHS.wide}', full: '${WIDTHS.full}'}`);
  });
});
