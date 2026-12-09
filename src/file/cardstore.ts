import { stat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CueError } from './octets.js';
import { decodeJson, readAtMost } from './system.js';
import { parseCard, type CalibrationCard } from './calibration.js';

const MAX_CARD_BYTES = 32 * 1024;

/**
 * Expand one file or directory path into the card documents it contains.
 * Directory entries are read in sorted order so a replay is deterministic.
 */
async function cardFiles(path: string): Promise<string[]> {
  const target = resolve(path);
  const info = await stat(target).catch((error: unknown) => {
    throw new CueError('missing',
      `cannot open calibration source ${target}: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (info.isDirectory()) {
    const files = (await readdir(target)).sort().filter(name => name.endsWith('.json'))
      .map(name => join(target, name));
    if (!files.length) {
      throw new CueError('missing', `calibration directory ${target} contains no card documents`);
    }
    return files;
  }
  if (!info.isFile()) {
    throw new CueError('invalid', `calibration source ${target} must be a file or directory`);
  }
  return [target];
}

/**
 * Load calibration cards from a mix of file and directory paths. Every failure
 * keeps the offending path in the message so a misplaced old card or a corrupt
 * document can be located immediately.
 */
export async function loadCards(paths: string[]): Promise<CalibrationCard[]> {
  const cards: CalibrationCard[] = [];
  for (const path of paths) {
    for (const file of await cardFiles(path)) {
      let document: unknown;
      try {
        document = decodeJson(await readAtMost(file, MAX_CARD_BYTES));
      } catch (error) {
        if (error instanceof CueError) {
          throw new CueError(error.kind, `calibration card ${file}: ${error.message}`);
        }
        throw error;
      }
      cards.push(parseCard(document, file));
    }
  }
  return cards;
}
