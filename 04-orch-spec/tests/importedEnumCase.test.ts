// `import MasterData.*` — a field typed with a case of an ADT enum named without the enum
// (`master: Create`) points to the enum and names the case.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanFiles } from '../src/domainScan';
import { catalogProjects, collectionFromCatalog } from '../src/services/catalogCollections';

test('a case of an enum named through `import Enum.*` stays that case', () => {
  const task = `package acme.crm.domain
package rule.v1

import acme.crm.domain.rule.v1.schema.*
import MasterData.*

object CreateRule extends RuleV1:

  final val topicName = "acme-crm-ruleV1.CreateRule"
  val descr = "Creates a rule"
  val path  = "POST: /rules"

  type ServiceIn  = NoInput
  type ServiceOut = NoOutput

  case class In(
      master: Create
  )
  type Out = NoOutput
end CreateRule
`;
  const schema = `package acme.crm.domain.rule.v1.schema

enum MasterData:
  case Create(name: String)
  case Update(id: Long)
`;
  const domainTypes = scanFiles([{ path: 'CreateRule.scala', text: task }, { path: 'schema/MasterData.scala', text: schema }]).types;
  const model = { version: 1, domainTypes, services: [{ id: 'acme-crm-ruleV1.CreateRule', name: 'CreateRule', kind: 'service', topic: 'acme-crm-ruleV1.CreateRule' }] } as never;
  const p = catalogProjects(model)[0];
  const c = collectionFromCatalog(p, p.apis, model);
  const field = c.types.find(t => t.id === c.services[0].inTypeId)!.fields![0];
  assert.equal(field.enumCase, 'Create');
  assert.equal(c.types.find(t => t.id === field.type)?.name, 'MasterData');
});
