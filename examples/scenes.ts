import { encodeScore, type Score } from '../src/file/score.js';
import type { Venue } from '../src/fixture/venue.js';

export const venue: Venue = {
  edition:'walk-v1',
  circuits:[
    { id:'north', soft:100, hard:140 },
    { id:'square', soft:60, hard:100 },
  ],
  fixtures:[
    { id:'arch', zone:'bridge', circuit:'north', channels:[90,75,10],blend:true,groups:['paper','thread'] },
    { id:'rail', zone:'bridge', circuit:'north', channels:[60,65,15],blend:false,groups:['paper'] },
    { id:'tree', zone:'plaza', circuit:'square', channels:[40,65,25],blend:true,groups:['thread'] },
    { id:'steps', zone:'plaza', circuit:'square', channels:[40,60,30],blend:true,groups:['paper','thread'] },
  ],
};
export const opening: Score = {
  edition:'walk-v1',
  title:'opening',
  producer:'paper',
  palette:[[255,0,0],[0,255,0],[0,0,255]],
  tracks:[
    { fixture:'arch',label:'glow',start:0,mode:'add',runs:[
      { duration:10,colour:0,level:63 }, { duration:5,colour:0,level:0 },
      { duration:5,colour:1,level:63 },
    ] },
    { fixture:'rail',label:'edge',start:5,mode:'exclusive',runs:[
      { duration:10,colour:0,level:63 }, { duration:5,colour:1,level:63 },
    ] },
  ],
};
export const interlude: Score = {
  edition:'walk-v1',
  title:'weave',
  producer:'thread',
  palette:[[0,0,255],[0,255,0],[255,0,0]],
  tracks:[
    { fixture:'arch',label:'accents',start:7,mode:'add',runs:[{ duration:3,colour:1,level:63 }] },
    { fixture:'tree',label:'branches',start:10,mode:'add',runs:[{ duration:10,colour:1,level:63 }] },
  ],
};

// Two creative generations export the same named gold from different era cards.
// The approved preview value is identical, but each team keeps its own measured
// RGB, so the per-fixture load basis must never be copied between them.
export const modernGold: Score = {
  edition:'walk-v1',
  title:'modern-gold',
  producer:'paper',
  palette:[[255,225,34]],
  tracks:[
    { fixture:'arch',label:'gold-wash',start:0,mode:'add',
      runs:[{ duration:8,colour:0,level:63 }] },
  ],
};

export const vintageGold: Score = {
  edition:'walk-v1',
  title:'vintage-gold',
  producer:'thread',
  palette:[[246,214,40]],
  tracks:[
    { fixture:'steps',label:'gold-wash',start:0,mode:'add',
      runs:[{ duration:8,colour:0,level:63 }] },
  ],
};

export function packet(score: Score = opening): Buffer {
  return encodeScore(structuredClone(score));
}
