import { code, CueError, natural } from './file/octets.js';
import { decodeScore, MAX_SCORE, MAX_TICK } from './file/score.js';
import { extractWindow } from './file/window.js';
import { summarizeContributions } from './rehearsal/contributors.js';
import { inspectCoverage } from './rehearsal/coverage.js';
import { isolateEvidence } from './rehearsal/evidence.js';
import { packScript } from './file/import.js';
import { compareRehearsals } from './rehearsal/difference.js';
import { decodeJson, readAtMost, writeReport } from './file/system.js';
import { loadCards } from './file/cardstore.js';
import { CalibrationLibrary } from './file/calibration.js';
import { rehearse, scoreCatalogue, summarizeZones, viewAt } from './rehearsal/report.js';

const MAX_VENUE_BYTES = 96 * 1024;
const usage = [
  'npm start -- catalogue VENUE',
  'npm start -- cards CARD-OR-DIR...',
  'npm start -- inspect PACK',
  'npm start -- audit VENUE REPORT [--card CARD-OR-DIR]... PACK...',
  'npm start -- frame VENUE TICK ZONE-OR-ALL [--card CARD-OR-DIR]... PACK...',
  'npm start -- pack SCRIPT PACK',
  'npm start -- extract PACK OUT TITLE FROM TO [TRACK...]',
  'npm start -- evidence VENUE FROM TO [--card CARD-OR-DIR]... PACK...',
  'npm start -- compare VENUE [--card CARD-OR-DIR]... BEFORE-PACK... -- AFTER-PACK...',
];

async function packets(paths: string[]): Promise<Buffer[]> {
  natural(paths.length, 'number of score paths', 16, 1);
  const files: Buffer[] = [];
  for (const path of paths) {
    files.push(await readAtMost(path, MAX_SCORE));
  }
  return files;
}

function print(data: unknown): void {
  console.log(JSON.stringify(data,null,2));
}

function readTick(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new CueError('invalid', 'tick must be a nonnegative integer');
  }
  return natural(Number(value),'tick',MAX_TICK);
}

/** Pull repeatable --card flags out of a command argument list. */
function withCards(args: string[]): { cards: string[]; rest: string[] } {
  const cards: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--card') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new CueError('invalid', '--card must name a card file or directory');
      }
      cards.push(value);
      index += 1;
    } else {
      rest.push(args[index]);
    }
  }
  return { cards, rest };
}

async function main([method, ...args]: string[]): Promise<void> {
  if (!method || method === '--help') {
    console.log(usage.join('\n'));
    return;
  }
  if (method === 'inspect' && args.length === 1) {
    print(decodeScore(await readAtMost(args[0], MAX_SCORE)));
    return;
  }
  if (method === 'catalogue' && args.length === 1) {
    print(scoreCatalogue(decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES))));
    return;
  }
  if (method === 'cards' && args.length >= 1) {
    print(await loadCards(args));
    return;
  }
  if (method === 'pack' && args.length === 2) {
    const value = decodeJson(await readAtMost(args[0], MAX_VENUE_BYTES));
    const packet = packScript(value);
    await writeReport(args[1], packet);
    print({ bytes:packet.length, path:args[1] });
    return;
  }
  if (method === 'compare' && args.length >= 4) {
    const { cards, rest } = withCards(args);
    const gap = rest.indexOf('--',1);
    if (gap < 2 || gap === rest.length - 1 || rest.lastIndexOf('--') !== gap) {
      throw new CueError('invalid','compare needs at least one packet on each side of --');
    }
    const venue = scoreCatalogue(decodeJson(await readAtMost(rest[0], MAX_VENUE_BYTES)));
    const library = cards.length ? new CalibrationLibrary(venue, await loadCards(cards)) : undefined;
    const left = rehearse(venue,await packets(rest.slice(1,gap)),library);
    const right = rehearse(venue,await packets(rest.slice(gap + 1)),library);
    print(compareRehearsals(left,right));
    return;
  }
  if (method === 'extract' && args.length >= 5) {
    const [input, output, title, from, to, ...labels] = args;
    const range = await readAtMost(input,MAX_SCORE);
    const result = extractWindow(range,{ start:readTick(from),end:readTick(to) },title,labels);
    await writeReport(output,result.packet);
    print({ path:output,sources:result.sources });
    return;
  }
  if (method === 'evidence' && args.length >= 4) {
    const { cards, rest } = withCards(args);
    const [venuePath, from, to, ...files] = rest;
    const venue = scoreCatalogue(decodeJson(await readAtMost(venuePath,MAX_VENUE_BYTES)));
    const library = cards.length ? new CalibrationLibrary(venue, await loadCards(cards)) : undefined;
    const report = rehearse(venue,await packets(files),library);
    const window = { from:readTick(from),to:readTick(to) };
    const evidence = isolateEvidence(report,window,[]);
    print({ ...evidence,coverage:inspectCoverage(report,window.from,window.to) });
    return;
  }
  if (method === 'audit' && args.length >= 3) {
    const { cards, rest } = withCards(args);
    const venue = scoreCatalogue(decodeJson(await readAtMost(rest[0], MAX_VENUE_BYTES)));
    const library = cards.length ? new CalibrationLibrary(venue, await loadCards(cards)) : undefined;
    const report = rehearse(venue, await packets(rest.slice(2)), library);
    const result = { ...report, zones:summarizeZones(report), contributions:summarizeContributions(report) };
    await writeReport(rest[1],JSON.stringify(result,null,2) + '\n');
    print({ outcome: report.outcome, fingerprint: report.fingerprint,
      cards: report.calibrations.map(card => `${card.id}@${card.version}`), path: rest[1] });
    if (report.outcome === 'blocked') {
      process.exitCode = 2;
    }
    return;
  }
  if (method === 'frame' && args.length >= 4) {
    const { cards, rest } = withCards(args);
    const venue = scoreCatalogue(decodeJson(await readAtMost(rest[0], MAX_VENUE_BYTES)));
    const tick = readTick(rest[1]);
    const zone = rest[2] === 'ALL' ? undefined : code(rest[2],'preview zone');
    const library = cards.length ? new CalibrationLibrary(venue, await loadCards(cards)) : undefined;
    print(viewAt(rehearse(venue,await packets(rest.slice(3)),library),tick,zone));
    return;
  }
  throw new CueError('invalid',usage.join('\n'));
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof CueError) {
    console.error(JSON.stringify({kind:error.kind,error:error.message,offset:error.offset}));
  } else {
    console.error(JSON.stringify({kind:'io',error:error instanceof Error ? error.message : String(error)}));
  }
  process.exitCode = 1;
});
