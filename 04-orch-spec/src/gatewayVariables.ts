// A variable set on a gateway (a retry counter `count + 1`) in the export for Camunda 7.
//
// Inside Orch Spec it is an output of the gateway step, and the diagram keeps it as
// `camunda:inputOutput`. Camunda 7 rejects that on a gateway (ENGINE-09005): only the
// export turns it into a listener `${execution.setVariable("count", …)}` — the
// specification and the stored diagram stay as they are. (A conversion from Camunda 8
// does the same, see engineConvert.)
//
// The listener runs on `start`: the conditions of the gateway already see the new value.
// Only a join of a parallel or inclusive gateway takes `end` — once, not once per branch.
// A variable is read with `execution.getVariable`: a counter that is still missing is
// null, and null counts as 0 in JUEL arithmetic — `${count}` would throw.

import type { ProcessSpec, Step } from './types';
import type { WriteIssue, WriteResult } from './bpmnWrite.ts';
import { allSteps } from './bpmn.ts';
import { C7_LABEL } from './engineLabels.ts';
import { feelBody, feelToJuel, type JuelOptions } from './feelJuel.ts';
import { appendEl, orderBpmn, prependEl, removeEl } from './xmlFormat.ts';

const CAMUNDA_NS = 'http://camunda.org/schema/1.0/bpmn';

const local = (el: Element): string => {
  const n = el.localName || el.tagName || '';
  const i = n.indexOf(':');
  return i >= 0 ? n.slice(i + 1) : n;
};
const kids = (el: Element) => Array.from(el.children);

const isGateway = (el: Element): boolean => local(el).endsWith('Gateway');

/** `start`, or `end` at a join of a parallel or inclusive gateway (see above) */
function listenerEvent(el: Element): 'start' | 'end' {
  const id = el.getAttribute('id');
  const incoming = kids(el.parentElement ?? el).filter(k => local(k) === 'sequenceFlow' && k.getAttribute('targetRef') === id).length;
  return (local(el) === 'parallelGateway' || local(el) === 'inclusiveGateway') && incoming > 1 ? 'end' : 'start';
}

