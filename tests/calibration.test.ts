import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modernGold, packet, venue, vintageGold } from '../examples/scenes.js';
import { CalibrationLibrary, parseCard, type CalibrationCard } from '../src/file/calibration.js';
import { loadCards } from '../src/file/cardstore.js';
import { CueError } from '../src/file/octets.js';
import { rehearse, viewAt } from '../src/rehearsal/report.js';
import { parseVenue } from '../src/fixture/venue.js';

const approved = [255, 224, 32] as const;

function card(overrides: Partial<CalibrationCard> = {}): CalibrationCard {
  return {
    id: 'goldcard',
    version: 'v3',
    edition: 'walk-v1',
    fixtures: ['arch'],
    entries: [{ name: 'gold', approved: [...approved], tolerance: 12 }],
    source: 'memory',
    ...overrides,
  };
}

function library(cards: CalibrationCard[], catalogue = venue): CalibrationLibrary {
  return new CalibrationLibrary(parseVenue(catalogue), cards);
}

function cardDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    card: 'goldcard',
    version: 'v3',
    edition: 'walk-v1',
    fixtures: ['arch'],
    entries: [{ name: 'gold', approved: [...approved], tolerance: 12 }],
    ...overrides,
  };
}

test('cards parse approved preview values, tolerances and their fixture scope', () => {
  const parsed = parseCard({
    card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: ['arch'],
    entries: [{ name: 'gold', approved: [255, 224, 32], tolerance: 12 }],
  }, 'mem');
  assert.equal(parsed.id, 'goldstandard');
  assert.equal(parsed.entries[0].tolerance, 12);
  for (const broken of [
    {},
    { card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: [], entries: [] },
    { card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: ['arch'], entries: [] },
    { card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: ['arch'],
      entries: [{ name: 'gold', approved: [255, 224], tolerance: 12 }] },
    { card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: ['arch'],
      entries: [{ name: 'gold', approved: [255, 224, 32], tolerance: 256 }] },
  ]) {
    assert.throws(() => parseCard(broken, 'mem'), error => error instanceof CueError);
  }
  assert.throws(() => parseCard({
    card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: ['arch', 'arch'],
    entries: [{ name: 'gold', approved: [255, 224, 32], tolerance: 12 }],
  }, 'mem'), /scope/);
  assert.throws(() => parseCard({
    card: 'goldstandard', version: 'v3', edition: 'walk-v1', fixtures: ['arch'],
    entries: [
      { name: 'gold', approved: [255, 224, 32], tolerance: 12 },
      { name: 'gold', approved: [1, 2, 3], tolerance: 12 },
    ],
  }, 'mem'), /repeats colour gold/);
});

test('two era cards normalize the same named colour to one approved preview', () => {
  const cards = [
    card(),
    card({ id: 'goldlegacy', version: 'v1', fixtures: ['steps'],
      entries: [{ name: 'gold', approved: [...approved], tolerance: 20 }] }),
  ];
  const report = rehearse(venue, [packet(modernGold), packet(vintageGold)], library(cards));
  const frame = viewAt(report, 4);
  const arch = frame.lamps.find(row => row.fixture === 'arch')!;
  const steps = frame.lamps.find(row => row.fixture === 'steps')!;
  assert.deepEqual(arch.colour, [...approved]);
  assert.deepEqual(steps.colour, [...approved]);
  assert.deepEqual(arch.actualColour, [255, 225, 34]);
  assert.deepEqual(steps.actualColour, [246, 214, 40]);
  assert.equal(arch.basis?.calibrated[0].card, 'goldcard');
  assert.equal(steps.basis?.calibrated[0].card, 'goldlegacy');
  assert.equal(arch.basis?.calibrated[0].version, 'v3');
  assert.equal(steps.basis?.calibrated[0].measured.join(','), '246,214,40');
});

