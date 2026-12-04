// node tests/episodeprio.test.js – the series-order planner (episodeprio.js) without qBittorrent
'use strict';
const assert = require('node:assert');
const { plan } = require('../episodeprio.js');
const f = (name, priority, progress, index) => ({ name, priority, progress, index });
const pack = { hash: 'pack', name: 'Chernobyl.S01.2160p.REMUX', priority: 1 };

// 1. a fresh season pack: E01 maximum, E02 high, the rest untouched (already normal)
let p = plan([pack], new Map([['pack', [f('S01E03.mkv', 1, 0, 0), f('Show.S01E01.mkv', 1, 0, 1), f('Show.S01E02.mkv', 1, 0, 2), f('sample.txt', 1, 0, 3)]]]));
assert.deepStrictEqual(p.filePrio.sort((a, b) => b.priority - a.priority), [{ hash: 'pack', ids: [1], priority: 7 }, { hash: 'pack', ids: [2], priority: 6 }]);
assert.deepStrictEqual(p.top, []);

// 2. E01 done: E02 moves up to maximum, E03 to high
p = plan([pack], new Map([['pack', [f('S01E01.mkv', 7, 1, 0), f('S01E02.mkv', 6, 0.4, 1), f('S01E03.mkv', 1, 0, 2), f('S01E04.mkv', 1, 0, 3)]]]));
assert.deepStrictEqual(p.filePrio.sort((a, b) => b.priority - a.priority), [{ hash: 'pack', ids: [1], priority: 7 }, { hash: 'pack', ids: [2], priority: 6 }]);

// 3. already in order → nothing to do; a skipped file (0) is never touched
p = plan([pack], new Map([['pack', [f('S01E01.mkv', 0, 0, 0), f('S01E02.mkv', 7, 0, 1), f('S01E03.mkv', 6, 0, 2), f('S01E04.mkv', 1, 0, 3)]]]));
assert.deepStrictEqual(p.filePrio, []);

// 4. single-episode torrents of one series: the earliest goes first in the queue when something later is ahead
const t = (hash, name, priority) => ({ hash, name, priority });
p = plan([t('e3', 'The.Show.S01E03.1080p', 1), t('e1', 'The.Show.S01E01.1080p', 3), t('x', 'Other.Show.S02E01', 2)],
  new Map([['e3', [f('The.Show.S01E03.1080p.mkv', 1, 0, 0)]], ['e1', [f('The.Show.S01E01.1080p.mkv', 1, 0, 0)]], ['x', [f('a.mkv', 1, 0, 0)]]]));
assert.deepStrictEqual(p.top, ['e1']);
// … and not when it's already first, or when queueing is off (priority 0)
assert.deepStrictEqual(plan([t('e3', 'The.Show.S01E03', 2), t('e1', 'The.Show.S01E01', 1)], new Map()).top, []);
assert.deepStrictEqual(plan([t('e3', 'The.Show.S01E03', 0), t('e1', 'The.Show.S01E01', 0)], new Map()).top, []);
console.log('episodeprio: ok');
