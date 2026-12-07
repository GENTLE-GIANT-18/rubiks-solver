// Rubik's Cube solver — make.fun "Build the best Rubik's Cube solver, 6 December 2026".
// One program answers all 10 instances of a set in one run, deterministically,
// within the 60 s wall budget (all cut-offs are node counts, never the clock).
//
// Method (own implementation of Kociemba's two-phase idea, written from the
// cubie model up): phase 1 reduces the cube to the G1 subgroup (all corners
// and edges oriented, middle edges in the middle slice) with IDA* over the
// twist/flip/slice coordinates; phase 2 solves inside G1 with IDA* over the
// corner-permutation / edge-permutation / middle-permutation coordinates.
// For every cube we try 3 phase-1 axes (U/D, R/L, F/B, by relabelling the
// facelets) and the inverse cube, enumerate many phase-1 solutions at the
// minimal phase-1 depth, run optimal phase 2 on each, and keep the shortest
// total. Every emitted solution is verified by applying it to the scrambled
// cube before it is written out.
//
// Input:  /input/<id>/cube.txt — one 54-letter facelet string, Kociemba order
//         (faces U, R, F, D, L, B, each row-major), letters U/R/F/D/L/B.
// Output: /output/<id>/solution.txt — space-separated moves, e.g. "R U R' U'",
//         one line. Half-turn metric: U, U2, U' each count one move.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ faces
// Face indices: U=0, R=1, F=2, D=3, L=4, B=5. Move index = face*3 + turn,
// turn 0 = clockwise, 1 = 180, 2 = counter-clockwise (as seen from outside).
const FACE = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 } as const;
const FACE_LETTER = ['U', 'R', 'F', 'D', 'L', 'B'];
// Corner positions: URF=0, UFL=1, ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7.
// Edge positions: UR=0, UF=1, UL=2, UB=3, DR=4, DF=5, DL=6, DB=7,
//                 FR=8, FL=9, BL=10, BR=11.

// ------------------------------------------------------- move cubes (base)
// moveCube[f] is the clockwise quarter turn of face f, in Kociemba's form:
// cp[i] = position the cubie now at i came from; co[i] = twist added to the
// corner arriving at i (mod 3); ep/eo likewise for edges (mod 2).
// These six are the only hand-entered tables; all 18 moves are composed
// from them, and the test harness checks them against hand-derived facelet
// strings for R and U plus group-theoretic identities.
const CP_BASE: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO_BASE: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const EP_BASE: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO_BASE: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

type MoveCube = { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array };

// Compose two move cubes: apply a first, then b (result = b after a).
function composeMove(a: MoveCube, b: MoveCube): MoveCube {
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]]!;
    co[i] = (a.co[b.cp[i]]! + b.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]]!;
    eo[i] = (a.eo[b.ep[i]]! + b.eo[i]!) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves: index face*3 + (0 = cw, 1 = 180, 2 = ccw).
const MOVES: MoveCube[] = [];
for (let f = 0; f < 6; f++) {
  const base: MoveCube = {
    cp: Int8Array.from(CP_BASE[f]!),
    co: Int8Array.from(CO_BASE[f]!),
    ep: Int8Array.from(EP_BASE[f]!),
    eo: Int8Array.from(EO_BASE[f]!),
  };
  const twice = composeMove(base, base);
  const thrice = composeMove(twice, base);
  MOVES.push(base, twice, thrice);
}
// Move names, e.g. "U", "U2", "U'".
const MOVE_NAME: string[] = [];
for (let f = 0; f < 6; f++) {
  MOVE_NAME.push(FACE_LETTER[f]!, FACE_LETTER[f]! + '2', FACE_LETTER[f]! + "'");
}
// Inverse move of each move index.
const MOVE_INV = new Int8Array(18);
for (let f = 0; f < 6; f++) {
  MOVE_INV[f * 3] = f * 3 + 2;
  MOVE_INV[f * 3 + 1] = f * 3 + 1;
  MOVE_INV[f * 3 + 2] = f * 3;
}
// Face of each move index (0..5).
const MOVE_FACE = new Int8Array(18);
for (let f = 0; f < 6; f++) for (let t = 0; t < 3; t++) MOVE_FACE[f * 3 + t] = f;
// Opposite face pairs: U<->D, R<->L, F<->B.
const OPP_FACE = [3, 4, 5, 0, 1, 2];

// ------------------------------------------------------------- cubie cube
// A cube state: cp[i] = cubie at corner position i, co[i] its twist;
// ep[i] = edge cubie at edge position i, eo[i] its flip.
type Cube = { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array };

