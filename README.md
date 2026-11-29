# Silicon Dominion

Silicon Dominion is a browser game about running a graphics-chip startup. You begin in January 1998 with a rented office, a small team, $1.5M and one reference design. You walk around the office, lay out chips on a floorplan, run real computations on them at a test bench, compare designs, revise, tape out, and sell against AI rivals. If cash falls below -$1M the company closes.

There are no hidden performance stats. A chip's speed comes from how its blocks, links, caches, clocks, power delivery and cooling interact on the die, and the same simulator that grades your design grades every rival's. Research never makes a chip faster by itself; it only unlocks options, each with a downside. Benchmarks are not hand-tuned numbers: they are real programs (matrix multiply, image filters, a rasteriser, a BVH ray tracer, n-body, radix sort and more) that are actually executed, verified against a reference, traced, and then timed on the hardware model of your design.

The game is TypeScript and Vite with no UI framework. All art is drawn procedurally as pixel art.

## Run

```
npm install
npm run dev                      # Vite dev server
npm test                         # vitest: simulator, workloads, model properties, market, research, save/load, world
npm run build                    # type-check, then production build
npm run balance -- --era mid     # design-search balance report (see below)
npx tsx tools/derive-workloads.ts  # regenerate src/sim/workloads.generated.ts from the real workloads
```

`npm run typecheck` runs `tsc --noEmit` alone.

## How to play

### Controls

| Input | Effect |
| --- | --- |
| WASD or arrow keys | Walk |
| Click the floor | Walk there (the route is found for you) |
| E, Enter or Space | Use the object in front of you, or talk to an employee |
| Esc | Step back out of a station (a dialog inside it gets Esc first) |
| Next month (top bar) | Advance the calendar by one month; hold it to fast-forward |
| Go to... (top bar) | Walk straight to a station you have already used |
| ? (top bar) | "How the simulator thinks": controls, real workloads, floorplans |
| First steps (top bar) | Checklist of the first nine milestones |

Fast-forward stops by itself when silicon returns, when research finishes with an empty queue, when cash goes negative, or when the game ends. The game autosaves each month.

### The office

One building around a central corridor. Walking up to an object and pressing E opens it as a focused, full-screen station.

| Room | Object | What it does |
| --- | --- | --- |
| Architecture Lab (north, middle) | Architecture workstation | The design editor: place and link blocks, set the package and software focus, see live scores, bottlenecks and heat, voltage and routing overlays. Save, or Save as new to keep several designs. |
| Computational Testing Lab (north, east) | Test bench | Run any workload from the library on any saved design or product; read the result, compare two runs, sweep one parameter, reopen past runs. |
| Executive Office (north-west) | Executive desk | Company: finance, staff, tape-out, launch, price and build rate, news. |
| Research Lab (south, east) | Research terminal | The research tree. Researchers produce points; projects unlock options. |
| Conference Room (south-west) | Conference table | Market review (segments, shares, rivals) and Industry records (best score and score per watt on each market benchmark). |
| Software Corner (south, middle) | Software workstation | The driver team, the software budget and per-architecture driver maturity. |

The Break Nook, Supply Room and Server Closet are furnished but have no station. Two doors off the corridor, a hardware lab and a manufacturing wing, are shown as leasable space and open only a notice: silicon is built by outside foundries, arranged from the executive desk. Four employees walk the floor and talk when you press E; what they say is built from your current designs and the simulator's own numbers.

### Learning the game

The in-game Engineering handbook explains the machine you are designing. Open it at the reference stand in the Architecture Lab (walk up and press E) or with the ? in the top bar. It has three parts:

- **How a GPU works**: a short guided read from workloads to blocks, memory, heat and clocks.
- **Build your first GPU**: a sequence of stages, each of which you can open in the designer.
- **Reference**: one entry per block, setting, technology, bottleneck, operation and workload.

The small ? links in the designer, the test bench and the research terminal jump straight to the matching handbook entry.

### The core loop

