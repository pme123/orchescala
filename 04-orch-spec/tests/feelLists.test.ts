// The list operations of FEEL (the cheat sheet «Listen») as Scala in a worker: a filter, a
// projection, `for … return` and the list functions - on a `Seq`, inside the Option of a list that may be missing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feelCondition, feelToScala, type ScalaVar } from '../src/services/feelScala';
import type { TypeDef } from '../src/types';

const person: TypeDef = {
  id: 'person', name: 'Person', kind: 'case', fields: [
    { id: 'p1', name: 'id', type: 'Long' },
    { id: 'p2', name: 'name', type: 'String' },
    { id: 'p3', name: 'ok', type: 'Boolean' },
    { id: 'p4', name: 'nick', type: 'String', optional: true },
    { id: 'p5', name: 'tags', type: 'String', collection: true },
  ],
};
const types = [person];
const vars = new Map<string, ScalaVar>([
  ['persons', { scala: 'in.persons', type: 'person', collection: true }],
  ['others', { scala: 'in.others', type: 'person', collection: true, optional: true }],
  ['keys', { scala: 'in.keys', type: 'Long', collection: true }],
  ['moreKeys', { scala: 'in.moreKeys', type: 'Long', collection: true, optional: true }],
  ['amounts', { scala: 'in.amounts', type: 'BigDecimal', collection: true }],
  ['names', { scala: 'in.names', type: 'String', collection: true }],
  ['lists', { scala: 'in.lists', collection: true }],
  ['key', { scala: 'in.key', type: 'Long' }],
  ['maybeKey', { scala: 'in.maybeKey', type: 'Long', optional: true }],
]);
const scala = (expr: string) => {
  const t = feelToScala(expr, vars, types);
  assert.ok(!t.todo, t.scala);
  return t.scala;
};
const optional = (expr: string) => feelToScala(expr, vars, types).optional;

test('a filter: `item` is the element, its fields are there by their name', () => {
  assert.equal(scala('= [1, 2, 3][item > 1]'), 'Seq(1, 2, 3).filter(item => item > 1)');
  assert.equal(scala('= keys[item > 1]'), 'in.keys.filter(item => item > 1L)');
  assert.equal(scala('= persons[ok = true]'), 'in.persons.filter(item => item.ok == true)');
  assert.equal(scala('= persons[item.ok]'), 'in.persons.filter(item => item.ok)');
  assert.equal(scala('= persons[ok and id > key]'), 'in.persons.filter(item => item.ok && item.id > in.key)');
  assert.equal(scala('= persons[nick = "x"]'), 'in.persons.filter(item => item.nick.contains("x"))');
  // a list that may be missing: inside its Option
  assert.equal(scala('= others[ok]'), 'in.others.map(_.filter(item => item.ok))');
  assert.equal(optional('= others[ok]'), true);
});

test('a projection: the field of each element - an optional one falls away, a list in it is one list', () => {
  assert.equal(scala('= persons.name'), 'in.persons.map(_.name)');
  assert.equal(scala('= persons.nick'), 'in.persons.flatMap(_.nick)');
  assert.equal(scala('= persons.tags'), 'in.persons.flatMap(_.tags)');
  assert.equal(scala('= others.name'), 'in.others.map(_.map(_.name))');
  assert.equal(scala('= persons[ok].name'), 'in.persons.filter(item => item.ok).map(_.name)');
});

test('the first hit: an element after a filter - it may be missing', () => {
  assert.equal(scala('= persons[id = 5][1]'), 'in.persons.filter(item => item.id == 5L).headOption');
  assert.equal(optional('= persons[id = 5][1]'), true);
  assert.equal(scala('= persons[id = 5][1].name'), 'in.persons.filter(item => item.id == 5L).headOption.map(_.name)');
  assert.equal(scala('= persons[-1].nick'), 'in.persons.lastOption.flatMap(_.nick)');
});

test('for … return: a map - after a filter, with what else the mapping reads', () => {
  assert.equal(scala('= for i in persons[ok = true] return i.id'), 'in.persons.filter(item => item.ok == true).map(i => i.id)');
  assert.equal(scala('= for k in keys return k + key'), 'in.keys.map(k => k + in.key)');
  assert.equal(scala('= for p in persons return p.nick'), 'in.persons.flatMap(p => p.nick)');
  assert.equal(scala('= for p in others return p.name'), 'in.others.map(_.map(p => p.name))');
});

