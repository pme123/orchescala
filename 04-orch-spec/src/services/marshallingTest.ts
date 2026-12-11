// The marshalling test of a service — each example of its domain object to JSON and back:
//
//   01-domain/src/test/…/client/v1/GetClientMarshallingTest.scala
//
// What the engine stores as variables (`In`, `Out`) and what goes over the wire (`ServiceIn`,
// `ServiceOut`) is read back as it was written: a codec that loses a field, a case or a value
// (a discriminator, a custom `apply`, a date) fails here - not in a running process.
// The test takes the examples from the `ServiceTask` / `CustomTask` (`example`, `exampleMinimal`)
// - the other cases of an enum (`withEnumInExample`) and the body of the mock included.
import { packageClause } from '../scala.ts';
import type { ScalaFile } from '../scala.ts';

export interface MarshallingParts {
  /** the `In` is written (not `NoInput`) */
  in: boolean;
  /** the `Out` is written (not `NoOutput`) */
  out: boolean;
  /** the `In` is an enum with further cases - examples of their own (`otherEnumInExamples`) */
  inCases?: boolean;
  /** the `Out` is an enum with further cases (`otherEnumOutExamples`) */
  outCases?: boolean;
  /** a body of the request (`ServiceIn`) - only a ServiceTask */
  serviceIn?: boolean;
  /** a body of the response (`ServiceOut`, in the mock) - only a ServiceTask */
  serviceOut?: boolean;
}

/** `01-domain/src/main/scala/…` → `01-domain/src/test/scala/…` */
export const domainTestDir = (domainDir: string): string => domainDir.replace('/src/main/', '/src/test/');

const roundTrip = (name: string, type: string, value: string): string =>
  `  test(${JSON.stringify(name)}):\n    assertJson[${type}](${value})`;

/**
 * The test of the domain object `name` in `pkg` — none when it has nothing to marshal
 * (`NoInput`, `NoOutput`, no bodies).
 */
export function marshallingTest(pkg: string, name: string, p: MarshallingParts): string | null {
  const tests: string[] = [];
  for (const [has, member, cases] of [[p.in, 'In', p.inCases], [p.out, 'Out', p.outCases]] as const) {
    if (!has) continue;
    const field = member.toLowerCase();
    tests.push(roundTrip(`${member} example`, member, `example.${field}`));
    tests.push(roundTrip(`${member} exampleMinimal`, member, `exampleMinimal.${field}`));
    if (cases) {
      tests.push([
        `  test("${member} cases"):`,
        `    for ${field} <- (example.otherEnum${member}Examples ++ exampleMinimal.otherEnum${member}Examples).flatten do`,
        `      assertJson[${member}](${field})`,
      ].join('\n'));
    }
  }
  if (p.serviceIn) {
    tests.push(roundTrip('ServiceIn example', 'ServiceIn', 'example.serviceInExample'));
    tests.push(roundTrip('ServiceIn exampleMinimal', 'ServiceIn', 'exampleMinimal.serviceInExample'));
  }
  if (p.serviceOut) {
    tests.push(roundTrip('ServiceOut example', 'ServiceOut', 'bodyOf(example.defaultServiceOutMock)'));
    tests.push(roundTrip('ServiceOut exampleMinimal', 'ServiceOut', 'bodyOf(exampleMinimal.defaultServiceOutMock)'));
  }
  if (!tests.length) return null;
  const helpers = [
    '  /** to JSON and back - the same value */',
    '  private def assertJson[T: InOutEncoder: InOutDecoder](value: T)(using munit.Location): Unit =',
    '    assertEquals(value.asJson.as[T], Right(value))',
    ...(p.serviceOut
      ? [
        '',
        '  /** the body the mock answers with */',
        '  private def bodyOf[T](mock: MockedServiceResponse[T])(using munit.Location): T =',
        '    mock.respBody.fold(json => fail(s"the mock has no body: $json"), identity)',
      ]
      : []),
  ];
  return `${packageClause(pkg)}

import io.circe.syntax.*
import ${name}.*

//sbt domain/testOnly *${name}MarshallingTest
class ${name}MarshallingTest extends munit.FunSuite:

${tests.join('\n\n')}

${helpers.join('\n')}

end ${name}MarshallingTest
`;
}

/** The file of the test next to its domain object — none when there is nothing to marshal. */
export function marshallingTestFile(domainDir: string, pkg: string, name: string, p: MarshallingParts): ScalaFile[] {
  const content = marshallingTest(pkg, name, p);
  return content ? [{ path: `${domainTestDir(domainDir)}/${name}MarshallingTest.scala`, content }] : [];
}