1. **Design.** At the architecture workstation, edit the reference design and save it. Save as new to keep a second design.
2. **Bench.** At the test bench, pick a design, a workload, its size and precision, and press Run. The workload is really computed and checked, then timed on your chip's model. The result shows where time went (execution, branches, memory, dispatch, thermal limits) and what the hardware did.
3. **Compare.** Run the same workload, size, precision and seed on two designs and open Compare: it explains in plain sentences why one is faster. Sweeps vary one parameter (problem size, tile size) across a range and plot both designs, which is how you find a design that is good at one problem size and poor at another.
4. **Revise.** Fix the largest bottleneck, then bench again.
5. **Tape out.** At the executive desk press Tape out beside a saved design and pay for masks. Silicon returns after 3 to 12 months (more engineers shorten the wait).
6. **Launch and sell.** When silicon is back, press Launch and choose a price and a monthly build rate. Every unit built is paid for up front; unsold units sit in inventory. Each month the market splits demand between all products on sale.
7. **Research and staff** in parallel: research unlocks blocks, process nodes, memory, cooling and other options; hiring costs salary every month.

The First steps checklist walks through this: use the workstation and save; save a second design; run a real workload; run it on both designs and read the comparison; start research; tape out; advance months until silicon is back and launch; sell 1,000 units. Ticks are derived from your saved designs, products and test-bench history, so they survive a reload.

## Real workloads

A benchmark run has three layers, kept apart on purpose.

1. **Real computation decides correctness.** The workload runs on typed arrays at the requested numeric precision and its output is checked against a straightforward double-precision reference. A wrong answer is never a result: `valid` is false even if the modelled time is finite.
2. **The trace decides what the hardware is asked to do.** While computing, the workload reports to a `Probe` what it did. `profile.ts` turns that into a hardware descriptor: operation mix, memory touches per operation, how many are streams and how many are data-dependent, branch rate and entropy, parallel width, serial fraction, working set and a measured miss curve.
3. **The hardware model decides speed.** `simulate()` evaluates the descriptor on the player's design. The time the host CPU took is never used, so results are identical on any machine.

### The Probe

`Probe` (src/workloads/types.ts) is the only interface between a workload and the model: `region` declares a block of memory; `ops(class, n)` counts operations of one of seven classes (alu, fp, vec, tex, rt, mat, ras); `run` records a sequential pass over a range of a region; `touch` records an isolated, data-dependent access; `branches`, `tasks`, `serial` and `ilp` describe control flow and parallel structure. The recorder keeps a 64-byte-line memory trace (up to 1.5M lines) only when tracing.

### Precision emulation

Formats are emulated, not assumed: fp64, fp32 (`Math.fround`), fp16 and bf16 (values are really rounded to the format), and int8 and int4 (inputs are quantised, accumulated in integers, rescaled). The error a narrow format introduces is measured from the computed output and compared with a tolerance that depends on the format and the problem, so low precision can fail verification where it genuinely loses the answer.

### Verified and modelled sizes

Running every size for real would be impractical, so each workload has an execution cap and a trace cap:

- The **verified size** is the largest size really computed and checked (for example matrix multiply up to 384 x 384, n-body up to 4,096 particles, sort and vector workloads up to 4M elements, images up to 1M pixels, memory workloads up to 64 MB). A larger request is verified at the cap, and operation counts for the requested size come from a closed-form `count()` that must agree exactly with what the real run reports.
- The **traced size** is a smaller run with the same access structure whose memory trace is recorded. The bench says in its notes when behaviour was measured on a smaller run.
- **`traceStretch`** says how much longer reuse distances become at the requested size. By default the miss curve's cache sizes are scaled by the ratio of working sets (right when the whole pattern scales, such as a tile that grows with the matrix). A workload returns 1 when the reused structure has a fixed size (a fixed texture or tile) and only the amount of work grows.

### The measured miss curve

Locality is measured, not assumed. An LRU stack-distance pass (a Fenwick tree over the trace) gives, for every power-of-two cache size, the fraction of accesses that would miss for this exact access order. The hardware model uses this curve for every cache on an executor's route instead of a made-up exponent. Pure streaming workloads measure about 100% misses at every size; a tiled matrix multiply shows a sharp drop where its tile set fits.

### The workloads