test('count, sum, min, max, mean', () => {
  assert.equal(scala('= count(keys)'), 'in.keys.size');
  assert.equal(scala('= count(persons[ok])'), 'in.persons.filter(item => item.ok).size');
  assert.equal(scala('= count(moreKeys)'), 'in.moreKeys.map(_.size)');
  assert.equal(scala('= sum(amounts)'), 'in.amounts.sum');
  assert.equal(scala('= min(keys)'), 'in.keys.minOption');
  assert.equal(scala('= max(moreKeys)'), 'in.moreKeys.flatMap(_.maxOption)');
  assert.equal(optional('= min(keys)'), true);
  assert.equal(scala('= max(key, 3)'), 'Seq(in.key, 3).maxOption');
  assert.equal(scala('= mean(amounts)'), 'Some(in.amounts).filter(_.nonEmpty).map(xs => xs.sum / xs.size)');
  assert.equal(scala('= mean(keys)'), 'Some(in.keys).filter(_.nonEmpty).map(xs => xs.sum.toDouble / xs.size)');
  assert.equal(scala('= mean([1, 2])'), 'Some(Seq(1, 2)).filter(_.nonEmpty).map(xs => xs.sum.toDouble / xs.size)');
  assert.equal(scala('= count(keys) + sum(keys)'), 'in.keys.size + in.keys.sum');
});

test('append, concatenate, union - a missing list or element adds nothing', () => {
  assert.equal(scala('= append(keys, 2)'), '(in.keys :+ 2L)');
  assert.equal(scala('= append(keys, key, maybeKey)'), '(in.keys :+ in.key :++ in.maybeKey)');
  assert.equal(scala('= concatenate(keys, [key])'), '(in.keys ++ Seq(in.key))');
  assert.equal(scala('= concatenate(keys, moreKeys)'), '(in.keys ++ in.moreKeys.toSeq.flatten)');
  assert.equal(scala('= union(keys, moreKeys)'), '(in.keys ++ in.moreKeys.toSeq.flatten).distinct');
  assert.equal(optional('= concatenate(keys, moreKeys)'), false);
});

test('sort, distinct values, flatten, reverse, sublist', () => {
  assert.equal(scala('= sort(keys, function(a, b) a < b)'), 'in.keys.sortWith((a, b) => a < b)');
  assert.equal(scala('= sort(persons, function(a, b) a.name > b.name)'), 'in.persons.sortWith((a, b) => a.name > b.name)');
  assert.equal(scala('= distinct values(keys)'), 'in.keys.distinct');
  assert.equal(scala('= distinct values(moreKeys)'), 'in.moreKeys.map(_.distinct)');
  assert.equal(scala('= flatten(lists)'), 'in.lists.flatten');
  assert.equal(scala('= reverse(keys)'), 'in.keys.reverse');
  assert.equal(scala('= sublist(keys, 2, 3)'), 'in.keys.slice(1, 4)');
  assert.equal(scala('= sublist(keys, 2)'), 'in.keys.drop(1)');
});

test('index of, list contains, string join', () => {
  assert.equal(scala('= index of(keys, 6)'), 'in.keys.zipWithIndex.collect { case (v, i) if v == 6L => i + 1 }');
  assert.equal(scala('= list contains(keys, key)'), 'in.keys.contains(in.key)');
  assert.equal(scala('= list contains(moreKeys, maybeKey)'), 'in.maybeKey.exists(v => in.moreKeys.exists(_.contains(v)))');
  assert.equal(scala('= string join(names, ", ")'), 'in.names.mkString(", ")');
  assert.equal(scala('= string join(persons.name)'), 'in.persons.map(_.name).mkString');
});

test('in a condition: a comparison outside the brackets, a Boolean on its own', () => {
  const cond = (expr: string) => feelCondition(expr, vars, types).scala;
  assert.equal(cond('= count(persons[ok = true]) > 0'), 'in.persons.filter(item => item.ok == true).nonEmpty');
  assert.equal(cond('= list contains(keys, key) and count(keys) < 3'), 'in.keys.contains(in.key) && in.keys.size < 3');
  assert.equal(cond('= max(keys) > key'), 'in.keys.maxOption.exists(_ > in.key)');
});

