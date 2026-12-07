// The log of a failed step, for the dialog of the run: the colours a terminal would show, and the
// addresses in it as links. sbt and the simulations write ANSI escape sequences - shown as text they
// are noise («[31m»). Pure, without React: the dialog renders the parts.

export type LogColor = 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'gray';
export type LogPart = { text: string; color?: LogColor; bold?: boolean; href?: string };

type Style = { color?: LogColor; bold?: boolean };

/** A control sequence of a terminal: ESC [ parameters, one final letter. «m» sets the style (SGR),
  * everything else moves the cursor or clears - nothing to show. */
const CONTROL = /\u001b\[([0-9;?]*)([@-~])/g;

/** The foreground colours, normal (30-37) and bright (90-97). Black and white are the text colour
  * of the dialog - on its background they would be unreadable in one of the two themes. */
const COLOR: Record<number, LogColor> = {
  31: 'red', 32: 'green', 33: 'yellow', 34: 'blue', 35: 'magenta', 36: 'cyan',
  90: 'gray', 91: 'red', 92: 'green', 93: 'yellow', 94: 'blue', 95: 'magenta', 96: 'cyan',
};
const NO_COLOR = new Set([30, 37, 39, 97]);

const without = <K extends keyof Style>(style: Style, key: K): Style =>
  Object.fromEntries(Object.entries(style).filter(([k]) => k !== key)) as Style;

function styled(style: Style, params: string): Style {
  const codes = (params === '' ? '0' : params).split(';').map(Number);
  // 38 and 48 take arguments (256 colours, RGB) - their numbers are no codes of their own
  if (codes.some(n => n === 38 || n === 48)) return style;
  return codes.reduce<Style>((s, n) =>
    n === 0 ? {}
      : n === 1 ? { ...s, bold: true }
      : n === 22 ? without(s, 'bold')
      : NO_COLOR.has(n) ? without(s, 'color')
      : COLOR[n] ? { ...s, color: COLOR[n] }
      : s, style);
}

const part = (text: string, style: Style): LogPart[] => (text ? [{ text, ...style }] : []);

/** The text in parts of one style - the escape sequences are gone. */
export function ansiParts(log: string): LogPart[] {
  const read = [...log.matchAll(CONTROL)].reduce<{ parts: LogPart[]; style: Style; at: number }>((acc, m) => ({
    parts: [...acc.parts, ...part(log.slice(acc.at, m.index), acc.style)],
    style: m[2] === 'm' ? styled(acc.style, m[1]) : acc.style,
    at: m.index + m[0].length,
  }), { parts: [], style: {}, at: 0 });
  return [...read.parts, ...part(log.slice(read.at), read.style)];
}

const ADDRESS = /https?:\/\/[^\s<>"'`]+/g;
/** What ends a sentence or closes a bracket around an address is not part of it. */
const AFTER = /[)\]}.,;:!?]+$/;

function linked({ text, ...style }: LogPart): LogPart[] {
  const read = [...text.matchAll(ADDRESS)].reduce<{ parts: LogPart[]; at: number }>((acc, m) => {
    const href = m[0].replace(AFTER, '');
    return {
      parts: [...acc.parts, ...part(text.slice(acc.at, m.index), style), { ...style, text: href, href }],
      at: m.index + href.length,
    };
  }, { parts: [], at: 0 });
  return [...read.parts, ...part(text.slice(read.at), style)];
}

/** The log for the dialog: parts with their colour, the addresses (http, https) as links. */
export const logParts = (log: string): LogPart[] => ansiParts(log).flatMap(linked);