test('each fixture keeps its own measured basis instead of sharing one number', () => {
  const cards = [
    card(),
    card({ id: 'goldlegacy', version: 'v1', fixtures: ['steps'],
      entries: [{ name: 'gold', approved: [...approved], tolerance: 20 }] }),
  ];
  const report = rehearse(venue, [packet(modernGold), packet(vintageGold)], library(cards));
  const arch = report.lamps.find(row => row.id === 'arch')!;
  const steps = report.lamps.find(row => row.id === 'steps')!;
  assert.deepEqual(arch.basis.channels, [
    { channel: 'red', measured: 255, rating: 90, units: 255 * 90 },
    { channel: 'green', measured: 225, rating: 75, units: 225 * 75 },
    { channel: 'blue', measured: 34, rating: 10, units: 34 * 10 },
  ]);
  assert.deepEqual(steps.basis.channels.map(row => row.rating), [40, 60, 30]);
  assert.notEqual(arch.basis.amount, steps.basis.amount);
  assert.equal(arch.basis.amount, arch.basis.units / 255);
  assert.equal(arch.basis.units, 255 * 90 + 225 * 75 + 34 * 10);
  assert.equal(steps.basis.units, 246 * 40 + 214 * 60 + 40 * 30);
  const north = report.load.find(row => row.circuit === 'north')!;
  const square = report.load.find(row => row.circuit === 'square')!;
  assert.equal(north.peak, arch.basis.amount);
  assert.equal(square.peak, steps.basis.amount);
});

test('a value outside the card scope can never be approved through calibration', () => {
  const stray = structuredClone(modernGold);
  stray.palette = [[20, 200, 120]];
  assert.throws(() => rehearse(venue, [packet(stray)], library([card()])),
    /outside the tolerance of every approved card/);
  const tight = card({ entries: [{ name: 'gold', approved: [...approved], tolerance: 1 }] });
  assert.throws(() => rehearse(venue, [packet(modernGold)], library([tight])),
    /outside the tolerance/);
});

test('calibration cannot reach a fixture outside the card applicability list', () => {
  // A card scoped to arch cannot authorize a value used on steps.
  const loose = card({ entries: [{ name: 'gold', approved: [...approved], tolerance: 255 }] });
  assert.throws(() => new CalibrationLibrary(parseVenue(venue), [
    loose, card({ id: 'other', fixtures: ['ghost'] }),
  ]), /unknown fixture ghost/);
  const report = rehearse(venue, [packet(vintageGold)], library([loose]));
  const steps = report.lamps.find(row => row.id === 'steps')!;
  assert.deepEqual(steps.colour, [246, 214, 40]);
  assert.equal(steps.basis.calibrated.length, 0);
});

test('additive overlap still pays the simulation budget after calibration', () => {
  // Two additive tracks on one blend fixture both calibrate to the approved
  // gold: preview saturates, but the load must still sum measured channels.
  const catalogue = structuredClone(venue);
  const first = structuredClone(modernGold);
  first.tracks[0].runs = [{ duration: 6, colour: 0, level: 40 }];
  const second = structuredClone(modernGold);
  second.title = 'modern-gold-duet';
  second.tracks[0].label = 'gold-wash-2';
  second.tracks[0].runs = [{ duration: 6, colour: 0, level: 30 }];
  const report = rehearse(catalogue, [packet(first), packet(second)], library([card()]));
  const slice = report.lamps.find(row => row.id === 'arch')!;
  const measuredFirst = [Math.round(255 * 40 / 63), Math.round(225 * 40 / 63), Math.round(34 * 40 / 63)];
  const measuredSecond = [Math.round(255 * 30 / 63), Math.round(225 * 30 / 63), Math.round(34 * 30 / 63)];
  assert.deepEqual(slice.actualColour, measuredFirst.map((value, index) =>
    Math.min(value + measuredSecond[index], 255)));
  const expectedUnits = slice.actualColour.reduce((sum, value, index) =>
    sum + value * catalogue.fixtures.find(fixture => fixture.id === 'arch')!.channels[index], 0);
  assert.equal(slice.basis.units, expectedUnits);
  assert.equal(slice.basis.calibrated.length, 1);
  assert.equal(slice.basis.calibrated[0].name, 'gold');
});

