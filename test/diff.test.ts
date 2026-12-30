import { expect, test } from 'vitest';
import { diffLines } from '../src/core/diff';
import { decodeText, joinLines, splitLines } from '../src/core/text';

test.each(['', 'a', 'a\n', 'a\r\nb\r\n', '\uFEFFa\nb', 'a\r\nb\nc\rd', '\n\n'])('round trip of %j', (text) => {
  expect(joinLines(splitLines(text))).toBe(text);
});

test('adjacent removed and added lines form one hunk', () => {
  expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'y', 'c'])).toEqual([
    { baseStart: 1, baseLines: ['b'], currentStart: 1, currentLines: ['x', 'y'] },
  ]);
});

test('separate changes are separate hunks with positions in both texts', () => {
  expect(diffLines(['a', 'b', 'c', 'd'], ['new', 'a', 'b', 'c'])).toEqual([
    { baseStart: 0, baseLines: [], currentStart: 0, currentLines: ['new'] },
    { baseStart: 3, baseLines: ['d'], currentStart: 4, currentLines: [] },
  ]);
});

test('equal texts have no hunks', () => {
  expect(diffLines(['a'], ['a'])).toEqual([]);
});

test('a comparison that takes too long becomes one hunk', () => {
  const base = Array.from({ length: 20000 }, (_, i) => `a${i}`);
  const current = Array.from({ length: 20000 }, (_, i) => `b${i}`);
  expect(diffLines(base, current, 1)).toHaveLength(1);
});

test('binary and non-UTF-8 content is not text', () => {
  expect(decodeText(Buffer.from([0x61, 0]))).toBeUndefined();
  expect(decodeText(Buffer.from([0xcf, 0xf0, 0xe8]))).toBeUndefined();
  expect(decodeText(Buffer.from('Привіт'))).toBe('Привіт');
});