function solvedCube(): Cube {
  const cp = new Int8Array(8);
  const co = new Int8Array(8);
  const ep = new Int8Array(12);
  const eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) cp[i] = i;
  for (let i = 0; i < 12; i++) ep[i] = i;
  return { cp, co, ep, eo };
}

function cloneCube(c: Cube): Cube {
  return { cp: Int8Array.from(c.cp), co: Int8Array.from(c.co), ep: Int8Array.from(c.ep), eo: Int8Array.from(c.eo) };
}

// Apply move m to cube c in place (c then m).
function applyMove(c: Cube, m: number): void {
  const mc = MOVES[m]!;
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Int8Array(8);
  const nco = new Int8Array(8);
  const nep = new Int8Array(12);
  const neo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = cp[mc.cp[i]!]!;
    nco[i] = (co[mc.cp[i]!]! + mc.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = ep[mc.ep[i]!]!;
    neo[i] = (eo[mc.ep[i]!]! + mc.eo[i]!) % 2;
  }
  c.cp.set(ncp); c.co.set(nco); c.ep.set(nep); c.eo.set(neo);
}

function isSolved(c: Cube): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Inverse of a cube state.
function inverseCube(c: Cube): Cube {
  const out = solvedCube();
  for (let i = 0; i < 8; i++) {
    out.cp[c.cp[i]!] = i;
    out.co[c.cp[i]!] = (3 - c.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[c.ep[i]!] = i;
    out.eo[c.ep[i]!] = c.eo[i]!;
  }
  return out;
}

// ------------------------------------------------------ facelet conversion
// Facelet indices of each corner / edge position (Kociemba order).
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
// Home faces of each corner / edge cubie, in the same order as above.
const CORNER_COLOR: number[][] = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
const EDGE_COLOR: number[][] = [
  [0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2],
  [3, 4], [3, 5], [2, 1], [2, 4], [5, 4], [5, 1],
];

const LETTER_TO_FACE: Record<string, number> = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// Parse a 54-letter facelet string into a cubie cube. Returns null when the
// string is malformed or does not describe a valid cube.
function faceletsToCube(s: string): Cube | null {
  const t = s.replace(/\s+/g, '');
  if (t.length !== 54) return null;
  const f = new Int8Array(54);
  const count = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 54; i++) {
    const v = LETTER_TO_FACE[t[i]!];
    if (v === undefined) return null;
    f[i] = v;
    count[v]!++;
  }
  for (let k = 0; k < 6; k++) if (count[k] !== 9) return null;
  const cube = solvedCube();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i]!;
    let ori = -1;
    for (let o = 0; o < 3; o++) {
      const c = f[fl[o]!]!;
      if (c === 0 || c === 3) { ori = o; break; }
    }
    if (ori < 0) return null;
    const col1 = f[fl[(ori + 1) % 3]!]!;
    const col2 = f[fl[(ori + 2) % 3]!]!;
    let found = false;
    for (let j = 0; j < 8; j++) {
      if (col1 === CORNER_COLOR[j]![1] && col2 === CORNER_COLOR[j]![2]) {
        cube.cp[i] = j;
        cube.co[i] = ori;
        found = true;
        break;
      }
    }
    if (!found) return null;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i]!;
    const a = f[fl[0]!]!;
    const b = f[fl[1]!]!;
    let found = false;
    for (let j = 0; j < 12; j++) {
      if (a === EDGE_COLOR[j]![0] && b === EDGE_COLOR[j]![1]) {
        cube.ep[i] = j; cube.eo[i] = 0; found = true; break;
      }
      if (a === EDGE_COLOR[j]![1] && b === EDGE_COLOR[j]![0]) {
        cube.ep[i] = j; cube.eo[i] = 1; found = true; break;
      }
    }
    if (!found) return null;
  }
  // Validity: orientation sums and permutation parity.
  let coSum = 0, eoSum = 0;
  for (let i = 0; i < 8; i++) coSum += cube.co[i]!;
  for (let i = 0; i < 12; i++) eoSum += cube.eo[i]!;
  if (coSum % 3 !== 0 || eoSum % 2 !== 0) return null;
  let cpPar = 0, epPar = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (cube.cp[i]! > cube.cp[j]!) cpPar ^= 1;
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (cube.ep[i]! > cube.ep[j]!) epPar ^= 1;
  if (cpPar !== epPar) return null;
  return cube;
}