| Workload (id) | Family | What is really computed | What it stresses |
| --- | --- | --- | --- |
| Matrix multiply (`matmul`) | matrix | Dense C = A x B, optionally tiled and batched, in any precision | Matrix or vector throughput; cache size against tile size |
| Image convolution (`convolve`) | image | Box, Gaussian, sharpen, Sobel or emboss kernels over an image in 32 x 32 tiles, full or separable | Vector throughput; image rows in cache |
| Bilinear resize (`resize`) | image | Four-tap bilinear resampling, shrink or enlarge | Texture units; scattered reads when shrinking |
| Colour conversion (`colorConvert`) | image | RGB to YCbCr, optionally through a gamma table | Memory bandwidth (streaming) |
| Luminance threshold (`threshold`) | image | Brightness cutoff to black or white | Branch prediction on noisy data |
| Alpha blend (`alphaBlend`) | image | Per-pixel mix of two images with a mask | Memory bandwidth (three streams in, one out) |
| Histogram equalisation (`histogramEqualize`) | image | 256-bin histogram, prefix sum, remap | Small-table access, serial scan, pipeline depth |
| Vector add, multiply, SAXPY (`vecAdd`, `vecMul`, `saxpy`) | vector | Element-wise array arithmetic | Memory bandwidth |
| Dot product, sum reduction (`dot`, `reduceSum`) | vector | Tree reductions in chunks | Bandwidth, then the narrowing tree |
| Prefix sum (`prefixSum`) | vector | Work-efficient up-sweep and down-sweep scan | Bandwidth and cross-chunk dependence |
| Triangle rasteriser (`rasterize`) | graphics | Edge-equation scan conversion, depth test, perspective-correct bilinear texturing | Raster and texture units; texture and framebuffer cache |
| Ray tracing (`raytrace`) | graphics | Rays through a bounding-volume hierarchy over a triangle soup, optional mirror bounces | Ray traversal hardware; cache latency; branches |
| N-body gravity (`nbody`) | science | Exact all-pairs softened forces with leapfrog integration | Vector throughput and parallel width |
| Radix sort (`radixSort`) | data | Four 8-bit LSD passes: count, scan 256 bins, scatter | Integer work, serial scan, data-dependent scatter |
| Histogram (`histogram`) | data | Count a stream into N bins, uniform or Zipf | Whether the bin table fits in cache |
| Memory copy (`memcpy`) | memory | Large sequential copy | Memory bandwidth and streaming |
| Gather, scatter (`gather`, `scatter`) | memory | Indexed reads or writes through a seeded index array | Index locality and table size against cache |
| Pointer chase (`pointerChase`) | memory | Follow a random single-cycle permutation (capped at 4M hops) | Raw memory latency |

Each workload has parameters (size, tile, pattern, kernel and so on), a precision, and a seed that changes the input data but not the operation counts. The test bench keeps every run in a history (200 runs, in browser storage) and can reopen one: it is re-simulated from identical inputs.

### How the seven market benchmarks are derived

The seven benchmarks that score products, rivals and records (`raster`, `raytrace`, `compute`, `matrix`, `esports`, `mobile`, `workstation`) are fixed configurations of these same workloads. `tools/derive-workloads.ts` runs each configuration for real, checks that it validates, merges phases weighted by operation count where a benchmark has several (Studio Crunch is a Sobel filter, a matrix multiply and a ray-traced preview), folds in a serial command-stream share for draw-call and driver work that the kernels do not measure, and writes `src/sim/workloads.generated.ts`. Do not edit that file by hand; change the presets and regenerate. `src/sim/workloads.ts` only adds the reference rate that sets the scale of the score (the rate that scores 1000).

| Benchmark | Id | Derived from | Rewards |
| --- | --- | --- | --- |
| Polygon Parade | raster | Rasterise 16,384 textured triangles at 1280x720, fp32 | Balanced pipeline with solid texturing and raster hardware |
| Photon Chase | raytrace | Trace 256x192 rays through a BVH of 65,536 triangles, one bounce | Branch prediction, large caches, ray hardware |
| Particle Forge | compute | N-body, 16,384 particles, 2 steps, fp32 | Raw vector throughput |
| Tensor Grind | matrix | 2048x2048 fp16 matrix multiply, tile 64, batch 4 | Matrix engines, wide memory, sustained cooling |
| Twitch Arena | esports | Rasterise 2,048 triangles at 640x360 against a deadline | Low latency and a fast serial lane over brute width |
| Pocket Quest | mobile | Separable Gaussian over a 1024x1024 int8 image under a 5 W limit | Efficiency: low voltage over peak clocks, int8 support |
| Studio Crunch | workstation | Sobel on 2048x2048, 1024 matrix multiply, ray-traced preview, in bursts | Versatility and a scheduler that copes with bursty load |