/** The variable of a listener expression that is exactly one `execution.setVariable("x", …)` — null for anything else */
function assignedVariable(expression: string): string | null {
  const head = /^\s*[$#]\{\s*execution\.setVariable\(\s*(["'])([A-Za-z_][\w.-]*)\1\s*,/.exec(expression);
  if (!head) return null;
  let depth = 1, quote = '';
  for (let i = head[0].length; i < expression.length; i++) {
    const ch = expression[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return /^\s*\}\s*$/.test(expression.slice(i + 1)) ? head[2] : null;
  }
  return null;
}

/** Names that are no variable when they stand alone in JUEL */
const JUEL_WORDS = new Set(['true', 'false', 'null', 'empty', 'not', 'and', 'or', 'eq', 'ne', 'lt', 'gt', 'le', 'ge', 'div', 'mod', 'instanceof', 'execution', 'authenticatedUserId']);

/**
 * JUEL with its variables read by `execution.getVariable` (`count + 1` → `execution.getVariable("count") + 1`).
 * Only a name that stands alone: `bean.next(…)`, `JSON(…)`, `a.prop("b")` and `fn:call(…)` stay as they are.
 */
function nullSafeReads(body: string): string {
  return body.replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|(?:\.\s*)?(?:\d[\w.]*|[\p{L}_$][\p{L}\p{N}_$]*)/gu, (t, at: number) => {
    if (!/^[\p{L}_$]/u.test(t) || JUEL_WORDS.has(t)) return t;
    const alone = !/^\s*[.([]|^:[\p{L}_$][\p{L}\p{N}_$]*\(/u.test(body.slice(at + t.length));
    return alone ? `execution.getVariable("${t}")` : t;
  });
}

/** Does the JUEL read the variable — bare, as a head (`x.prop`, `x[0]`) or by `getVariable`? A text does not count. */
function reads(juel: string, name: string): boolean {
  const bare = juel.replace(/execution\.getVariable\(\s*(["'])([^"']*)\1\s*\)/g, '$2').replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/g, '""');
  return [...bare.matchAll(/(?:\.\s*)?[\p{L}_$][\p{L}\p{N}_$]*/gu)].some(m => m[0] === name);
}

/**
 * The text of an output parameter as one JUEL expression: `${…}` is its body, a text with
 * values (`${a} and ${b}`) is joined with `concat`, a fixed text is quoted. Null if it
 * cannot be read, or has a line break - JUEL knows none in a text.
 */
function parameterJuel(text: string): string | null {
  const parts: Array<{ juel: string; text: boolean }> = [];
  let rest = text;
  while (rest) {
    const at = rest.search(/[$#]\{/);
    const fixed = at < 0 ? rest : rest.slice(0, at);
    if (/[\n\r\t]/.test(fixed)) return null;
    if (fixed) parts.push({ juel: JSON.stringify(fixed), text: true });
    if (at < 0) break;
    const m = /^[$#]\{((?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^"'{}])*)\}/.exec(rest.slice(at));
    if (!m || !m[1].trim()) return null;
    parts.push({ juel: nullSafeReads(m[1].trim()), text: false });
    rest = rest.slice(at + m[0].length);
  }
  if (!parts.length) return '""';
  if (parts.length === 1) return parts[0].juel;
  const [first, ...more] = parts[0].text ? parts : [{ juel: '""', text: true }, ...parts];
  return first.juel + more.map(x => `.concat(${x.juel})`).join('');
}

/** `--` must not appear in an XML comment, nor may it end with `-` */
const commentSafe = (text: string) => text.replace(/-(?=-)/g, '- ').replace(/-$/, '- ');

/**
 * The export for Camunda 7: the outputs of a gateway as `setVariable` listeners, its
 * inputs left out (a gateway has no local scope — a comment and an issue). The value is
 * the one Orch Spec writes into the diagram, its variables read null-safe.
 * What is not taken over stays with its value in a comment. A listener that is exactly one
 * `execution.setVariable` of the variable is replaced; another one that sets it gets an issue.
 * Without any inputOutput on a gateway the XML comes back unchanged.
 */
export function gatewayOutputsAsListeners(xml: string, spec: ProcessSpec, juel: JuelOptions = {}): WriteResult {
  const issues: WriteIssue[] = [];
  if (!xml.includes('inputOutput')) return { xml, issues };
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const defs = doc.documentElement;
  if (!defs || doc.getElementsByTagName('parsererror').length) return { xml, issues };
  const steps = new Map<string, Step>(allSteps(spec.steps).map(s => [s.id, s]));
  const all = (el: Element): Element[] => kids(el).flatMap(k => [k, ...all(k)]);
  let changed = false;

  for (const el of all(defs).filter(isGateway)) {
    const ext = kids(el).find(k => local(k) === 'extensionElements');
    const io = ext ? kids(ext).find(k => local(k) === 'inputOutput' && k.namespaceURI === CAMUNDA_NS) : undefined;
    if (!ext || !io) continue;
    changed = true;
    const stepId = el.getAttribute('id') ?? '';
    const comment = (text: string) => prependEl(el, doc.createComment(` ${C7_LABEL}, nicht übernommen: ${commentSafe(text)} `) as unknown as Element);
    /** the listener to replace per variable: the first one */
    const listeners = new Map<string, Element>();
    /** the others: a second one for a variable, or written in another way (a script, a longer expression) */
    const others: string[] = [];
    for (const l of kids(ext).filter(k => local(k) === 'executionListener')) {
      const n = assignedVariable(l.getAttribute('expression') ?? '');
      if (n && !listeners.has(n)) listeners.set(n, l);
      else others.push(`${l.getAttribute('expression') ?? ''} ${l.textContent ?? ''}`);
    }
    const inputs = kids(io).filter(k => local(k) === 'inputParameter');
    const event = listenerEvent(el);
    const set: string[] = [];
    /** a parameter with its value, for the comment */
    const shown = (p: Element) => `camunda:${local(p)} name="${p.getAttribute('name') ?? ''}": ${(p.textContent ?? '').trim()}`;

    for (const p of kids(io).filter(k => local(k) === 'outputParameter')) {
      const name = p.getAttribute('name') ?? '';
      const where = `Ausgabe «${name}»`;
      const untranslatable = (reason: string) => issues.push({ stepId, where, text: `nicht nach JUEL übersetzbar: ${reason} — ${listeners.has(name) ? 'der vorhandene Listener bleibt, von Hand prüfen' : 'am Gateway nicht gesetzt'}.` });
      const text = (p.textContent ?? '').trim();
      const child = kids(p)[0];
      // a script, or FEEL the diagram could not take as JUEL: from the row of the specification
      const feel = child
        ? (local(child) === 'script' ? feelBody(steps.get(stepId)?.outputs?.find(m => m.name.trim() === name)?.expression ?? '') : null)
        : feelBody(text);
      let value: string | null = null;
      if (feel != null) {
        const r = feelToJuel(feel, { ...juel, allOptional: true });
        if (r.ok) value = r.juel;
        else untranslatable(r.reason);
      } else if (child) {
        issues.push({ stepId, where, text: `${local(child) === 'script' ? 'ein Skript' : 'eine Liste oder Map'} als Ausgabe am Gateway — nicht übernommen, ${listeners.has(name) ? 'der vorhandene Listener bleibt, von Hand prüfen' : 'von Hand als Listener umsetzen'}.` });
      } else {
        value = parameterJuel(text);
        if (value == null) untranslatable(text);
      }
      if (value == null) { comment(shown(p)); continue; }
      const expression = `\${execution.setVariable(${JSON.stringify(name)}, ${value})}`;
      const old = listeners.get(name);
      if (old) {
        old.setAttribute('expression', expression);
        old.setAttribute('event', event);
      } else {
        const l = doc.createElementNS(CAMUNDA_NS, 'camunda:executionListener');
        l.setAttribute('expression', expression);
        l.setAttribute('event', event);
        appendEl(ext, l);
      }
      set.push(name);
      if (others.some(t => t.includes(`setVariable("${name}"`) || t.includes(`setVariable('${name}'`))) {
        issues.push({ stepId, where, text: 'ein anderer Listener am Gateway setzt die Variable auch — von Hand prüfen, sonst wird sie doppelt gesetzt.' });
      }
      // an input that only passes the variable of the same name on changes nothing
      const missing = inputs.filter(i => (i.textContent ?? '').replace(/\s/g, '') !== `\${${i.getAttribute('name')}}`)
        .map(i => i.getAttribute('name') ?? '').filter(n => reads(value, n));
      if (missing.length) {
        issues.push({ stepId, where, text: `liest die Eingabe ${missing.map(n => `«${n}»`).join(', ')}, die es am Gateway in ${C7_LABEL} nicht gibt — den Wert von Hand einsetzen.` });
      }
    }
    for (const p of inputs) comment(shown(p));
    const ins = inputs.map(p => p.getAttribute('name') ?? '');
    if (ins.length) issues.push({ stepId, where: 'Mapping', text: `Eingabe ${ins.map(n => `«${n}»`).join(', ')} nicht übernommen — ein Gateway hat in ${C7_LABEL} keine lokalen Variablen.` });
    if (set.length) issues.push({ stepId, where: 'Mapping', text: `Ausgabe ${set.map(n => `«${n}»`).join(', ')} als ${event === 'end' ? 'End' : 'Start'}-Listener — ${C7_LABEL} erlaubt am Gateway kein Output-Mapping.` });
    removeEl(io);
    if (!kids(ext).length) removeEl(ext);
  }

  if (!changed) return { xml, issues };
  orderBpmn(doc);
  let out = new XMLSerializer().serializeToString(doc);
  const decl = /^<\?xml[^>]*\?>/.exec(xml)?.[0];
  if (decl && !out.startsWith('<?xml')) out = `${decl}\n${out}`;
  return { xml: out.replace(/^(<\?xml[^>]*\?>)(?!\n)/, '$1\n'), issues };
}
