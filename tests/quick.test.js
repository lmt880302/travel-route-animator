/* Quick-create + preset tests: node tests/quick.test.js */
'use strict';
const assert = require('assert');
const segments = require('../assets/js/segments.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('  ok - ' + name); }

check('default preset is TPE -> VIE with airport codes and coords', () => {
  assert.strictEqual(segments.DEFAULT_PRESET_KEY, 'tpeVie');
  const p = segments.PRESETS.tpeVie;
  assert.ok(p.title.includes('TPE') && p.title.includes('VIE'));
  assert.strictEqual(p.segments.length, 3);
  assert.deepStrictEqual(p.segments.map(s => s.mode), ['airplane', 'train', 'walking']);
  const f = p.segments[0];
  assert.ok(f.from.name.includes('TPE') && f.to.name.includes('VIE'));
  assert.strictEqual(f.from.lat, 25.0797); assert.strictEqual(f.from.lng, 121.2342);
  assert.strictEqual(f.to.lat, 48.1103); assert.strictEqual(f.to.lng, 16.5697);
  assert.strictEqual(p.segments[1].to.lat, 48.2064); // Wien Mitte
  assert.strictEqual(p.segments[2].to.lat, 48.2082); // Stephansplatz
  // segments chain: each start equals previous end
  for (let i = 1; i < p.segments.length; i++) {
    assert.strictEqual(p.segments[i].from.lat, p.segments[i - 1].to.lat);
    assert.strictEqual(p.segments[i].from.lng, p.segments[i - 1].to.lng);
  }
});

check('Hong Kong presets still available', () => {
  assert.ok(segments.PRESETS.hk.segments.length === 3);
  assert.ok(segments.PRESETS.tpeHk.segments.length === 2);
});

check('quick defaults: TPE -> VIE airportCity gives 3 playable segments', () => {
  const j = segments.buildQuickJourney({});
  assert.strictEqual(j.segments.length, 1); // no template -> single custom segment
  const j2 = segments.buildQuickJourney({
    from: { name: '桃園國際機場 TPE', lat: 25.0797, lng: 121.2342 },
    to: { name: '維也納國際機場 VIE', lat: 48.1103, lng: 16.5697 },
    template: 'airportCity', pace: 'standard'
  });
  assert.deepStrictEqual(j2.segments.map(s => s.mode), ['airplane', 'train', 'walking']);
  j2.segments.forEach(s => {
    assert.ok(s.durationSec > 0);
    assert.ok(s.color);
    assert.ok(s.geometry.length > 1);
    assert.strictEqual(s.dataStatus, 'estimated'); // never fake-verified
  });
  assert.strictEqual(j2.segments[1].to.lat, 48.2064);
  assert.strictEqual(j2.segments[2].to.name.includes('Stephansplatz'), true);
});

check('templates flight/cityWalk/custom + pace scaling', () => {
  const from = { name: 'A', lat: 25.0797, lng: 121.2342 };
  const to = { name: 'B', lat: 48.1103, lng: 16.5697 };
  assert.strictEqual(segments.buildQuickJourney({ from, to, template: 'flight' }).segments[0].mode, 'airplane');
  assert.strictEqual(segments.buildQuickJourney({ from, to, template: 'cityWalk' }).segments[0].mode, 'walking');
  assert.strictEqual(segments.buildQuickJourney({ from, to, template: 'custom', mode: 'ferry' }).segments[0].mode, 'ferry');
  assert.strictEqual(segments.buildQuickJourney({ from, to, template: 'custom', mode: 'nope' }).segments[0].mode, 'airplane');
  const fast = segments.paceDuration('airplane', 'fast');
  const std = segments.paceDuration('airplane', 'standard');
  const slow = segments.paceDuration('airplane', 'slow');
  assert.ok(fast < std && std < slow, fast + '/' + std + '/' + slow);
  assert.strictEqual(segments.paceDuration('airplane', 'bogus'), std);
});

check('airportCity to unknown airport falls back to flight only', () => {
  const j = segments.buildQuickJourney({
    from: { name: 'TPE', lat: 25.0797, lng: 121.2342 },
    to: { name: 'Elsewhere', lat: 35.0, lng: 135.0 },
    template: 'airportCity'
  });
  assert.strictEqual(j.segments.length, 1);
  assert.strictEqual(j.segments[0].mode, 'airplane');
});

console.log('\nPASS ' + passed + ' tests');
