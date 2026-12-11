// The width of the page: a preference of the reader - kept in the browser (localStorage) for all pages.
// index.css takes it from the variable --docs-width (class docs-width); the script in index.html sets it
// before the first paint (the same values - see width.test.ts).

export const WIDTH_KEY = 'docs.width';
export const WIDTHS = {normal: '80rem', wide: '100rem', full: '100%'} as const;
export type Width = keyof typeof WIDTHS;
export const WIDTH_LABELS: Record<Width, string> = {normal: 'normal', wide: 'wide', full: 'full window width'};
const WIDTH_ORDER: Width[] = ['normal', 'wide', 'full'];

/** The next width of the button: normal → wide → full → normal. */
export const nextWidth = (width: Width): Width => WIDTH_ORDER[(WIDTH_ORDER.indexOf(width) + 1) % WIDTH_ORDER.length];

/** The width of a stored value - anything else is normal. */
export const widthOf = (value: string | null): Width => (value === 'wide' || value === 'full' ? value : 'normal');

export function storedWidth(storage: Pick<Storage, 'getItem'> = localStorage): Width {
  try {
    return widthOf(storage.getItem(WIDTH_KEY));
  } catch {
    return 'normal';
  }
}

/** Shows the width (the CSS variable) and keeps it - normal is the default, so nothing is kept for it. */
export function applyWidth(
  width: Width,
  root: Pick<HTMLElement, 'style'> = document.documentElement,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
) {
  if (width === 'normal') root.style.removeProperty('--docs-width');
  else root.style.setProperty('--docs-width', WIDTHS[width]);
  try {
    if (width === 'normal') storage.removeItem(WIDTH_KEY);
    else storage.setItem(WIDTH_KEY, width);
  } catch {} // without storage the choice holds until the page is loaded again
}
