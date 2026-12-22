import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHAPE, buildRoof, type Pt } from '../src/roofs-geometry.ts';

const box = (w: number, h: number): Pt[] => [[0, 0], [w, 0], [w, h], [0, h]];
const spread = (pos: number[], z: number) => {
  const xs = pos.filter((_, i) => i % 3 === 0 && pos[i + 2] > z);
  return Math.max(...xs) - Math.min(...xs);
};

test('баня великого храму не накриває весь дах', () => {
  const big = buildRoof([box(30, 20)], { shape: SHAPE.onion })!;
  const body = buildRoof([box(30, 20)], { shape: SHAPE.hipped })!;
  assert.ok(big.height > body.height + 3, 'баня вища за скатний дах');
  assert.ok(big.height < 25, `висота ${big.height}`);
  assert.ok(spread(big.pos, body.height + 0.5) < 11, 'над дахом лишається тільки барабан і баня');
  assert.ok(Math.max(...big.idx) < big.pos.length / 3);
  assert.equal(big.pos.length, big.nrm.length);
});

test('мала каплиця має баню на весь зруб', () => {
  const small = buildRoof([box(6, 6)], { shape: SHAPE.onion })!;
  assert.ok(spread(small.pos, 0.5) > 6);
});