Scores are scaled so the benchmark's reference rate scores 1000. Records are kept per benchmark for both score and score per watt.

## The hardware model

Everything in `src/sim` is pure, deterministic and seeded.

### Floorplan and links

A design is a die of W x H cells holding non-overlapping rectangular blocks: programmable compute clusters, fixed-function units (texture, ray, matrix, raster), caches, memory controllers, routers, schedulers, clock sources and power regions. Links are bundles of 1 to 64 lanes (metal or optical) between two blocks, routed as an L over the grid. There is no declared topology: the graph the links form is the architecture. Layout analysis validates the design, finds each block's nearest clock and power block, routes every link, and measures congestion against the node's lanes-per-cell limit.

### Timing

Each block's fastest clock comes from its pipeline depth, logic levels, process gate delay, supply voltage, wire delay along its links and clock skew from its distance to the clock source. Wire delay grows with link length and congestion. Deeper pipelines clock higher but pay more on branch flushes. A clock block can request a target frequency or run at the fastest safe clock.

### Work allocation

Workloads are mixes of op classes. Compute blocks split their execution area between unit kinds (alu, fp, vec, tex, branch prediction) and can run any class, some badly; fixed-function blocks run one class very densely. A solver divides the mix across all execution pools to maximise throughput, then applies parallel width, the serial fraction (Amdahl), burstiness and scheduler effects. Schedulers differ: static, round-robin, work-stealing (cost grows with distance), deadline and tiled. Executors only receive work if they are linked, directly or through routers, to a scheduler.

### Memory and caches

A cache has no declared level: the chain of caches on the route from an executor to a memory controller is that executor's hierarchy. Hit rates come from the workload's measured miss curve at the cache's effective capacity, adjusted by associativity, line size and storage cell type (SRAM, embedded DRAM, STT-MRAM, high-speed SRAM), which trade capacity, delay and leakage. Memory channels come from how many controller cells touch the die edge (or from controller area for stacked memory). Link utilisation adds queueing delay; memory bandwidth, latency and installed capacity all limit throughput. Because the miss curve is measured, a cache only helps where the workload's curve falls in the range it adds, and does nothing for streaming.

### Numeric formats

A compute block handles fp32 natively by default; a block can list more formats (fp64, fp16, bf16, int8, int4). Narrow formats pack more elements per lane, and every extra format costs datapath area. A fixed matrix block lists the formats built into its multiply-accumulate array. A format that is not listed still runs, converted to the widest supported one, with no packing gain.

### Power, heat and voltage

Dynamic power follows switching activity, voltage and clock; leakage grows with temperature. A 2D thermal solver turns per-cell power into temperatures given the cooler; a resistive power-grid solver turns per-cell current into voltage droop given the regulator phases. Both feed back into timing (hot or drooping blocks clock slower), which changes power and heat again, so the evaluator iterates to a fixed point. Past the thermal limit, or over a workload's board power cap, the chip throttles; the throttled fraction is in the report.

### Manufacturing and reliability

Manufacturing is closed-form: dies per wafer, defect yield (reduced by die area, helped by cache redundancy), speed yield and bins (set by guardband and process variation), then die and board cost. Bigger dies yield worse and cost more to mask. Reliability combines electromigration, thermal cycling and oxide wear into a mean time to failure and a three-year warranty failure rate, which feeds market appeal and warranty costs.

### Software and compatibility

The driver team sets a software budget with diminishing returns. Each design splits that budget between shader compiler, batching, scheduler hints and locality optimisations (the Software tab of the design editor). Drivers mature per architecture family (the set of structural traits of a design); compatibility rises with maturity and drops for unusual architectures, and the market punishes low compatibility.

### Research

Research items never grant percentage bonuses. Each unlocks options in the design space (a process node, die size, block type, memory, cooler, scheduler policy, clock scheme, link medium and so on) and each option has a real downside that the item's description spells out: leakage, yield, cost, wire delay, power density. Ideas become available over the calendar, so a 1998 company cannot jump to 7 nm. Progress is researchers x 10 points per month.

