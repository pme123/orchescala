// The colour of a step whose worker or subprocess comes with a pattern: written into the XML,
// as the modeler writes it - not over a colour the diagram already has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calledRef, withShapeFills } from '../src/diagramColors';

const xml = (shape: string, root = '') => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"${root} id="d">
  <bpmn:process id="p"><bpmn:callActivity id="SendEventCallActivity" calledElement="acme-bpmn-sendEvent"/></bpmn:process>
  <bpmndi:BPMNDiagram><bpmndi:BPMNPlane bpmnElement="p">
    ${shape}
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;

test('a shape without a colour gets the fill - with the namespaces declared once', () => {
  const out = withShapeFills(xml('<bpmndi:BPMNShape id="s1" bpmnElement="SendEventCallActivity"><dc:Bounds x="1" y="1" width="100" height="80"/></bpmndi:BPMNShape>'), { SendEventCallActivity: '#d0d2ff' });
  assert.match(out, /<bpmndi:BPMNShape id="s1" bpmnElement="SendEventCallActivity" bioc:fill="#d0d2ff" color:background-color="#d0d2ff">/);
  assert.match(out, /xmlns:bioc="http:\/\/bpmn\.io\/schema\/bpmn\/biocolor\/1\.0" xmlns:color="http:\/\/www\.omg\.org\/spec\/BPMN\/non-normative\/color\/1\.0"/);
  // a second time: nothing more
  assert.equal(withShapeFills(out, { SendEventCallActivity: '#ffffff' }), out);
});

test('a colour the diagram has stays; an empty shape tag and declared namespaces are handled', () => {
  const coloured = xml('<bpmndi:BPMNShape id="s1" bpmnElement="SendEventCallActivity" color:background-color="#c8feda"/>');
  assert.equal(withShapeFills(coloured, { SendEventCallActivity: '#d0d2ff' }), coloured);
  const out = withShapeFills(xml('<bpmndi:BPMNShape id="s1" bpmnElement="SendEventCallActivity" />', ' xmlns:bioc="http://bpmn.io/schema/bpmn/biocolor/1.0"'), { SendEventCallActivity: '#d0d2ff', Other: '#000000' });
  assert.match(out, /bpmnElement="SendEventCallActivity" bioc:fill="#d0d2ff" color:background-color="#d0d2ff" \/>/);
  assert.equal(out.split('xmlns:bioc=').length - 1, 1);
  assert.match(out, /xmlns:color=/);
});

test('no colour to set: the XML as it was', () => {
  const plain = xml('<bpmndi:BPMNShape id="s1" bpmnElement="SendEventCallActivity"/>');
  assert.equal(withShapeFills(plain, { SendEventCallActivity: undefined }), plain);
  assert.equal(withShapeFills(plain, {}), plain);
});

test('calledRef: the subprocess of a call, the worker of a service', () => {
  assert.equal(calledRef({ kind: 'call', calledProcess: 'acme-bpmn-sendEvent' }), 'acme-bpmn-sendEvent');
  assert.equal(calledRef({ kind: 'service', topic: 'acme-fil-getClient', serviceId: 'x' }), 'acme-fil-getClient');
  assert.equal(calledRef({ kind: 'user', topic: 'x' }), undefined);
});
