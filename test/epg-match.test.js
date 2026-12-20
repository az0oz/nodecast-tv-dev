const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { browserSource, clientModule, clientFile } = require('./helpers/client');
const EpgMatch = clientModule('shared/epgMatch.js').EpgMatch;
const epgFilter = require('../server/services/epgFilter');

test('provider names and feed names normalize to the same key', () => {
    const same = (a, b) => assert.equal(EpgMatch.normalize(a), EpgMatch.normalize(b), `${a} vs ${b}`);
    same('BeIN Sport 01 (HEVC)', 'beIN_SPORTS1_DIGITAL_Mono_AR');
    same('BeIN Sport 02 (1080)', 'beIN Sports 2 HD');
    same('UK: BBC One FHD', 'BBC.One.HD.uk');
    same('|AR| MBC 1 HD ✦', 'MBC 1');
    same('NEWS: UK: AlJazeera NEWS HD (EN)', 'Al Jazeera News');
    same('STC TV: MBC 1 FHD', 'MBC1.ae');
    same('NEW_beIN-SPORTS-MAX-05_AR', 'beIN Sports Max 5');
    assert.notEqual(EpgMatch.normalize('BeIN Sport 1'), EpgMatch.normalize('BeIN Sport 11'));
    assert.notEqual(EpgMatch.normalize('MBC 2'), EpgMatch.normalize('MBC 3'));
    assert.equal(EpgMatch.normalize(''), '');
    assert.equal(EpgMatch.normalize(null), '');
    assert.equal(EpgMatch.normalize('الجزيرة'), 'الجزيرة');
});

test('find prefers exact ID, then exact name, then normalized name', () => {
    const feed = [
        { id: 'BBC.One.HD.uk', name: 'BBC One HD' },
        { id: 'bbcone.uk', name: 'Some Other Name' },
        { id: 'MBC1.ae', name: 'MBC 1' }
    ];
    const idx = EpgMatch.buildIndex(feed);
    assert.equal(EpgMatch.find(idx, 'bbcone.uk', 'UK: BBC One').id, 'bbcone.uk');
    assert.equal(EpgMatch.find(idx, null, 'bbc one hd').id, 'BBC.One.HD.uk');
    assert.equal(EpgMatch.find(idx, null, 'UK: BBC ONE FHD').id, 'BBC.One.HD.uk');
    assert.equal(EpgMatch.find(idx, 'mbc1.qa', 'Unknown').id, 'MBC1.ae'); // via normalized ID
    assert.equal(EpgMatch.find(idx, null, 'CNN'), null);
    assert.equal(EpgMatch.find(null, 'x', 'y'), null);
});

test('server keeps only feed channels the user has', () => {
    const live = epgFilter.liveKeys([
        { name: 'UK: BBC One FHD', epg_id: null },
        { name: 'Whatever', epg_id: 'exact.id' }
    ]);
    const kept = epgFilter.matchedIds([
        { id: 'BBC.One.HD.uk', name: 'BBC One HD' },
        { id: 'exact.id', name: 'Different' },
        { id: 'CNN.us', name: 'CNN' }
    ], live);
    assert.deepEqual([...kept].sort(), ['BBC.One.HD.uk', 'exact.id']);
});

test('guide groups programmes per channel, sorted, and uses the shared matcher', () => {
    const src = browserSource('components/EpgGuide.js');
    const ctx = { window: {}, document: {}, console, EpgMatch };
    vm.createContext(ctx);
    vm.runInContext(`${src}\nthis.EpgGuide = EpgGuide;`, ctx);
    const map = ctx.EpgGuide.groupProgrammes([
        { channelId: 'a', start: '2026-12-20T12:00:00Z' },
        { channelId: 'b', start: '2026-12-20T10:00:00Z' },
        { channelId: 'a', start: '2026-12-20T09:00:00Z' }
    ]);
    assert.equal(map.get('a').map(p => p.start).join(), '2026-12-20T09:00:00Z,2026-12-20T12:00:00Z');
    const guide = Object.create(ctx.EpgGuide.prototype);
    // A provider's empty guide entry for the same channel must not win
    guide.channels = [{ id: 'bbcone.uk', name: 'UK: BBC One FHD' }, { id: 'BBC.One.HD.uk', name: 'BBC One HD' }];
    guide.programmes = [{ channelId: 'BBC.One.HD.uk', start: '2026-12-20T09:00:00Z' }];
    const ch = guide.findEpgChannel('bbcone.uk', 'UK: BBC One FHD');
    assert.equal(ch.id, 'BBC.One.HD.uk');
    assert.equal(guide.programmesFor(ch).length, 1);
    assert.equal(guide.programmesFor(null).length, 0);
    // the guide uses the same matcher module as the server
    assert.match(fs.readFileSync(clientFile('components/EpgGuide.js'), 'utf8'), /import \{ EpgMatch \} from '..\/..\/..\/shared\/epgMatch.js'/);
});
