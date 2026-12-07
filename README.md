# Rubik's Cube Solver

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A near-optimal two-phase Rubik's Cube solver for the make.fun bounty
**"Build the best Rubik's Cube solver, 6 December 2026"**.

It solves each scrambled 3×3 cube with a short move string (half-turn metric),
using an original implementation of Kociemba's two-phase algorithm written from
the cubie model up — no copied solver code, no embedded tables.

## How it works

- **Phase 1 (IDA\*)** — searches over the twist / flip / slice coordinates
  until the cube is in the subgroup G1, using combined pruning tables
  (twist+slice and flip+slice) that are much stronger than the three separate
  tables. It enumerates up to 100 phase-1 solutions at the minimal depth and
  one depth deeper, so there are many G1 states to choose from.
- **Phase 2 (optimal IDA\*)** — solves inside G1 over the corner-permutation,
  UD-edge-permutation and middle-permutation coordinates. The edge state is
  tracked through a compact G1-only move table (20,160 reachable states),
  so each node costs a single array lookup. Candidates are ranked by their
  phase-2 lower bound before searching, and every search is bounded by the
  current best total, so the best solution drops fast.
- **Portfolio** — the solver tries 3 phase-1 axes (U/D, R/L, F/B via facelet
  relabelling) and the inverse cube, keeping the shortest verified total.
- **Verification** — every emitted solution is applied to the scrambled cube
  and checked solved before output. All cut-offs are node counts, never
  wall-clock time, so two runs are byte-identical (deterministic).

## Run

```sh
node /bot/main.ts
```

Reads `/input/<id>/cube.txt` (54-letter facelet string, Kociemba order) and
writes `/output/<id>/solution.txt` (space-separated moves, e.g. `R U' F2`).

## Local results

Tested on random 16–18-move scrambles (the bounty distribution, no cancelling
neighbours), verified with an independent geometric 3D facelet model:

| sample | solved | mean length | median | max | wall / 10 cubes |
| ------ | ------ | ----------- | ------ | --- | --------------- |
| 20 cubes (seed 12345) | 20/20 | 20.55 | 21 | 23 | ~5.7 s |
| 50 cubes (seed 999) | 50/50 | 21.42 | 22 | 23 | ~5.7 s |

All solutions verified correct by applying them to the scrambled cube.
Determinism check: two runs produce byte-identical output.

## License

MIT
