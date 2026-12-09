// What the scan reads of an enum: a list of cases that goes on in the next lines, and the example
// of a case whose name is in backticks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScala } from '../src/domainScan';

test('a list of cases over several lines: all of them', () => {
  const types = scanScala(`package acme.crm.domain.schema

enum Owner:
  case main, mainAndOthers, // the usual ones
    others,
    none

enum Kind:
  case a, b
  case c
  case a
`, 'schema/Owner.scala');
  assert.deepEqual(types.find(t => t.name === 'Owner')?.values, ['main', 'mainAndOthers', 'others', 'none']);
  assert.deepEqual(types.find(t => t.name === 'Kind')?.values, ['a', 'b', 'c']);
});

test('a case named in backticks: its example in its companion is read', () => {
  const types = scanScala(`package acme.crm.domain.schema

enum Doc:
  case \`Letter-A\`(
      title: String,
      amount: BigDecimal
  )
  case Plain(name: String)
end Doc

object Doc:
  object \`Letter-A\`:
    lazy val example: Doc.\`Letter-A\` =
      Doc.\`Letter-A\`(
        title = "Dear",
        amount = BigDecimal("4530.00")
      )

    lazy val exampleMinimal: Doc.\`Letter-A\` = example.copy(amount = BigDecimal(0))
  end \`Letter-A\`

  object Plain:
    lazy val example: Doc.Plain = Doc.Plain(name = "x")
  end Plain
end Doc
`, 'schema/Doc.scala');
  const doc = types.find(t => t.name === 'Doc')!;
  assert.deepEqual(doc.cases?.map(c => c.name), ['`Letter-A`', 'Plain']);
  assert.deepEqual(doc.cases?.[0].fields?.map(f => f.example), ['"Dear"', 'BigDecimal("4530.00")']);
  assert.deepEqual(doc.cases?.[1].fields?.map(f => f.example), ['"x"']);
  // the minimal example after a blank line: what it sets
  assert.deepEqual(doc.cases?.[0].minimals, { amount: 'BigDecimal(0)' });
});