// Convert a cubie cube back to a 54-letter facelet string.
function cubeToFacelets(c: Cube): string {
  // Centres never move: U=4, R=13, F=22, D=31, L=40, B=49.
  const f = ['U', 'U', 'U', 'U', 'U', 'U', 'U', 'U', 'U',
    'R', 'R', 'R', 'R', 'R', 'R', 'R', 'R', 'R',
    'F', 'F', 'F', 'F', 'F', 'F', 'F', 'F', 'F',
    'D', 'D', 'D', 'D', 'D', 'D', 'D', 'D', 'D',
    'L', 'L', 'L', 'L', 'L', 'L', 'L', 'L', 'L',
    'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B'];
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i]!;
    const cubie = c.cp[i]!;
    const ori = c.co[i]!;
    for (let o = 0; o < 3; o++) {
      f[fl[o]!] = FACE_LETTER[CORNER_COLOR[cubie]![(o - ori + 3) % 3]!]!;
    }
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i]!;
    const edge = c.ep[i]!;
    const ori = c.eo[i]!;
    f[fl[0]!] = FACE_LETTER[EDGE_COLOR[edge]![ori]!]!;
    f[fl[1]!] = FACE_LETTER[EDGE_COLOR[edge]![1 - ori]!]!;
  }
  return f.join('');
}

// Relabel facelets by a whole-cube rotation: newBlock[g] = oldBlock[inv[g]],
// where inv maps a new face to the old face now sitting there. `inv` is an
// array of 6 old-face indices, one per new face.
function relabelFacelets(s: string, inv: number[]): string {
  const out = new Array<string>(54);
  for (let g = 0; g < 6; g++) {
    const src = inv[g]!;
    for (let k = 0; k < 9; k++) out[g * 9 + k] = s[src * 9 + k]!;
  }
  return out.join('');
}

// ---------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    CNK[n]![k] = k === 0 || k === n ? 1 : k > n ? 0 : CNK[n - 1]![k - 1]! + CNK[n - 1]![k]!;
  }
}

// Factorial rank of a permutation of 0..n-1 (n = arr.length).
function permRank(arr: number[] | Int8Array): number {
  const n = arr.length;
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (arr[j]! < arr[i]!) smaller++;
    rank += smaller * FACT[n - 1 - i]!;
  }
  return rank;
}

// Inverse of permRank: write the permutation of 0..n-1 with the given rank.
function permUnrank(rank: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i]!;
    const idx = Math.floor(rank / f);
    rank -= idx * f;
    out[i] = avail.splice(idx, 1)[0]!;
  }
}

// Colex rank of a sorted position list (k positions chosen from n slots).
function combRank(pos: number[]): number {
  let rank = 0;
  for (let i = 0; i < pos.length; i++) rank += CNK[pos[i]!]![i + 1]!;
  return rank;
}

// Inverse of combRank: positions (ascending) of the k-subset with this rank.
function combUnrank(rank: number, k: number, n: number, out: number[]): void {
  let r = rank;
  let top = n - 1;
  for (let i = k - 1; i >= 0; i--) {
    let p = i; // smallest possible
    while (p + 1 <= top && CNK[p + 1]![i + 1]! <= r) p++;
    out[i] = p;
    r -= CNK[p]![i + 1]!;
    top = p - 1;
  }
}

