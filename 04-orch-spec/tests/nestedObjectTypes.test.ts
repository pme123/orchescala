// Classes in nested objects (`object Docs:` ⏎ `object \`Contract-A\`:` ⏎ `case class Data(`) keep
// their Scala path: two classes of the same name in two objects are two types, their
// neighbours without a path point to the one of their own object, and the example is theirs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';
import { resolveType } from '../src/interactions';
import { checkTypes } from '../src/scala';

const PKG = 'acme.docs.domain.print.v1.schema';
const src = `package ${PKG}

enum Docs:
  case Plain(DATA: Docs.Plain.Data)
  case \`Contract-A\`(DATA: Docs.\`Contract-A\`.Data)
end Docs

object Docs:
  case class Address(street: String)

  object Plain:
    case class Data(
        REC: Rec
    )
    object Data:
      lazy val example = Data(
        REC = Rec.example
      )
    end Data
    case class Rec(name: String, address: Address)
    object Rec:
      lazy val example = Rec(
        name = "plain",
        address = Address("x")
      )
    end Rec
  end Plain

  object \`Contract-A\`:
    case class Data(
        REC: Option[Seq[Rec]]
    )
    case class Rec(name: String, kind: Int)
    object Rec:
      lazy val example = Rec(
        name = "contract",
        kind = 2
      )
    end Rec
  end \`Contract-A\`
end Docs
`;

const types = scanScala(src, 'Docs.scala');
const named = (n: string) => types.find(t => t.name === n);

test('classes of the same name in two nested objects are two types with their path', () => {
  for (const n of ['Docs.Plain.Data', 'Docs.Plain.Rec', 'Docs.`Contract-A`.Data', 'Docs.`Contract-A`.Rec', 'Docs.Address']) {
    assert.ok(named(n), n);
  }
  assert.equal(named('Docs.Data'), undefined);
  assert.equal(named('Docs.`Contract-A`.Data')!.id, `${PKG}.Docs.\`Contract-A\`.Data`);
});

test('a neighbour without a path points to the one of its own object - a unique one stays as it is', () => {
  assert.equal(named('Docs.Plain.Data')!.fields![0].type, 'Docs.Plain.Rec');
  assert.equal(named('Docs.`Contract-A`.Data')!.fields![0].type, 'Option[Seq[Docs.`Contract-A`.Rec]]');
  assert.equal(named('Docs.Plain.Rec')!.fields![1].type, 'Address');
});

test('the example of a nested class is its own', () => {
  assert.equal(named('Docs.Plain.Rec')!.fields![0].example, '"plain"');
  assert.equal(named('Docs.`Contract-A`.Rec')!.fields![0].example, '"contract"');
  assert.equal(named('Docs.Plain.Data')!.fields![0].example, 'Rec.example');
});

test('a field typed with the path of a nested class resolves to it - no error', () => {
  const model = { version: 1, services: [], domainTypes: types } as never;
  assert.equal(resolveType('Docs.`Contract-A`.Data', model, PKG)?.id, `${PKG}.Docs.\`Contract-A\`.Data`);
  const issues = checkTypes([{ id: 't', name: 'X', kind: 'case', fields: [{ id: 'f', name: 'data', type: 'Docs.`Contract-A`.Data' }] }] as never, model)
    .filter(i => i.field === 'f' && !i.warn);
  assert.deepEqual(issues, []);
});
