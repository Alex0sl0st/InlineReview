import * as vm from 'node:vm';
import { expect, test } from 'vitest';
import type { Hunk } from '../src/core/diff';
import { insetHtml } from '../src/insetHtml';

const colors = { addedLine: '#0f0', removedLine: '#f00', acceptButton: '#0f0', rejectButton: '#f00' };
const LINE_PX = 20;

/** Runs the script of an inset with three removed lines, so four editor lines high. */
function open(removed = { scrollHeight: 60, clientHeight: 60, scrollTop: 0 }) {
  const html = insetHtml({ currentStart: 0, currentLines: [], baseLines: ['a', 'b', 'c'] } as unknown as Hunk, 4, colors);
  const sent: unknown[] = [];
  let onWheel: (event: object) => void = () => {};
  vm.runInNewContext(/<script[^>]*>([\s\S]*)<\/script>/.exec(html)![1]!, {
    innerHeight: 4 * LINE_PX,
    acquireVsCodeApi: () => ({ postMessage: (message: unknown) => sent.push(message) }),
    document: { getElementById: () => ({ addEventListener() {} }), querySelector: () => removed },
    addEventListener: (_: string, listener: typeof onWheel) => (onWheel = listener),
  });
  return {
    wheel: (wheelDeltaY: number, more = {}) => onWheel({ wheelDeltaY, ...more }),
    lines: () => sent.map((message) => (message as { scroll: number }).scroll),
  };
}

test('the wheel over removed lines scrolls the editor as far as over code', () => {
  const inset = open();
  for (let i = 0; i < 4; i++) inset.wheel(-120); // 50 px each, 2.5 lines.
  expect(inset.lines()).toEqual([2, 3, 2, 3]);
  inset.wheel(120);
  expect(inset.lines().at(-1)).toBe(-2);
});

test('small touchpad steps add up', () => {
  const inset = open();
  for (let i = 0; i < 10; i++) inset.wheel(-12);
  expect(inset.lines().reduce((sum, lines) => sum + lines, 0)).toBe(2);
});

test('a long block scrolls itself until its end, and zooming is left alone', () => {
  const block = { scrollHeight: 200, clientHeight: 60, scrollTop: 0 };
  const inset = open(block);
  inset.wheel(-120);
  expect(inset.lines()).toEqual([]);
  inset.wheel(120);
  expect(inset.lines()).toEqual([-2]);
  block.scrollTop = 139;
  inset.wheel(-120);
  expect(inset.lines()).toEqual([-2, 2]);
  inset.wheel(-120, { ctrlKey: true });
  expect(inset.lines()).toHaveLength(2);
});
