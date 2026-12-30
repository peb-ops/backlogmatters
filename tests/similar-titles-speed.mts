// Checks that the time for similar titles grows with the number of titles, not with its square. A limit in milliseconds
// would depend on how busy the PC is. 4 times the titles take about 6 times as long; comparing every pair takes about 16.
import assert from 'node:assert/strict';
import { computeIssues } from '../shared/logic';
import type { Item } from '../shared/types';

const word = (n: number) => `w${(n * 7919) % 3000}`;
const make = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1, number: i + 1, rank: i, type: 'task', category: 'todo', acceptanceCriteria: '', updatedAt: new Date().toISOString(),
    title: `Add the ${word(i)} ${word(i * 3 + 1)} to the ${word(i * 7 + 2)} page`,
  })) as Item[];
const time = (items: Item[]) => {
  const start = performance.now();
  computeIssues(items, [], []);
  return performance.now() - start;
};
const small = make(2500);
const large = make(10000);
let fastSmall = Infinity;
let fastLarge = Infinity;
// In turns, so a busy moment slows both down.
for (let i = 0; i < 12; i++) {
  fastSmall = Math.min(fastSmall, time(small));
  fastLarge = Math.min(fastLarge, time(large));
}
const ratio = fastLarge / fastSmall;
console.log(`2500 titles: ${fastSmall.toFixed(1)} ms, 10000 titles: ${fastLarge.toFixed(1)} ms, ${ratio.toFixed(1)} times as long`);
assert(ratio < 10, 'the time grows with the number of titles, not with its square');