## Project layout

```
index.html              entry page
src/main.ts             starts the shell
src/sim/                pure, deterministic simulator: layout, evaluation, thermal, power grid,
                        manufacturing, reliability, tech catalog, market benchmarks, design search
src/workloads/          real workloads (library/), Probe and recorder, precision emulation,
                        profile (miss curve and descriptor), prepare/simulate pipeline
src/game/               company state and the monthly tick, market, rivals, research tree,
                        design-to-product spec, save/load
src/world/              the walkable office: map, collision, pathfinding, interaction, NPCs,
                        dialogue, tile art, engine
src/render/             procedural pixel art: palette, fonts, sprites, block and link drawing,
                        overlays, effects
src/ui/shell.ts         app shell: title screen, HUD, station layer, world hookup
src/ui/app.ts           App and Store contracts shared by every station
src/ui/kit/             DOM pixel-UI widgets and base styles
src/ui/editor/          architecture workstation: floorplan editor, inspector, live evaluation
src/ui/bench/           test bench: runs, comparison, sweeps, run history, explanations
src/ui/research/        research terminal
src/ui/company/         executive desk: finance, staff, tape-out, launch, news
src/ui/market/          market review (conference room)
src/ui/records/         industry records (conference room)
src/ui/software/        software desk: drivers
src/ui/shared/          formatting, charts and helpers shared by the management screens
src/ui/onboarding/      first-steps checklist and the simulator primer
src/handbook/           Engineering handbook content: chapters, build-your-first-GPU stages, reference entries
src/ui/handbook/        handbook screen (reference stand, ? button) and openHandbook()
src/ui/feedback/        month summary, toasts, event moments, hold-to-fast-forward
tests/                  vitest suites
tools/balance.ts        balance report (design search across benchmarks)
tools/derive-workloads.ts  derives the seven market benchmarks from the real workloads
```

## Testing

`npm test` runs the vitest suites in `tests/`: layout, evaluation, thermal and power-grid solvers, manufacturing, reliability, the research tree, rivals, market, save/load, the world (map validity, pathfinding, interaction), each workload family (correctness against its reference, operation counts, trace behaviour) and the bench's formatting and comparison text.

`tests/model-properties.test.ts` checks the hardware model end to end through the real workload pipeline. Each test establishes its precondition from the report first (the run really is compute-bound, bandwidth-bound, cache-sensitive) and then asserts the consequence: doubling compute area helps a compute-bound run and little else; more memory bandwidth helps bandwidth-bound runs and not cache-resident ones; a larger cache helps only where the measured miss curve falls and not for streaming; a fixed matrix block with a native format helps matmul in that format far more than in another and does nothing for rasterising or sorting; adding int8 to a compute block speeds int8 work and slightly taxes fp32; a passive heatsink at high voltage throttles where a vapor chamber does not; a tampered result fails the correctness gate; identical inputs reproduce identical numbers; and there are design pairs where one wins at a small matrix size and the other at a large one. Expected failures are marked `it.fails` with the reason.

### The balance tool

`npm run balance -- --era early|mid|late [--gens N --pop N --seed N --only a,b]` evolves a design for each market benchmark (plus raster score per watt) inside one era's design space, subject to a cost cap and warranty failures, then scores every winner on every objective. The printed cross table has one row per design (the objective it was evolved for) and one column per objective it is judged on; each cell is that design's fitness divided by the column's own specialist, so the diagonal is 1.00. The pass criterion is that no design is within 90% of every specialist: the "best worst-case across objectives" line must stay below 0.90. A higher number means one generalist build dominates and the benchmarks are not pulling architectures apart. If a design beats a specialist on another column the search had not converged; raise `--gens` or change the seed.

## Not in this milestone

- Registers and register-file design
- Foundries (no choice of foundry: tape-out goes to outside foundries as a single fee and lead time)
- Packaging and chiplets
- Individual employees (staff are three counts: engineers, researchers, driver developers; the four people on the floor talk but are not hired or managed)
- Patents and acquisitions
- World expansion (the hardware lab and manufacturing wing are leasable doors that open only a notice)
- Hardware lab and fab interiors
- Audio
- Multiplayer and online leaderboards
- Desktop packaging and final art polish
