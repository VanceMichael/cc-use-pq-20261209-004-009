import { CueError } from '../file/octets.js';
import type { CalibrationApplication } from '../file/calibration.js';
import type { Mode, RGB } from '../file/score.js';
import type { AdmittedTrack, Fixture } from '../fixture/venue.js';

export interface ChannelBasis {
  channel: 'red' | 'green' | 'blue';
  measured: number;
  rating: number;
  units: number;
}

export interface LampBasis {
  channels: ChannelBasis[];
  units: number;
  amount: number;
  calibrated: CalibrationApplication[];
}

interface Contribution {
  id: string;
  colour: RGB;
  raw: RGB;
  mode: Mode;
  calibration?: CalibrationApplication;
}

interface Edge {
  tick: number;
  incoming?: Contribution;
  id: string;
}

export interface LampSlice {
  start: number;
  end: number;
  fixture: Fixture;
  colour: RGB;
  actualColour: RGB;
  tracks: string[];
  basis: LampBasis;
}

function tint(rgb: RGB, level: number): RGB {
  return [
    Math.round(rgb[0] * level / 63),
    Math.round(rgb[1] * level / 63),
    Math.round(rgb[2] * level / 63),
  ];
}

function schedule(tracks: AdmittedTrack[]): Map<Fixture, Edge[]> {
  const events = new Map<Fixture, Edge[]>();
  for (const { fixture, score, track, calibrations } of tracks) {
    const id = `${score.producer}/${score.title}/${track.label}`;
    const existing = events.get(fixture);
    const edges = existing ?? [];
    if (!existing) {
      events.set(fixture, edges);
    }
    let tick = track.start;
    for (const run of track.runs) {
      const measured = tint(score.palette[run.colour], run.level);
      const calibration = calibrations?.get(run.colour);
      const incoming: Contribution = {
        id,
        colour: calibration ? tint(calibration.approved, run.level) : measured,
        raw: measured,
        mode: track.mode,
      };
      if (calibration) {
        incoming.calibration = calibration;
      }
      edges.push({ tick, id, incoming });
      tick += run.duration;
    }
    edges.push({ tick, id });
  }
  return events;
}

function combined(active: Map<string,Contribution>, fixture: Fixture, tick: number): {
  colour: RGB;
  actual: RGB;
} {
  let red = 0;
  let green = 0;
  let blue = 0;
  let rawRed = 0;
  let rawGreen = 0;
  let rawBlue = 0;
  for (const entry of active.values()) {
    if (entry.mode === 'exclusive' && active.size > 1) {
      throw new CueError('conflict', `exclusive overlap on ${fixture.id} at tick ${tick} (${[...active.keys()].sort().join(', ')})`);
    }
    red += entry.colour[0];
    green += entry.colour[1];
    blue += entry.colour[2];
    rawRed += entry.raw[0];
    rawGreen += entry.raw[1];
    rawBlue += entry.raw[2];
  }
  return {
    colour: [Math.min(red, 255), Math.min(green, 255), Math.min(blue, 255)],
    actual: [Math.min(rawRed, 255), Math.min(rawGreen, 255), Math.min(rawBlue, 255)],
  };
}

function sameCalibration(list: CalibrationApplication[], other: CalibrationApplication[]): boolean {
  return list.length === other.length && list.every((entry, index) =>
    entry.card === other[index].card && entry.version === other[index].version &&
    entry.name === other[index].name);
}

function comparable(a: LampSlice, b: LampSlice): boolean {
  return a.end === b.start &&
    a.colour.every((value, index) => value === b.colour[index]) &&
    a.actualColour.every((value, index) => value === b.actualColour[index]) &&
    a.tracks.length === b.tracks.length && a.tracks.every((value, index) => value === b.tracks[index]) &&
    sameCalibration(a.basis.calibrated, b.basis.calibrated);
}

const channelNames: ChannelBasis['channel'][] = ['red', 'green', 'blue'];

function basisOf(active: Map<string,Contribution>, fixture: Fixture, actual: RGB): LampBasis {
  const channels = actual.map((measured, index) => {
    const rating = fixture.channels[index];
    return { channel: channelNames[index], measured, rating, units: measured * rating };
  });
  const units = channels.reduce((sum, row) => sum + row.units, 0);
  const calibrated = [...active.values()]
    .filter((entry): entry is Contribution & { calibration: CalibrationApplication } =>
      entry.calibration !== undefined && entry.raw.some(value => value > 0))
    .map(entry => entry.calibration)
    .filter((entry, index, list) =>
      list.findIndex(other => other.card === entry.card && other.name === entry.name) === index)
    .sort((a, b) => a.card.localeCompare(b.card) || a.name.localeCompare(b.name));
  return { channels, units, amount: units / 255, calibrated };
}

export function compose(tracks: AdmittedTrack[]): LampSlice[] {
  const slices: LampSlice[] = [];
  for (const [fixture, edges] of schedule(tracks)) {
    edges.sort((a,b) => a.tick - b.tick || a.id.localeCompare(b.id));
    const active = new Map<string,Contribution>();
    let index = 0;
    let previous: LampSlice | undefined;
    while (index < edges.length) {
      const tick = edges[index].tick;
      do {
        const change = edges[index];
        if (change.incoming) {
          active.set(change.id,change.incoming);
        } else {
          active.delete(change.id);
        }
        index += 1;
      } while (index < edges.length && edges[index].tick === tick);
      const next = edges[index]?.tick;
      if (!active.size || next === undefined) {
        continue;
      }
      const { colour, actual } = combined(active, fixture, tick);
      const current: LampSlice = {
        start: tick, end: next, fixture, colour, actualColour: actual,
        tracks: [...active.keys()].sort(),
        basis: basisOf(active, fixture, actual),
      };
      if (previous && comparable(previous,current)) {
        // Merged slices span several edge intervals: the active contribution
        // set changes inside the span, so recompute the basis for this interval
        // rather than carrying a stale calibration provenance forward.
        previous.end = next;
        previous.basis = basisOf(active, fixture, current.actualColour);
      } else {
        previous = current;
        slices.push(current);
      }
    }
  }
  return slices.sort((a,b) => a.start - b.start || a.fixture.id.localeCompare(b.fixture.id) || a.end - b.end);
}