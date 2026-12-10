// The status a service answers with is the one of its mock in the code: `success201(…)` → 201 -
// the export writes the mock with it again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { catalogProjects, collectionFromCatalog } from '../src/services/catalogCollections';

const source = (mock: string) => `package acme.crm.domain
package rule.v1

object CreateRule extends RuleV1:

  final val topicName = "acme-crm-ruleV1.CreateRule"
  val descr = "Creates a rule"
  val path  = "POST: /rules"

  type ServiceIn  = NoInput
  type ServiceOut = String

  case class In(
      clientKey: Long
  )
  case class Out(
      id: String
  )

  object ServiceOut:
    lazy val example        = "1"
    lazy val exampleMinimal = "1"
${mock}
  end ServiceOut
end CreateRule
`;

const serviceOf = (mock: string) => {
  const domainTypes = scanScala(source(mock), 'CreateRule.scala');
  const model = {
    version: 1, domainTypes,
    services: [{ id: 'acme-crm-ruleV1.CreateRule', name: 'CreateRule', kind: 'service', topic: 'acme-crm-ruleV1.CreateRule' }],
  } as never;
  const p = catalogProjects(model)[0];
  return collectionFromCatalog(p, p.apis, model).services[0];
};
const statusOf = (mock: string) => serviceOf(mock).responseStatus;

test('the headers of the mock in the code are the ones the service answers with', () => {
  assert.deepEqual(serviceOf('    lazy val mock201 = MockedServiceResponse.success201(example, locationHeaderMock)').responseHeaders, ['location']);
  assert.deepEqual(
    serviceOf('    lazy val mock: MockedServiceResponse[ServiceOut] =\n      MockedServiceResponse.success(\n        200,\n        example,\n        etagHeaderMock ++ requestIdHeaderMock\n      )\n    lazy val other = locationHeaderMock').responseHeaders,
    ['etag', 'request-id'],
  );
  assert.equal(serviceOf('    lazy val mock = MockedServiceResponse.success200(example)').responseHeaders, undefined);
});

test('`success201(…)`: the service answers with 201', () => {
  assert.equal(statusOf('    lazy val mock201 = MockedServiceResponse.success201(example, locationHeaderMock)\n    lazy val mock200 = MockedServiceResponse.success200(exampleMinimal)'), 201);
});

test('`success(202, …)` on the line after the name: 202', () => {
  assert.equal(statusOf('    lazy val mock: MockedServiceResponse[ServiceOut] =\n      MockedServiceResponse.success(202, example)'), 202);
});

test('no mock in the code: no status', () => {
  assert.equal(statusOf(''), undefined);
});