test('what does not translate stays a TODO - and a list of values is still one list', () => {
  assert.equal(feelToScala('= key[1]', vars, types).todo, true);
  assert.equal(feelToScala('= count(key)', vars, types).todo, true);
  assert.equal(feelToScala('= persons[unknown > 1]', vars, types).todo, true);
  assert.equal(feelToScala('= mean(lists)', vars, types).todo, true);
  assert.equal(scala('= [keys[1], maybeKey]'), 'Seq(in.keys.headOption, in.maybeKey).flatten');
  assert.equal(scala('= [key]'), 'Seq(in.key)');
});

test('number(x): a text read as the number the target is - missing where the text is none', () => {
  const vs = new Map<string, ScalaVar>([...vars, ['body', { scala: 'body', type: 'person', collection: true }], ['code', { scala: 'in.code', type: 'String' }], ['maybeCode', { scala: 'in.maybeCode', type: 'String', optional: true }]]);
  const to = (expr: string, type?: string) => feelToScala(expr, vs, types, type ? { type } : undefined);
  assert.equal(to('= number(code)', 'Long').scala, 'in.code.toLongOption');
  assert.equal(to('= number(code)', 'Long').optional, true);
  assert.equal(to('= number(code)', 'Int').scala, 'in.code.toIntOption');
  assert.equal(to('= number(code)', 'Double').scala, 'in.code.toDoubleOption');
  assert.equal(to('= number(code)').scala, 'scala.util.Try(BigDecimal(in.code)).toOption');
  assert.equal(to('= number(maybeCode)', 'Long').scala, 'in.maybeCode.flatMap(_.toLongOption)');
  // a field of the first element of the answer
  assert.equal(to('= number(body[1].name)', 'Long').scala, 'body.headOption.map(_.name).flatMap(_.toLongOption)');
  // a number: converted - or as it is
  assert.equal(to('= number(key)', 'Long').scala, 'in.key');
  assert.equal(to('= number(key)', 'Int').scala, 'in.key.toInt');
  assert.equal(to('= number(maybeKey)', 'BigDecimal').scala, 'in.maybeKey.map(BigDecimal(_))');
  assert.equal(to('= number(code)', 'String').todo, true);
  assert.equal(to('= number(persons)', 'Long').todo, true);
});

test('a condition as the value of a field: a Boolean - count against 0 is isEmpty / nonEmpty', () => {
  const vs = new Map<string, ScalaVar>([...vars, ['body', { scala: 'body', type: 'person', collection: true, optional: true }]]);
  const to = (expr: string) => feelToScala(expr, vs, types, { type: 'Boolean' });
  assert.equal(to('= count(keys) = 0').scala, 'in.keys.isEmpty');
  assert.equal(to('= count(keys) != 0').scala, 'in.keys.nonEmpty');
  assert.equal(to('= count(keys) > 0').scala, 'in.keys.nonEmpty');
  assert.equal(to('= count(keys) >= 1').scala, 'in.keys.nonEmpty');
  assert.equal(to('= count(keys) < 1').scala, 'in.keys.isEmpty');
  assert.equal(to('= count(persons[ok]) = 0').scala, 'in.persons.filter(item => item.ok).isEmpty');
  assert.equal(to('= count(keys) > 1').scala, 'in.keys.size > 1');
  // a list that may be missing (the body of an answer)
  assert.equal(to('= count(body) = 0').scala, 'body.exists(_.isEmpty)');
  assert.equal(to('= count(body) > 1').scala, 'body.map(_.size).exists(_ > 1)');
  assert.equal(to('= count(body) = 0').optional, false);
  // other conditions as a value
  assert.equal(to('= key > 1 and list contains(keys, key)').scala, 'in.key > 1L && in.keys.contains(in.key)');
  assert.equal(to('= not(count(keys) = 0)').scala, '!(in.keys.isEmpty)');
  assert.equal(to('= key + 1 > 2').scala, 'in.key + 1 > 2');
  assert.equal(to('= maybeKey = null').scala, 'in.maybeKey.isEmpty');
  // and in a condition
  assert.equal(feelCondition('= count(keys) = 0 or key = 1', vs, types).scala, 'in.keys.isEmpty || in.key == 1L');
});
