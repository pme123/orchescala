// The Scaladoc above the object of an interaction is a comment of its own next to `descr` -
// the import keeps it, the export writes it above the object again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import { DEFAULT_MERGE_STATUS, importBpmn } from '../src/bpmn';
import { scanScala } from '../src/domainScan';
import { enrichSpec } from '../src/projectImport';
import { mergeDomain } from '../src/domainMerge';
import { scalaFiles } from '../src/scala';

(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

const PID = 'acme-demo-unlockV1';
const PKG = 'acme.demo.domain.unlock.v1';
const bpmn = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="x">
  <bpmn:process id="${PID}" name="${PID}" isExecutable="true">
    <bpmn:startEvent id="StartEvent"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="KubeDepotUnlockTask" name="Unlock"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:userTask>
    <bpmn:endEvent id="EndEvent"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="StartEvent" targetRef="KubeDepotUnlockTask"/>
    <bpmn:sequenceFlow id="f2" sourceRef="KubeDepotUnlockTask" targetRef="EndEvent"/>
  </bpmn:process>
</bpmn:definitions>`;

const sources = (doc: string): Record<string, string> => ({
  'Unlock.scala': `package ${PKG}

object Unlock extends CompanyBpmnProcessDsl:
  val processName = "${PID}"
  val descr: String = ""
  case class In(clientKey: Long)
  object In:
    lazy val example = In(clientKey = 1L)
  lazy val example = process(In.example, NoOutput())
end Unlock
`,
  'KubeDepotUnlockUT.scala': `package ${PKG}

${doc}object KubeDepotUnlockUT extends CompanyBpmnUserTaskDsl:
  val name = "KubeDepotUnlockTask"
  val descr: String = "Unlocks the depot."

  case class In(clientKey: Long)
  object In:
    lazy val example = In(clientKey = 1L)
  lazy val example = userTask(In.example, NoOutput())
end KubeDepotUnlockUT
`,
});

const ONE = '/** KUBE can comment on the rejection of the QMS.  (TODO In- and Outputs must be defined) */\n';
const imported = (doc: string) => {
  const domain = Object.entries(sources(doc)).flatMap(([path, text]) => scanScala(text, path));
  return enrichSpec({ ...importBpmn(bpmn, 'unlock').spec, project: 'acme-demo' }, domain, null)!.spec;
};
const ut = (s: ReturnType<typeof imported>) => scalaFiles(s, null).find(f => f.path.endsWith('/KubeDepotUnlockUT.scala'))!.content;

test('the comment above the object is kept and written back - next to descr', () => {
  const spec = imported(ONE);
  assert.equal(spec.interactions!.find(i => i.name === 'KubeDepotUnlockUT')!.doc, 'KUBE can comment on the rejection of the QMS.  (TODO In- and Outputs must be defined)');
  assert.ok(ut(spec).includes(`${ONE}object KubeDepotUnlockUT extends`), ut(spec));
  assert.match(ut(spec), /val descr: String = "Unlocks the depot\."/);
});

test('a comment over several lines; one that repeats the descr stays too', () => {
  const spec = imported('/**\n * First line.\n *\n * Second paragraph.\n */\n');
  assert.equal(spec.interactions!.find(i => i.name === 'KubeDepotUnlockUT')!.doc, 'First line.\n\nSecond paragraph.');
  assert.ok(ut(spec).includes('/**\n * First line.\n * \n * Second paragraph.\n */\nobject KubeDepotUnlockUT') || ut(spec).includes('/**\n * First line.\n *\n * Second paragraph.\n */\nobject KubeDepotUnlockUT'), ut(spec));
  // as the code has it - also when it says the same as the descr
  const repeated = imported('/** Unlocks the depot. */\n');
  assert.ok(ut(repeated).includes('/** Unlocks the depot. */\nobject KubeDepotUnlockUT'), ut(repeated));
});

test('sync: a spec from before gets the comment - it goes when the domain has none', () => {
  const spec = imported(ONE);
  const before = { ...spec, interactions: spec.interactions!.map(({ doc: _, ...i }) => i) };
  const merged = mergeDomain(before as typeof spec, spec, { status: DEFAULT_MERGE_STATUS }).spec;
  assert.ok(ut(merged).includes(`${ONE}object KubeDepotUnlockUT`));
  const back = mergeDomain(spec, imported(''), { status: DEFAULT_MERGE_STATUS }).spec;
  assert.doesNotMatch(ut(back), /\*\/\s*object KubeDepotUnlockUT/);
});
