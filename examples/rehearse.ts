import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CalibrationLibrary, parseCard } from '../src/file/calibration.js';
import { compareRehearsals } from '../src/rehearsal/difference.js';
import { isolateEvidence } from '../src/rehearsal/evidence.js';
import { rehearse, viewAt } from '../src/rehearsal/report.js';
import { interlude, modernGold, packet, venue, vintageGold } from './scenes.js';

const first = packet();
const second = packet(interlude);
const before = rehearse(venue,[first]);
assert.equal(before.outcome,'blocked');
assert.equal(before.load.find(row => row.circuit === 'north')?.peak,150);
assert.throws(() => rehearse(venue,[first,second.subarray(0,-3)]),/length/);
const after = rehearse(venue,[first,second]);
assert.deepEqual(viewAt(after,8,'bridge').lamps[0].colour,[255,255,0]);
assert.equal(after.load.find(row => row.circuit === 'north')?.peak,225);
const difference = compareRehearsals(before,after);
assert.ok(difference.lamps.some(row => row.fixture === 'arch' && row.start === 7 && row.end === 10));
const evidence = isolateEvidence(after,{ from:7,to:10 },['north']);
assert.deepEqual(evidence.load[0].peakFixtures,['arch','rail']);
assert.equal(evidence.load[0].blocked,3);

// Both generations of gold normalize to the same approved preview value while
// their measured colours and channel ratings keep distinct load bases.
const cardDir = join('examples','cards');
const library = new CalibrationLibrary(venue,[
  parseCard(JSON.parse(await readFile(join(cardDir,'gold-standard.json'),'utf8')),'gold-standard'),
  parseCard(JSON.parse(await readFile(join(cardDir,'gold-legacy.json'),'utf8')),'gold-legacy'),
]);
const calibrated = rehearse(venue,[packet(modernGold),packet(vintageGold)],library);
const frame = viewAt(calibrated,4);
const arch = frame.lamps.find(lamp => lamp.fixture === 'arch')!;
const steps = frame.lamps.find(lamp => lamp.fixture === 'steps')!;
assert.deepEqual(arch.colour,[255,224,32]);
assert.deepEqual(steps.colour,[255,224,32]);
assert.deepEqual(arch.actualColour,[255,225,34]);
assert.deepEqual(steps.actualColour,[246,214,40]);
assert.notDeepEqual(arch.basis, steps.basis);
assert.ok(arch.basis && steps.basis);
assert.equal(arch.basis.amount, (255*90 + 225*75 + 34*10) / 255);
assert.equal(steps.basis.amount, (246*40 + 214*60 + 40*30) / 255);
assert.equal(arch.basis.calibrated[0].card,'gold-standard');
assert.equal(steps.basis.calibrated[0].card,'gold-legacy');
console.log(JSON.stringify({ outcome:after.outcome, peak:evidence.load[0].maximum,
  peakFixtures:evidence.load[0].peakFixtures, diff:difference.lamps.length,
  calibratedPreview:[arch.colour,steps.colour],
  measuredBasis:{ arch:arch.basis.amount, steps:steps.basis.amount } }));
