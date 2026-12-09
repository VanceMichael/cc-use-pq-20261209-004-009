import { code, CueError, natural } from './octets.js';
import type { RGB } from './score.js';
import type { Fixture, Venue } from '../fixture/venue.js';

export type CalibrationKind = 'missing' | 'invalid' | 'denied' | 'conflict';

export interface CalibrationEntry {
  name: string;
  approved: RGB;
  tolerance: number;
}

export interface CalibrationCard {
  id: string;
  version: string;
  edition: string;
  fixtures: string[];
  entries: CalibrationEntry[];
  source: string;
}

export interface CalibrationApplication {
  card: string;
  version: string;
  name: string;
  measured: RGB;
  approved: RGB;
  distance: number;
}

interface StoredEntry extends CalibrationEntry {
  card: CalibrationCard;
}

type RecordValue = Record<string, unknown>;

function asObject(value: unknown, label: string): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CueError('invalid', `${label} must be an object`);
  }
  return value as RecordValue;
}

function channel(value: unknown, label: string): number {
  return natural(value, label, 255);
}

function readRgb(value: unknown, label: string): RGB {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new CueError('invalid', `${label} must contain three channel values`);
  }
  return [channel(value[0], `${label} red`), channel(value[1], `${label} green`),
    channel(value[2], `${label} blue`)];
}

function readEntry(value: unknown, card: CalibrationCard): StoredEntry {
  const row = asObject(value, 'calibration entry');
  const name = code(row.name, 'calibration colour name');
  const approved = readRgb(row.approved, 'approved preview value');
  const tolerance = natural(row.tolerance, 'per-channel colour tolerance', 255);
  return { name, approved, tolerance, card };
}

/**
 * Parse one approved calibration card document. The source label is echoed in
 * every application so reports retain the exact card and version behind them.
 */
export function parseCard(value: unknown, source: string): CalibrationCard {
  const data = asObject(value, 'calibration card');
  const id = code(data.card, 'calibration card id');
  const version = code(data.version, 'calibration version');
  const edition = code(data.edition, 'calibration venue edition');
  if (!Array.isArray(data.fixtures) || data.fixtures.length < 1) {
    throw new CueError('invalid', `card ${id} must name at least one applicable fixture`);
  }
  const fixtures = data.fixtures.map(item => code(item, 'calibration fixture'));
  if (new Set(fixtures).size !== fixtures.length) {
    throw new CueError('invalid', `card ${id} repeats a fixture in its scope`);
  }
  if (!Array.isArray(data.entries) || data.entries.length < 1) {
    throw new CueError('invalid', `card ${id} must carry at least one colour entry`);
  }
  const names = new Set<string>();
  const entries: CalibrationEntry[] = [];
  for (const raw of data.entries) {
    const entry = readEntry(raw, { id, version, edition, fixtures, entries, source });
    if (names.has(entry.name)) {
      throw new CueError('invalid', `card ${id} repeats colour ${entry.name}`);
    }
    names.add(entry.name);
    entries.push({ name: entry.name, approved: entry.approved, tolerance: entry.tolerance });
  }
  return { id, version, edition, fixtures, entries, source };
}

function colourDistance(left: RGB, right: RGB): number {
  let total = 0;
  for (let index = 0; index < 3; index += 1) {
    total = Math.max(total, Math.abs(left[index] - right[index]));
  }
  return total;
}

function withinTolerance(measured: RGB, entry: StoredEntry): boolean {
  for (let index = 0; index < 3; index += 1) {
    if (Math.abs(measured[index] - entry.approved[index]) > entry.tolerance) {
      return false;
    }
  }
  return true;
}

/**
 * Immutable view over every approved card available to one rehearsal. Lookups
 * are scoped to a fixture, so a value can never be approved against a card that
 * does not cover that device.
 */
export class CalibrationLibrary {
  private readonly byFixture = new Map<string, StoredEntry[]>();
  readonly cards: CalibrationCard[];

  constructor(venue: Venue, cards: CalibrationCard[]) {
    const knownFixtures = new Set(venue.fixtures.map(fixture => fixture.id));
    const knownEditions = new Set(cards.map(card => card.edition));
    for (const edition of knownEditions) {
      if (edition !== venue.edition) {
        const offender = cards.find(card => card.edition === edition)!;
        throw new CueError('conflict',
          `calibration card ${offender.id} from ${offender.source} targets venue ${edition}, catalogue is ${venue.edition}`);
      }
    }
    const seen = new Set<string>();
    for (const card of cards) {
      if (seen.has(card.id)) {
        throw new CueError('conflict',
          `calibration card ${card.id} was supplied more than once (${card.source})`);
      }
      seen.add(card.id);
      for (const fixtureId of card.fixtures) {
        if (!knownFixtures.has(fixtureId)) {
          throw new CueError('missing', `card ${card.id} applies to unknown fixture ${fixtureId}`);
        }
      }
    }
    for (const card of cards) {
      for (const fixtureId of card.fixtures) {
        const list = this.byFixture.get(fixtureId) ?? [];
        for (const entry of card.entries) {
          list.push({ ...entry, card });
        }
        this.byFixture.set(fixtureId, list);
      }
    }
    this.cards = cards.map(({ id, version, edition, fixtures, entries, source }) =>
      ({ id, version, edition, fixtures, entries: entries.map(entry => ({ ...entry })), source }))
      .sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
  }

  covers(fixture: Fixture): boolean {
    return this.byFixture.has(fixture.id);
  }

  /**
   * Resolve a measured palette colour for a track on a fixture. Black and
   * deliberately dark values never need calibration. A covered fixture requires
   * a matching in-tolerance card entry; a value outside every card's scope can
   * never be approved through calibration.
   */
  resolve(fixture: Fixture, measured: RGB): CalibrationApplication | undefined {
    if (measured.every(channelValue => channelValue === 0)) {
      return undefined;
    }
    const scope = this.byFixture.get(fixture.id);
    if (!scope) {
      return undefined;
    }
    const matches = scope.filter(entry => withinTolerance(measured, entry));
    if (!matches.length) {
      throw new CueError('denied',
        `fixture ${fixture.id} colour ${measured.join(',')} is outside the tolerance of every approved card`);
    }
    matches.sort((a, b) => {
      const gap = colourDistance(measured, a.approved) - colourDistance(measured, b.approved);
      if (gap) {
        return gap;
      }
      const card = a.card.id.localeCompare(b.card.id);
      return card || a.name.localeCompare(b.name);
    });
    const winner = matches[0];
    const alternatives = matches.slice(1).filter(entry =>
      colourDistance(measured, entry.approved) === colourDistance(measured, winner.approved));
    if (alternatives.length) {
      throw new CueError('conflict',
        `fixture ${fixture.id} colour ${measured.join(',')} matches competing card entries ` +
        [winner, ...alternatives].map(entry => `${entry.card.id}/${entry.name}`).sort().join(', '));
    }
    return {
      card: winner.card.id,
      version: winner.card.version,
      name: winner.name,
      measured: [...measured] as RGB,
      approved: [...winner.approved] as RGB,
      distance: colourDistance(measured, winner.approved),
    };
  }
}