test('competing equally close card entries conflict instead of picking silently', () => {
  const twin = card({ id: 'goldtwin', version: 'v9',
    entries: [{ name: 'goldtwin', approved: [255, 224, 32], tolerance: 12 }] });
  assert.throws(() => rehearse(venue, [packet(modernGold)], library([card(), twin])),
    /matches competing card entries/);
});

test('library rejects wrong editions and duplicate card identities', () => {
  assert.throws(() => library([card({ edition: 'walk-v0' })]), /targets venue walk-v0/);
  assert.throws(() => library([card(), card()]), /supplied more than once/);
});

test('without cards the measured palette remains the preview and the basis is uncalibrated', () => {
  const plain = rehearse(venue, [packet(modernGold)]);
  const arch = plain.lamps.find(row => row.id === 'arch')!;
  assert.deepEqual(arch.colour, [255, 225, 34]);
  assert.deepEqual(arch.actualColour, [255, 225, 34]);
  assert.equal(arch.basis.calibrated.length, 0);
  assert.deepEqual(plain.calibrations, []);
});

test('the card library enters the report fingerprint while old reports stay byte-stable', () => {
  const withCards = rehearse(venue, [packet(modernGold)], library([card()]));
  const without = rehearse(venue, [packet(modernGold)]);
  assert.notEqual(withCards.fingerprint, without.fingerprint);
  const again = rehearse(venue, [packet(modernGold)], library([card()]));
  assert.equal(again.fingerprint, withCards.fingerprint);
  // Different card version changes the recorded basis provenance.
  const revised = rehearse(venue, [packet(modernGold)],
    library([card({ version: 'v4' })]));
  assert.notEqual(revised.fingerprint, withCards.fingerprint);
});

test('black segments never require calibration and do not appear in the basis provenance', () => {
  const dark = structuredClone(modernGold);
  dark.tracks[0].runs = [
    { duration: 4, colour: 0, level: 63 },
    { duration: 4, colour: 0, level: 0 },
  ];
  const report = rehearse(venue, [packet(dark)], library([card()]));
  const slices = report.lamps.filter(row => row.id === 'arch');
  assert.equal(slices[0].basis.calibrated.length, 1);
  assert.equal(slices[1].basis.calibrated.length, 0);
  assert.equal(slices[1].basis.units, 0);
  assert.deepEqual(slices[1].colour, [0, 0, 0]);
});

test('card loader locates corrupt, missing and misplaced card files by path', async t => {
  const home = await mkdtemp(join(tmpdir(), 'lantern-cards-'));
  t.after(async () => rm(home, { recursive: true, force: true }));
  const valid = join(home, 'good.json');
  await writeFile(valid, JSON.stringify(cardDocument()));
  const loaded = await loadCards([valid]);
  assert.equal(loaded[0].source, valid);
  const broken = join(home, 'broken.json');
  await writeFile(broken, '{not json');
  await assert.rejects(loadCards([broken]), new RegExp(`calibration card ${broken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  await assert.rejects(loadCards([join(home, 'missing.json')]), /cannot open calibration source/);
  const empty = join(home, 'empty');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(empty);
  await assert.rejects(loadCards([empty]), /contains no card documents/);
});

test('card directory loads every document in stable order', async t => {
  const home = await mkdtemp(join(tmpdir(), 'lantern-card-dir-'));
  t.after(async () => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'b.json'), JSON.stringify(cardDocument({ card: 'cardb' })));
  await writeFile(join(home, 'a.json'), JSON.stringify(cardDocument({ card: 'carda' })));
  await writeFile(join(home, 'notes.txt'), 'ignore me');
  const loaded = await loadCards([home]);
  assert.deepEqual(loaded.map(row => row.id), ['carda', 'cardb']);
});
