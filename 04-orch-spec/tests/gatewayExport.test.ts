// A variable set on a gateway: inside Orch Spec an output of the step (the diagram keeps
// it as camunda:inputOutput); only the export for Camunda 7 turns it into a listener -
// Camunda 7 rejects an inputOutput on a gateway (ENGINE-09005).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { allSteps, importBpmn } from '../src/bpmn';
import { writeBpmn } from '../src/bpmnWrite';
import { C7_LABEL } from '../src/engineLabels';
import { exportBpmnFor } from '../src/exporters';
import type { ProcessSpec, Step } from '../src/types';
import { installXmlNamespaces } from './xmlNamespaces';

const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= class { serializeToString(doc: { toString(): string }) { return doc.toString(); } };
installXmlNamespaces();

/** start → gateway `gw` → task → end; `join`: a second start also flows into the gateway */
const c7 = (gatewayExt: string, opts: { kind?: string; join?: boolean } = {}) => {
  const kind = opts.kind ?? 'exclusiveGateway';
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" xmlns:modeler="http://camunda.org/schema/modeler/1.0" modeler:executionPlatform="Camunda Platform" id="d" targetNamespace="x">
  <bpmn:process id="acme-demo-processV1" isExecutable="true">
    <bpmn:startEvent id="s"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    ${opts.join ? '<bpmn:startEvent id="s2"><bpmn:outgoing>f0</bpmn:outgoing></bpmn:startEvent><bpmn:sequenceFlow id="f0" sourceRef="s2" targetRef="gw" />' : ''}
    <bpmn:${kind} id="gw" name="Check">${gatewayExt ? `<bpmn:extensionElements>${gatewayExt}</bpmn:extensionElements>` : ''}<bpmn:incoming>f1</bpmn:incoming>${opts.join ? '<bpmn:incoming>f0</bpmn:incoming>' : ''}<bpmn:outgoing>f2</bpmn:outgoing></bpmn:${kind}>
    <bpmn:serviceTask id="t" name="Work" camunda:type="external" camunda:topic="acme-work"><bpmn:incoming>f2</bpmn:incoming><bpmn:outgoing>f3</bpmn:outgoing></bpmn:serviceTask>
    <bpmn:endEvent id="e"><bpmn:incoming>f3</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="s" targetRef="gw" />
    <bpmn:sequenceFlow id="f2" sourceRef="gw" targetRef="t" />
    <bpmn:sequenceFlow id="f3" sourceRef="t" targetRef="e" />
  </bpmn:process>
</bpmn:definitions>`;
};
const LISTENER = '<camunda:executionListener expression="${execution.setVariable(&#34;count&#34;, execution.getVariable(&#34;count&#34;) + 1)}" event="start" />';
const COUNT = { name: 'count', expression: '= count + 1' };

const parse = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml') as unknown as Document;
const gwOf = (xml: string) => Array.from(parse(xml).querySelectorAll('*')).find(e => e.getAttribute('id') === 'gw');
const tagged = (el: Element | undefined, tag: string) => Array.from(el?.querySelectorAll('*') ?? []).filter(e => e.tagName === tag);
/** the listeners on the gateway, as the engine reads them */
const listeners = (xml: string) => tagged(gwOf(xml), 'camunda:executionListener').map(l => `${l.getAttribute('event')}: ${l.getAttribute('expression')}`);
const comments = (xml: string) => [...xml.matchAll(/<!--([\s\S]*?)-->/g)].map(m => m[1].trim());
const specOf = (xml: string): ProcessSpec => importBpmn(xml, 'p.bpmn').spec;
/** the spec with these rows on the gateway */
const withRows = (spec: ProcessSpec, rows: Pick<Step, 'inputs' | 'outputs'>): ProcessSpec => {
  const copy = structuredClone(spec);
  Object.assign(allSteps(copy.steps).find(s => s.id === 'gw')!, rows);
  return copy;
};
/** the diagram as Orch Spec keeps it, and its export for Camunda 7 */
const both = (xml: string, rows: Pick<Step, 'inputs' | 'outputs'>) => {
  const spec = withRows(specOf(xml), rows);
  return { internal: writeBpmn(xml, spec), exported: exportBpmnFor(spec, xml, 'c7') };
};

test('inside Orch Spec the output stays an inputOutput - only the export changes it', () => {
  const { internal } = both(c7(''), { outputs: [COUNT] });
  assert.equal(tagged(gwOf(internal.xml), 'camunda:outputParameter')[0]?.getAttribute('name'), 'count', internal.xml);
  assert.deepEqual(listeners(internal.xml), []);
});

test('export C7: an output on a gateway becomes a start listener - null-safe, the inputOutput goes', () => {
  const { exported } = both(c7(''), { outputs: [COUNT] });
  assert.deepEqual(tagged(gwOf(exported.xml), 'camunda:inputOutput'), [], exported.xml);
  assert.deepEqual(listeners(exported.xml), ['start: ${execution.setVariable("count", execution.getVariable("count") + 1)}']);
  assert.ok(exported.issues.some(i => i.stepId === 'gw' && i.text.startsWith('Ausgabe «count» als Start-Listener')), JSON.stringify(exported.issues));
});

test('export C7: a listener for the same variable is replaced - not doubled', () => {
  const { exported } = both(c7(LISTENER), { outputs: [{ name: 'count', expression: '= count + 2' }] });
  assert.deepEqual(listeners(exported.xml), ['start: ${execution.setVariable("count", execution.getVariable("count") + 2)}']);
});

test('export C7: a join of a parallel gateway - an end listener', () => {
  const { exported } = both(c7('', { kind: 'parallelGateway', join: true }), { outputs: [COUNT] });
  assert.deepEqual(listeners(exported.xml).map(l => l.split(':')[0]), ['end']);
});

test('export C7: an input on a gateway is left out - a comment and an issue', () => {
  const { exported } = both(c7(''), { inputs: [{ name: 'limit', expression: '= 3' }], outputs: [COUNT] });
  assert.deepEqual(tagged(gwOf(exported.xml), 'camunda:inputOutput'), [], exported.xml);
  assert.deepEqual(comments(exported.xml), [`${C7_LABEL}, nicht übernommen: camunda:inputParameter name="limit": \${3}`]);
  assert.ok(exported.issues.some(i => i.stepId === 'gw' && i.text.startsWith('Eingabe «limit» nicht übernommen')), JSON.stringify(exported.issues));
});

test('export C7: an untranslatable output - no listener, a comment and an issue', () => {
  const { exported } = both(c7(''), { outputs: [{ name: 'any', expression: '= some x in xs satisfies x > 1' }] });
  assert.deepEqual(listeners(exported.xml), []);
  assert.deepEqual(tagged(gwOf(exported.xml), 'camunda:inputOutput'), [], exported.xml);
  assert.ok(exported.issues.some(i => i.stepId === 'gw' && i.text.includes('am Gateway nicht gesetzt')), JSON.stringify(exported.issues));
  assert.deepEqual(comments(exported.xml), [`${C7_LABEL}, nicht übernommen: camunda:outputParameter name="any": = some x in xs satisfies x > 1`]);
});

test('export C7: an output parameter the spec does not know - null-safe as well', () => {
  const xml = c7('<camunda:inputOutput><camunda:outputParameter name="count">${count + 1}</camunda:outputParameter></camunda:inputOutput>');
  const exported = exportBpmnFor(withRows(specOf(xml), { outputs: [] }), xml, 'c7');
  assert.deepEqual(listeners(exported.xml), ['start: ${execution.setVariable("count", execution.getVariable("count") + 1)}']);
});

test('export C7: without an inputOutput on a gateway the export is what Orch Spec writes', () => {
  const xml = c7(LISTENER);
  const spec = specOf(xml);
  assert.equal(exportBpmnFor(spec, xml, 'c7').xml, writeBpmn(xml, spec).xml);
});

/** the value of the listener for an output parameter `x` of the diagram */
const valueOf = (param: string): string | undefined => {
  const xml = c7(`<camunda:inputOutput><camunda:outputParameter name="x">${param}</camunda:outputParameter></camunda:inputOutput>`);
  const out = exportBpmnFor(specOf(xml), xml, 'c7').xml;
  assert.ok(!out.includes('inputOutput'), out);
  return listeners(out).map(l => /^start: \$\{execution\.setVariable\("x", ([\s\S]*)\)\}$/.exec(l)?.[1])[0];
};

test('export C7: the value of the diagram stays - only its variables are read null-safe', () => {
  const get = (n: string) => `execution.getVariable("${n}")`;
  assert.equal(valueOf('${a.prop("b").stringValue()}'), 'a.prop("b").stringValue()');
  assert.equal(valueOf('${myBean.next(count)}'), `myBean.next(${get('count')})`);
  assert.equal(valueOf('${execution.getVariable("count") + 1}'), `${get('count')} + 1`);
  assert.equal(valueOf('${count == null ? start : count + 1}'), `${get('count')} == null ? ${get('start')} : ${get('count')} + 1`);
  assert.equal(valueOf('#{größe}'), get('größe'));
  assert.equal(valueOf('${"count }"}'), '"count }"');
  assert.equal(valueOf('${empty xs or true}'), `empty ${get('xs')} or true`);
  assert.equal(valueOf('fix'), '"fix"');
  // before `[` and in front of `:f(` (a ternary or a prefixed function) a name stays as it is
  assert.equal(valueOf('${list[0]}'), 'list[0]');
  assert.equal(valueOf('${ok ? a:b}'), `${get('ok')} ? ${get('a')}:${get('b')}`);
  assert.equal(valueOf('${ok ? a:b(1)}'), `${get('ok')} ? a:b(1)`);
});

test('export C7: a text with several values is joined', () => {
  assert.equal(valueOf('${a} and ${b}'), '"".concat(execution.getVariable("a")).concat(" and ").concat(execution.getVariable("b"))');
  assert.equal(valueOf('No ${a}'), '"No ".concat(execution.getVariable("a"))');
});

test('export C7: a list as an output - no listener, named as what it is', () => {
  const xml = c7('<camunda:inputOutput><camunda:outputParameter name="x--y"><camunda:list><camunda:value>1</camunda:value></camunda:list></camunda:outputParameter></camunda:inputOutput>');
  const exported = exportBpmnFor(specOf(xml), xml, 'c7');
  assert.deepEqual(listeners(exported.xml), []);
  assert.ok(exported.issues.some(i => i.text.startsWith('eine Liste oder Map')), JSON.stringify(exported.issues));
  // no `--` in an XML comment
  assert.deepEqual(comments(exported.xml), [`${C7_LABEL}, nicht übernommen: camunda:outputParameter name="x- -y": 1`]);
});

test('export C7: a replaced listener gets the event of the gateway', () => {
  const start = both(c7(LISTENER.replace('event="start"', 'event="end"')), { outputs: [COUNT] });
  assert.deepEqual(listeners(start.exported.xml).map(l => l.split(':')[0]), ['start']);
  const join = both(c7(LISTENER, { kind: 'inclusiveGateway', join: true }), { outputs: [COUNT] });
  assert.deepEqual(listeners(join.exported.xml).map(l => l.split(':')[0]), ['end']);
});

test('export C8: the output stays a mapping - and from Camunda 8 to 7 it is one listener', () => {
  const spec = withRows(specOf(c7('')), { outputs: [COUNT] });
  const c8 = exportBpmnFor(spec, c7(''), 'c8').xml;
  assert.ok(!c8.includes('executionListener'), c8);
  assert.deepEqual(tagged(gwOf(c8), 'zeebe:output').map(o => o.getAttribute('target')), ['count']);
  const back = exportBpmnFor({ ...specOf(c8), engine: 'c8' }, c8, 'c7').xml;
  assert.ok(!back.includes('inputOutput'), back);
  assert.deepEqual(listeners(back), ['start: ${execution.setVariable("count", execution.getVariable("count") + 1)}']);
});

test('export C7: several outputs - the one that cannot be translated does not stop the others', () => {
  const { exported } = both(c7(''), { outputs: [COUNT, { name: 'any', expression: '= some x in xs satisfies x > 1' }, { name: 'state', expression: 'open' }] });
  assert.deepEqual(listeners(exported.xml), [
    'start: ${execution.setVariable("count", execution.getVariable("count") + 1)}',
    'start: ${execution.setVariable("state", "open")}',
  ]);
  assert.equal(comments(exported.xml).length, 1);
});

test('export C7: a script as an output - from the row of the specification, else a comment with the script', () => {
  const xml = c7('<camunda:inputOutput><camunda:outputParameter name="count"><camunda:script scriptFormat="groovy">count.next()</camunda:script></camunda:outputParameter></camunda:inputOutput>');
  const spec = specOf(xml);
  const none = exportBpmnFor(withRows(spec, { outputs: [] }), xml, 'c7');
  assert.deepEqual(listeners(none.xml), []);
  assert.deepEqual(comments(none.xml), [`${C7_LABEL}, nicht übernommen: camunda:outputParameter name="count": count.next()`]);
  assert.ok(none.issues.some(i => i.text.startsWith('ein Skript')), JSON.stringify(none.issues));
  const row = exportBpmnFor(withRows(spec, { outputs: [COUNT] }), xml, 'c7');
  assert.deepEqual(listeners(row.xml), ['start: ${execution.setVariable("count", execution.getVariable("count") + 1)}']);
});

test('export C7: a join of an exclusive gateway stays on start', () => {
  const { exported } = both(c7('', { join: true }), { outputs: [COUNT] });
  assert.deepEqual(listeners(exported.xml).map(l => l.split(':')[0]), ['start']);
});

test('export C7: another listener that sets the variable is named', () => {
  const script = `<camunda:executionListener event="start"><camunda:script scriptFormat="groovy">execution.setVariable('count', 1)</camunda:script></camunda:executionListener>`;
  const twice = both(c7(script), { outputs: [COUNT] }).exported;
  assert.ok(twice.issues.some(i => i.text.startsWith('ein anderer Listener')), JSON.stringify(twice.issues));
  const replaced = both(c7(LISTENER.replace('${', '#{')), { outputs: [COUNT] }).exported;
  assert.equal(listeners(replaced.xml).length, 1);
  assert.ok(!replaced.issues.some(i => i.text.startsWith('ein anderer Listener')), JSON.stringify(replaced.issues));
});

test('export C7: an output that reads an input of the gateway is named - the input is gone', () => {
  const named = (expression: string, input = '= 3') =>
    both(c7(''), { inputs: [{ name: 'limit', expression: input }], outputs: [{ name: 'left', expression }] }).exported.issues
      .filter(i => i.where === 'Ausgabe «left»').map(i => i.text);
  assert.equal(named('= limit - count').length, 1);
  assert.ok(named('= limit - count')[0].startsWith('liest die Eingabe «limit»'));
  assert.equal(named('= limit.max').length, 1);
  assert.deepEqual(named('= count + 1'), []);
  assert.deepEqual(named('the limit'), []);
  // the input passes the process variable on: the listener reads the same value
  assert.deepEqual(named('= limit - count', '= limit'), []);
});

test('export C7: two listeners for one variable - the first is replaced, the second named', () => {
  const { exported } = both(c7(LISTENER + LISTENER.replace('event="start"', 'event="end"')), { outputs: [{ name: 'count', expression: '= count + 2' }] });
  assert.deepEqual(listeners(exported.xml), [
    'start: ${execution.setVariable("count", execution.getVariable("count") + 2)}',
    'end: ${execution.setVariable("count", execution.getVariable("count") + 1)}',
  ]);
  assert.equal(exported.issues.filter(i => i.text.startsWith('ein anderer Listener')).length, 1);
});

test('export C7: an untranslatable output with a listener - the listener stays (it may be by hand) and is named', () => {
  const { exported } = both(c7(LISTENER), { outputs: [{ name: 'count', expression: '= some x in xs satisfies x > 1' }] });
  assert.deepEqual(listeners(exported.xml), ['start: ${execution.setVariable("count", execution.getVariable("count") + 1)}']);
  const texts = exported.issues.filter(i => i.where === 'Ausgabe «count»').map(i => i.text);
  assert.ok(texts.some(t => t.includes('der vorhandene Listener bleibt')), JSON.stringify(exported.issues));
  assert.ok(!texts.some(t => t.includes('am Gateway nicht gesetzt')), JSON.stringify(exported.issues));
});