// ------------------------------------------------------------ coordinates
// twist: 0..2186, from co[0..6]. flip: 0..2047, from eo[0..10].
// slice: 0..494, (combination of the 4 middle-edge positions) * 24 +
//        (permutation of the 4 middle edges).
// cornerPerm: 0..40319, factorial rank of cp.
// edgePermUD: 0..665279, (combination of the 6 UD-edge positions) * 720 +
//        (permutation of the 6 UD edges).
// middlePerm: 0..23, factorial rank of the 4 middle edges in slots 8..11.
function getTwist(c: Cube): number {
  let r = 0;
  for (let i = 0; i < 7; i++) r = 3 * r + c.co[i]!;
  return r;
}
function setTwist(c: Cube, v: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; sum += v % 3; v = Math.floor(v / 3); }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function getFlip(c: Cube): number {
  let r = 0;
  for (let i = 0; i < 11; i++) r = 2 * r + c.eo[i]!;
  return r;
}
function setFlip(c: Cube, v: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; sum += v % 2; v = Math.floor(v / 2); }
  c.eo[11] = sum % 2;
}
// slice: 0..494, (combination of the 8 UD-edge positions) * 24 +
//        (permutation of the 4 middle edges in slot order).
// The UD positions rank 0 for the solved cube ([0..7]).
function getSlice(c: Cube): number {
  const pos: number[] = [];
  const ord: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (c.ep[i]! < 8) pos.push(i);
    else ord.push(c.ep[i]! - 8);
  }
  return 24 * combRank(pos) + permRank(ord);
}
function setSlice(c: Cube, v: number): void {
  const a = Math.floor(v / 24);
  const b = v % 24;
  const pos: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  const ord: number[] = [0, 0, 0, 0];
  combUnrank(a, 8, 12, pos);
  permUnrank(b, 4, ord);
  const isUD = new Array<boolean>(12).fill(false);
  for (const p of pos) isUD[p] = true;
  let u = 0, m = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = isUD[i]! ? u++ : ord[m++]! + 8;
}
function getCornerPerm(c: Cube): number {
  return permRank(c.cp);
}
function setCornerPerm(c: Cube, v: number): void {
  const out: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  permUnrank(v, 8, out);
  for (let i = 0; i < 8; i++) { c.cp[i] = out[i]!; c.co[i] = 0; }
}
function getEdgePermUD(c: Cube): number {
  const pos: number[] = [];
  const ord: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (c.ep[i]! < 6) { pos.push(i); ord.push(c.ep[i]!); }
  }
  return 720 * combRank(pos) + permRank(ord);
}
function setEdgePermUD(c: Cube, v: number): void {
  const a = Math.floor(v / 720);
  const b = v % 720;
  const pos: number[] = [0, 0, 0, 0, 0, 0];
  const ord: number[] = [0, 0, 0, 0, 0, 0];
  combUnrank(a, 6, 12, pos);
  permUnrank(b, 6, ord);
  for (let i = 0; i < 12; i++) c.ep[i] = -1;
  for (let k = 0; k < 6; k++) c.ep[pos[k]!] = ord[k]!;
  let m = 8;
  for (let i = 0; i < 12; i++) if (c.ep[i] === -1) c.ep[i] = m++;
}
function getMiddlePerm(c: Cube): number {
  const ord: number[] = [];
  for (let i = 8; i < 12; i++) ord.push(c.ep[i]! - 8);
  return permRank(ord);
}
function setMiddlePerm(c: Cube, v: number): void {
  const out: number[] = [0, 0, 0, 0];
  permUnrank(v, 4, out);
  for (let i = 0; i < 8; i++) c.ep[i] = i;
  for (let k = 0; k < 4; k++) c.ep[8 + k] = out[k]! + 8;
}

// -------------------------------------------------------------- move tables
// G1 moves (phase 2): U, U2, U', D, D2, D', R2, L2, F2, B2.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Destination slot of the edge cubie currently at slot s, under move m:
// posOf[m][s] = s' where the edge at s moves to s'.
const EDGE_POS_OF: number[][] = [];
for (let m = 0; m < 18; m++) {
  const dest = new Array<number>(12).fill(-1);
  const epMove = MOVES[m]!.ep;
  for (let i = 0; i < 12; i++) dest[epMove[i]!] = i;
  EDGE_POS_OF.push(dest);
}

// Tables (built once at startup by buildTables()).
let TWIST_MOVE: Uint16Array;
let FLIP_MOVE: Uint16Array;
let SLICE_MOVE: Uint16Array;
let TWIST_P: Int8Array;
let FLIP_P: Int8Array;
let SLICE_P: Int8Array;
let CORNER_MOVE: Uint16Array; // [40320 * 10], G1 moves
let CORNER_P: Int8Array;
let COMB_MOVE: Uint16Array; // [924 * 10], UD-edge position combinations
let PERM6: Uint8Array; // [924 * 10 * 6], 6-permutation (new order -> old rank)
let EDGE_P: Int8Array; // [665280]
let EDGE_COMPACT: Int32Array; // [665280], full edgePermUD coord -> compact G1 id (-1 = unreachable in G1)
let EDGE_MOVE_G1: Uint16Array; // [20160 * 10], transitions over compact ids
let EDGE_P_G1: Int8Array; // [20160], BFS distance from solved over compact ids
let EDGE_N_COMPACT = 0; // number of reachable G1 edge states (20160)
let MIDDLE_MOVE: Uint16Array; // [24 * 10]
let MIDDLE_P: Int8Array;

// Build a coordinate move table by set/apply/get.
function buildCoordMove(
  size: number, moves: number[],
  setFn: (c: Cube, v: number) => void,
  getFn: (c: Cube) => number,
): Uint16Array {
  const table = new Uint16Array(size * moves.length);
  const cube = solvedCube();
  for (let v = 0; v < size; v++) {
    for (let mi = 0; mi < moves.length; mi++) {
      setFn(cube, v);
      applyMove(cube, moves[mi]!);
      table[v * moves.length + mi] = getFn(cube);
    }
  }
  return table;
}

