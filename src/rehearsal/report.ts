import { code, CueError, hash, natural } from '../file/octets.js';
import { decodeScore, MAX_TICK, type RGB } from '../file/score.js';
import { CalibrationLibrary, type CalibrationApplication, type CalibrationCard } from '../file/calibration.js';
import { admit, parseVenue, type AdmittedTrack, type Venue } from '../fixture/venue.js';
import { compose, type LampBasis } from '../timeline/compose.js';
import { auditLoad, type PowerReport } from './load.js';

export interface LampView {
  id: string;
  zone: string;
  circuit: string;
  start: number;
  end: number;
  colour: RGB;
  actualColour: RGB;
  tracks: string[];
  basis: LampBasis;
}

export interface Rehearsal {
  edition: string;
  fingerprint: string;
  scores: { title: string; producer: string; fingerprint: string }[];
  calibrations: CalibrationCard[];
  policy: { fixture: string; zone: string; circuit: string }[];
  horizon: number;
  outcome: 'clear' | 'attention' | 'blocked';
  lamps: LampView[];
  load: PowerReport[];
}

function resolveCalibrations(tracks: AdmittedTrack[], library: CalibrationLibrary): void {
  for (const admitted of tracks) {
    if (!library.covers(admitted.fixture)) {
      continue;
    }
    const resolved = new Map<number, CalibrationApplication>();
    for (const run of admitted.track.runs) {
      const existing = resolved.get(run.colour);
      if (existing) {
        continue;
      }
      const measured = admitted.score.palette[run.colour];
      const application = library.resolve(admitted.fixture, measured);
      if (application) {
        resolved.set(run.colour, application);
      }
    }
    if (resolved.size) {
      admitted.calibrations = resolved;
    }
  }
}

export function rehearse(
  input: unknown,
  packets: Buffer[],
  library: CalibrationLibrary | undefined = undefined,
): Rehearsal {
  natural(packets.length, 'number of score packets', 16, 1);
  const venue = parseVenue(input);
  const cards = library?.cards ?? [];
  const received = packets.map(decodeScore);
  const tracks = admit(venue, received);
  if (library) {
    resolveCalibrations(tracks, library);
  }
  const scores = [...new Map(received.map(row => [row.fingerprint,{ title: row.title,
    producer: row.producer, fingerprint: row.fingerprint }])).values()].sort((a,b) =>
      a.producer.localeCompare(b.producer) || a.title.localeCompare(b.title));
  const snapshot = compose(tracks);
  const load = auditLoad(venue,snapshot);
  const fingerprint = hash(JSON.stringify([venue,scores,cards])).toString('hex');
  const horizon = snapshot.reduce((end,row) => Math.max(end,row.end),0);
  const outcome = load.some(row => row.blockedDuration > 0) ? 'blocked'
    : load.some(row => row.noticeDuration > 0) ? 'attention' : 'clear';
  const lamps = snapshot.map(({ fixture, basis, ...rest }) => ({
    id: fixture.id, zone: fixture.zone, circuit:fixture.circuit, basis, ...rest,
  }));
  const policy = venue.fixtures.map(row => ({ fixture:row.id, zone:row.zone, circuit:row.circuit }));
  return { edition:venue.edition, fingerprint, scores, calibrations: cards,
    horizon, outcome, policy, lamps, load };
}

export function viewAt(report: Rehearsal, tick: number, zone?: string) {
  natural(tick,'preview tick',MAX_TICK);
  if (zone !== undefined) {
    code(zone, 'zone');
    if (!report.policy.some(item => item.zone === zone)) {
      throw new CueError('missing', 'preview zone does not occur in catalogue');
    }
  }
  const active = new Map(report.lamps.filter(lamp => lamp.start <= tick && tick < lamp.end)
    .map(lamp => [lamp.id,lamp]));
  const relevant = report.policy.filter(item => zone === undefined || item.zone === zone);
  return {
    tick,
    edition: report.edition,
    fingerprint: report.fingerprint,
    lamps: relevant.map(item => {
      const lit = active.get(item.fixture);
      return { ...item, colour:lit?.colour ?? [0,0,0],
        actualColour:lit?.actualColour ?? [0,0,0],
        tracks:lit?.tracks ?? [], basis:lit?.basis ?? null };
    }),
    power: report.load.map(circuit => {
      const span = circuit.spans.find(view => view.start <= tick && tick < view.end);
      return { circuit:circuit.circuit, amount:span?.amount ?? 0, state:span?.state ?? 'normal' };
    }),
  };
}

export interface LaneSummary {
  zone: string;
  usedTicks: number;
  litTicks: number;
  fixtures: number;
  usableFixtures: number;
}

interface TimeSlice {
  start: number;
  end: number;
}

function covered(windows: TimeSlice[]): number {
  windows.sort((a,b) => a.start - b.start || a.end - b.end);
  let total = 0;
  let end = 0;
  for (const window of windows) {
    if (window.end > end) {
      total += window.end - Math.max(end,window.start);
      end = window.end;
    }
  }
  return total;
}

export function summarizeZones(report: Rehearsal): LaneSummary[] {
  const zones = new Map<string,{fixtures:number; used:Set<string>; schedule:TimeSlice[]; lit:TimeSlice[]}>();
  for (const item of report.policy) {
    const previous = zones.get(item.zone);
    if (previous) {
      previous.fixtures += 1;
    } else {
      zones.set(item.zone,{ fixtures:1, used:new Set(), schedule:[], lit:[] });
    }
  }
  for (const row of report.lamps) {
    const tally = zones.get(row.zone)!;
    const window = { start:row.start, end:row.end };
    tally.used.add(row.id);
    tally.schedule.push(window);
    if (row.colour.some(value => value > 0)) {
      tally.lit.push(window);
    }
  }
  return [...zones.entries()].sort(([a],[b]) => a.localeCompare(b))
    .map(([zone,data]) => ({ zone, usedTicks:covered(data.schedule),litTicks:covered(data.lit),
      fixtures:data.fixtures,usableFixtures:data.used.size }));
}

export function scoreCatalogue(input: unknown): Venue {
  return parseVenue(input);
}