// BFS pruning table: distance from 0 under the given move table.
function buildPruning(size: number, moves: number, moveTable: Uint16Array | Uint8Array): Int8Array {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++]!;
    const d = dist[s]!;
    for (let m = 0; m < moves; m++) {
      const ns = moveTable[s * moves + m]!;
      if (dist[ns] === -1) {
        dist[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

// Successor of an edgePermUD index under G1 move mi (0..9), using the
// (combination, permutation) split: new combination from COMB_MOVE, new
// permutation by applying the stored 6-permutation to the decoded order.
function edgePermSucc(idx: number, mi: number): number {
  const a = Math.floor(idx / 720);
  const b = idx % 720;
  const na = COMB_MOVE[a * 10 + mi]!;
  const base = (a * 10 + mi) * 6;
  const seq: number[] = [0, 0, 0, 0, 0, 0];
  permUnrank(b, 6, seq);
  const nseq: number[] = [0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 6; k++) nseq[k] = seq[PERM6[base + k]!]!;
  return 720 * na + permRank(nseq);
}

// Combined phase-1 pruning tables (Kociemba's Slice_Twist / Slice_Flip idea):
// the exact distance to (twist=0 AND slice-combination=0), resp. (flip=0
// AND slice-combination=0). Each is much stronger than the max of the two
// separate tables, which is what makes enumerating phase-1 solutions at
// depth d1+1 affordable. Index: sliceComb * 2187 + twist, resp. * 2048.
let SLICE_COMB_MOVE: Uint16Array; // [495 * 18]
let TWIST_SLICE_P: Int8Array; // [495 * 2187]
let FLIP_SLICE_P: Int8Array; // [495 * 2048]

// BFS over (sliceComb, coord) pairs.
function buildCombinedPruning(coordSize: number, coordMove: Uint16Array): Int8Array {
  const size = 495 * coordSize;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++]!;
    const d = dist[s]!;
    const a = Math.floor(s / coordSize);
    const c = s % coordSize;
    for (let m = 0; m < 18; m++) {
      const na = SLICE_COMB_MOVE[a * 18 + m]!;
      const nc = coordMove[c * 18 + m]!;
      const ns = na * coordSize + nc;
      if (dist[ns] === -1) {
        dist[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}
function buildCompactEdge(): void {
  EDGE_COMPACT = new Int32Array(665280).fill(-1);
  const move = new Uint16Array(20160 * 10);
  const dist = new Int8Array(20160);
  const queue = new Int32Array(20160);
  let head = 0, tail = 0, count = 0;
  EDGE_COMPACT[0] = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  count = 1;
  while (head < tail) {
    const full = queue[head++]!;
    const id = EDGE_COMPACT[full]!;
    const d = dist[id]!;
    for (let mi = 0; mi < 10; mi++) {
      const nf = edgePermSucc(full, mi);
      let nid = EDGE_COMPACT[nf]!;
      if (nid === -1) {
        nid = count++;
        EDGE_COMPACT[nf] = nid;
        dist[nid] = d + 1;
        queue[tail++] = nf;
      }
      move[id * 10 + mi] = nid;
    }
  }
  EDGE_MOVE_G1 = move;
  EDGE_P_G1 = dist;
  EDGE_N_COMPACT = count;
}

function buildEdgePruning(): Int8Array {
  const size = 665280;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++]!;
    const d = dist[s]!;
    for (let mi = 0; mi < 10; mi++) {
      const ns = edgePermSucc(s, mi);
      if (dist[ns] === -1) {
        dist[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

function buildTables(): void {
  const all18: number[] = [];
  for (let m = 0; m < 18; m++) all18.push(m);
  TWIST_MOVE = buildCoordMove(2187, all18, setTwist, getTwist);
  FLIP_MOVE = buildCoordMove(2048, all18, setFlip, getFlip);
  SLICE_MOVE = buildCoordMove(11880, all18, setSlice, getSlice);
  TWIST_P = buildPruning(2187, 18, TWIST_MOVE);
  FLIP_P = buildPruning(2048, 18, FLIP_MOVE);
  SLICE_P = buildPruning(11880, 18, SLICE_MOVE);

  CORNER_MOVE = buildCoordMove(40320, G1_MOVES, setCornerPerm, getCornerPerm);
  CORNER_P = buildPruning(40320, 10, CORNER_MOVE);

  // UD-edge combination moves + the 6-permutations, for the edge table.
  COMB_MOVE = new Uint16Array(924 * 10);
  PERM6 = new Uint8Array(924 * 10 * 6);
  const pos: number[] = [0, 0, 0, 0, 0, 0];
  for (let a = 0; a < 924; a++) {
    combUnrank(a, 6, 12, pos);
    for (let mi = 0; mi < 10; mi++) {
      const m = G1_MOVES[mi]!;
      const dest = EDGE_POS_OF[m]!;
      const npos = pos.map((s) => dest[s]!).sort((x, y) => x - y);
      COMB_MOVE[a * 10 + mi] = combRank(npos);
      // p[k] = rank, in the old position list, of the source slot of new slot k.
      const base = (a * 10 + mi) * 6;
      for (let k = 0; k < 6; k++) {
        const ns = npos[k]!;
        let src = -1;
        for (let s = 0; s < 12; s++) if (dest[s] === ns) { src = s; break; }
        PERM6[base + k] = pos.indexOf(src);
      }
    }
  }
  // Slice-combination move table: the UD-edge position set under each move.
  SLICE_COMB_MOVE = new Uint16Array(495 * 18);
  {
    const pos: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let a = 0; a < 495; a++) {
      combUnrank(a, 8, 12, pos);
      for (let m = 0; m < 18; m++) {
        const dest = EDGE_POS_OF[m]!;
        const npos = pos.map((s) => dest[s]!).sort((x, y) => x - y);
        SLICE_COMB_MOVE[a * 18 + m] = combRank(npos);
      }
    }
  }
  TWIST_SLICE_P = buildCombinedPruning(2187, TWIST_MOVE);
  FLIP_SLICE_P = buildCombinedPruning(2048, FLIP_MOVE);

  EDGE_P = buildEdgePruning();
  buildCompactEdge();

  MIDDLE_MOVE = buildCoordMove(24, G1_MOVES, setMiddlePerm, getMiddlePerm);
  MIDDLE_P = buildPruning(24, 10, MIDDLE_MOVE);
}

// ------------------------------------------------------------------ search
// All cut-offs are node counts, never wall-clock time, so two runs of the
// program write identical bytes.

type Budget = { nodes: number; limit: number; exceeded: boolean };

// Phase 1: IDA* over (twist, flip, slice) with all 18 moves.
// Collects up to maxSolutions distinct solutions at the minimal depth found
// (then one depth deeper if fewer than maxSolutions were found and the node
// budget allows). Returns the move lists found.
function phase1Search(
  twist0: number, flip0: number, slice0: number,
  maxSolutions: number, budget: Budget, extraDepth: number,
): number[][] {
  const found: number[][] = [];
  const seen = new Set<string>();
  const path: number[] = [];
  let t = twist0, f = flip0, s = slice0;
  let stop = false;

  function h(): number {
    const a = Math.floor(s / 24); // slice combination part
    const x = TWIST_SLICE_P[a * 2187 + t]!;
    const y = FLIP_SLICE_P[a * 2048 + f]!;
    const c = SLICE_P[s]!;
    let m = x > y ? x : y;
    return c > m ? c : m;
  }

  function dfs(depth: number, bound: number, lastFace: number): boolean {
    if (stop) return false;
    if (++budget.nodes > budget.limit) { budget.exceeded = true; stop = true; return false; }
    if (depth === bound) {
      if (t === 0 && f === 0 && s === 0) {
        const key = path.join(',');
        if (!seen.has(key)) {
          seen.add(key);
          found.push(path.slice());
        }
        return found.length >= maxSolutions;
      }
      return false;
    }
    if (depth + h() > bound) return false;
    for (let m = 0; m < 18; m++) {
      const face = MOVE_FACE[m]!;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face === OPP_FACE[lastFace]! && face < lastFace) continue;
      const nt = TWIST_MOVE[t * 18 + m]!;
      const nf = FLIP_MOVE[f * 18 + m]!;
      const ns = SLICE_MOVE[s * 18 + m]!;
      const ot = t, of = f, os = s;
      t = nt; f = nf; s = ns;
      path.push(m);
      const done = dfs(depth + 1, bound, face);
      path.pop();
      t = ot; f = of; s = os;
      if (done || stop) return done;
    }
    return false;
  }

  let bound = h();
  let firstBound = -1;
  while (bound <= 12 && !stop) {
    dfs(0, bound, -1);
    if (found.length > 0 && firstBound < 0) firstBound = bound;
    if (found.length >= maxSolutions || budget.exceeded) break;
    // Stop after exploring extraDepth bounds past the first solution depth.
    if (firstBound >= 0 && bound >= firstBound + extraDepth) break;
    bound++;
  }
  return found;
}

// Phase 2: optimal IDA* inside G1 from a cube that is already in G1.
// The state is kept as (cornerPerm index, edgePermUD (a,b split), middlePerm
// index). Returns the shortest move list found (up to maxLen moves), or null
// when the node budget runs out before any solution at the minimal depth is
// proven, or when no solution within maxLen exists.
function phase2Search(cube: Cube, budget: Budget, maxLen: number): number[] | null {
  let cpIdx = getCornerPerm(cube);
  // Compact G1 edge id (single lookup per move, no perm rank/unrank).
  let eIdx = EDGE_COMPACT[getEdgePermUD(cube)]!;
  let midIdx = getMiddlePerm(cube);
  // Working edge permutation as an array (only for the initial state; the
  // search itself tracks (a, b) incrementally).
  const path: number[] = [];
  let stop = false;
  let solution: number[] | null = null;

  function h(): number {
    const a = CORNER_P[cpIdx]!;
    const b = EDGE_P_G1[eIdx]!;
    const c = MIDDLE_P[midIdx]!;
    let m = a > b ? a : b;
    return c > m ? c : m;
  }

  function dfs(depth: number, bound: number, lastFace: number): boolean {
    if (stop) return false;
    if (++budget.nodes > budget.limit) { budget.exceeded = true; stop = true; return false; }
    if (depth === bound) {
      if (cpIdx === 0 && eIdx === 0 && midIdx === 0) {
        solution = path.slice();
        return true;
      }
      return false;
    }
    if (depth + h() > bound) return false;
    for (let mi = 0; mi < 10; mi++) {
      const m = G1_MOVES[mi]!;
      const face = MOVE_FACE[m]!;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face === OPP_FACE[lastFace]! && face < lastFace) continue;
      const ocp = cpIdx, oe = eIdx, omid = midIdx;
      cpIdx = CORNER_MOVE[cpIdx * 10 + mi]!;
      eIdx = EDGE_MOVE_G1[eIdx * 10 + mi]!;
      midIdx = MIDDLE_MOVE[midIdx * 10 + mi]!;
      path.push(m);
      const done = dfs(depth + 1, bound, face);
      path.pop();
      cpIdx = ocp; eIdx = oe; midIdx = omid;
      if (done || stop) return done;
    }
    return false;
  }

  let bound = h();
  while (bound <= Math.min(18, maxLen) && !stop) {
    if (dfs(0, bound, -1)) break;
    bound++;
  }
  return solution;
}

// Merge two adjacent moves on the same face (turn amounts mod 4).
// Returns the merged move list (0, 1 or 2 moves replacing the pair).
function mergeBoundary(a: number, b: number): number[] {
  if (MOVE_FACE[a] !== MOVE_FACE[b]) return [a, b];
  const turn = ((a % 3 === 0 ? 1 : a % 3 === 1 ? 2 : 3) +
    (b % 3 === 0 ? 1 : b % 3 === 1 ? 2 : 3)) % 4;
  if (turn === 0) return [];
  const face = MOVE_FACE[a]!;
  return [face * 3 + (turn === 1 ? 0 : turn === 2 ? 1 : 2)];
}

// Invert a move list (reverse order, each move inverted).
function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(MOVE_INV[moves[i]!]!);
  return out;
}

// Map moves found on a relabelled cube back to the original faces:
// a move on new face g is a move on old face inv[g], same turn.
function mapMovesBack(moves: number[], inv: number[]): number[] {
  return moves.map((m) => {
    const face = MOVE_FACE[m]!;
    const turn = m % 3;
    return inv[face]! * 3 + turn;
  });
}

// Whole-cube rotations used as alternative phase-1 axes, as `inv` arrays for
// relabelFacelets (inv[new face] = old face now sitting there).
// identity: U/D axis. axisRL: new U = old R (rotation about F axis).
// axisFB: new U = old F (rotation about R axis).
const AXES: number[][] = [
  [0, 1, 2, 3, 4, 5],
  [1, 3, 2, 4, 0, 5], // new U=old R, new D=old L, new R=old D, new L=old U
  [2, 1, 3, 5, 4, 0], // new U=old F, new D=old B, new F=old D, new B=old U
];

// Node budgets (deterministic work limits). Phase 1 at depth 10 costs
// ~8M nodes on a typical cube; depth 11 costs ~10x more, so the per-cube
// total budget is the real guard.
const P1_NODE_BUDGET = 30_000_000; // per (axis, inverse) attempt
const P2_NODE_BUDGET = 10_000_000; // per phase-1 candidate
const P1_MAX_SOLUTIONS = 100; // first attempt (minimal depth + one deeper)
const P1_MAX_SOLUTIONS_LATER = 10; // later attempts
const TOTAL_NODE_BUDGET = 60_000_000; // per cube

// Solve one cube. Returns the shortest verified move list found.
function solveCube(orig: Cube): number[] {
  const totalBudget: Budget = { nodes: 0, limit: TOTAL_NODE_BUDGET, exceeded: false };
  let best: number[] | null = null;
  const facelets = cubeToFacelets(orig);

  let attempt = 0;
  for (const inv of AXES) {
    if (totalBudget.exceeded) break;
    // Once a total at or under par (18) is found, later variants rarely
    // improve it enough to justify their cost.
    if (attempt > 0 && best !== null && best.length <= 18) break;
    const relabelled = relabelFacelets(facelets, inv);
    const base = faceletsToCube(relabelled);
    if (base === null) continue;
    const variants: { cube: Cube; inverse: boolean }[] = [
      { cube: base, inverse: false },
      { cube: inverseCube(base), inverse: true },
    ];
    for (const variant of variants) {
      if (totalBudget.exceeded) break;
      if (attempt > 0 && best !== null && best.length <= 18) break;
      const p1Budget: Budget = { nodes: 0, limit: P1_NODE_BUDGET, exceeded: false };
      const firstAttempt = attempt === 0;
      const p1s = phase1Search(
        getTwist(variant.cube), getFlip(variant.cube), getSlice(variant.cube),
        firstAttempt ? P1_MAX_SOLUTIONS : P1_MAX_SOLUTIONS_LATER,
        p1Budget, firstAttempt ? 1 : 0,
      );
      totalBudget.nodes += p1Budget.nodes;
      attempt++;
      // Rank the phase-1 candidates by their phase-2 lower bound before
      // running phase 2, so the best total drops fast and the bound for
      // later candidates tightens early.
      const cands: { p1: number[]; g1: Cube; h2: number }[] = [];
      for (const p1 of p1s) {
        if (best !== null && p1.length >= best.length) continue;
        const g1 = cloneCube(variant.cube);
        for (const m of p1) applyMove(g1, m);
        const h2 = Math.max(
          CORNER_P[getCornerPerm(g1)]!,
          EDGE_P_G1[EDGE_COMPACT[getEdgePermUD(g1)]!]!,
          MIDDLE_P[getMiddlePerm(g1)]!,
        );
        cands.push({ p1, g1, h2 });
      }
      cands.sort((a, b) => (a.p1.length + a.h2) - (b.p1.length + b.h2));
      for (const cand of cands) {
        if (totalBudget.exceeded) break;
        // Cannot beat the best total even at the lower bound.
        if (best !== null && cand.p1.length + cand.h2 >= best.length) continue;
        const p2Budget: Budget = { nodes: 0, limit: P2_NODE_BUDGET, exceeded: false };
        const maxLen = best === null ? 18 : best.length - cand.p1.length - 1;
        const p2 = phase2Search(cand.g1, p2Budget, maxLen);
        totalBudget.nodes += p2Budget.nodes;
        if (p2 === null) continue;
        // Join phase 1 + phase 2, merging the boundary pair if same face.
        let moves: number[];
        if (cand.p1.length > 0 && p2.length > 0) {
          const merged = mergeBoundary(cand.p1[cand.p1.length - 1]!, p2[0]!);
          moves = cand.p1.slice(0, -1).concat(merged, p2.slice(1));
        } else {
          moves = cand.p1.concat(p2);
        }
        if (variant.inverse) moves = invertMoves(moves);
        if (inv !== AXES[0]) moves = mapMovesBack(moves, inv);
        // Verify: the moves must solve the original cube.
        const check = cloneCube(orig);
        for (const m of moves) applyMove(check, m);
        if (!isSolved(check)) continue;
        if (best === null || moves.length < best.length) best = moves;
        if (best.length <= 14) return best;
      }
    }
  }
  return best ?? [];
}

// ------------------------------------------------------------------- main
function main(): void {
  buildTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  let ids: string[] = [];
  try {
    ids = readdirSync(inputDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    ids = [];
  }
  // Single-instance layout: /input/cube.txt with no subdirectories.
  if (ids.length === 0) {
    try {
      readFileSync(join(inputDir, 'cube.txt'), 'utf8');
      ids = ['.'];
    } catch {
      ids = [];
    }
  }
  for (const id of ids) {
    const dir = id === '.' ? inputDir : join(inputDir, id);
    const outDir = id === '.' ? outputDir : join(outputDir, id);
    let text = '';
    try {
      text = readFileSync(join(dir, 'cube.txt'), 'utf8');
    } catch {
      text = '';
    }
    const cube = faceletsToCube(text);
    const moves = cube === null ? [] : solveCube(cube);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'solution.txt'), moves.map((m) => MOVE_NAME[m]!).join(' ') + '\n', 'utf8');
  }
}

main();
