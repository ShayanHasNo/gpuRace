# gpuRace

gpuRace is a browser game about running a graphics-chip company. You start in January 1998 with a rented office, a small team, $1.5M and one reference design. You lay out chips on a floorplan grid, a physics-style simulator scores them on seven benchmarks, you tape the good ones out, sell them against AI rivals and chase world records. Run out of money (cash below -$1M) and the company closes.

There are no hidden performance stats. A chip's score comes from how its blocks, links, caches, clocks, power delivery and cooling interact on the die, so the same simulator that grades your design also grades every rival's. Research never makes a chip faster by itself; it only unlocks new options, each with a downside. The game is TypeScript and Vite with no UI framework, and all art is drawn procedurally as pixel art.

## Run

```
npm install
npm run dev                      # Vite dev server
npm test                         # vitest: simulator, market, research, save/load
npm run build                    # type-check, then production build
npm run balance -- --era mid     # design-search balance report (see below)
```

`npm run typecheck` runs `tsc --noEmit` alone.

## How to play

- **Design.** Open the Design screen, place blocks on the die, link them, and watch the benchmark scores and bottlenecks update live. Save the design.
- **Read the results.** The Lab runs all seven benchmarks on any saved design or product and shows the biggest bottlenecks. Fix the top bottleneck first.
- **Tape out.** In Company, press Tape out beside a saved design and pay for masks. Silicon comes back after 3 to 12 months (more engineers means a shorter wait).
- **Research.** Researchers produce points that finish projects in the Research tree. Projects unlock blocks, process nodes, memory, cooling and other options.
- **Advance time.** Next month moves the calendar one month. Hold the button (or hold Space outside the design editor) to fast-forward; it stops on its own when silicon returns, research finishes with an empty queue, cash goes negative or the game ends.
- **Launch.** When silicon is back, press Launch on the product and choose a price and a monthly build rate. Every unit built is paid for up front; unsold units sit in inventory.
- **Sell.** Each month the market splits demand between all products on sale. The Market screen shows segments, shares and rivals.
- **Hold records.** Records lists the best score and best score-per-watt on every benchmark. Beat one and launch the chip to take it.

A "First steps" checklist under the top bar tracks the first eight milestones, and the "?" button explains how the simulator thinks.

## The simulation model

### Floorplan and links

A design is a die of W x H cells holding non-overlapping rectangular blocks: compute clusters, fixed-function units (texture, ray, matrix, raster), caches, memory controllers, routers, schedulers, clock sources and power regions. Links are bundles of 1 to 64 lanes (metal or optical) between two blocks, routed as an L over the grid. There is no declared topology: the graph the links form is the architecture. Layout analysis validates the design, finds each block's nearest clock and power block, routes every link, and measures congestion against the node's lanes-per-cell limit.

### Timing

Each block's fastest clock comes from its pipeline depth, logic levels, process gate delay, supply voltage, wire delay along its links and clock skew from its distance to the clock source. Wire delay grows with link length and with congestion. Deeper pipelines clock higher but pay more on branch flushes. A clock block can request a target frequency or leave it open to run at the fastest safe clock; the report lists each block's fmax and the clock it actually runs at.

### Throughput and work allocation

Workloads are mixes of op classes (alu, fp, vec, tex, rt, mat, ras). Compute blocks split their execution area between unit kinds and can run any class, some badly; fixed-function blocks run one class very densely. A solver divides each workload's mix across all execution pools to maximise throughput, then applies parallel-width, serial-fraction (Amdahl), burstiness and scheduler effects. Schedulers differ: static, round-robin, work-stealing (cost grows with distance), deadline and tiled. Executors only receive work if they are linked, directly or through routers, to a scheduler.

### Memory and caches

A cache has no declared level. The chain of caches on the route from an executor to a memory controller is that executor's hierarchy. Hit rates follow a miss curve against the workload's working set, with associativity, line size and storage cell type adjusting capacity, delay and leakage. Memory channels come from how many controller cells touch the die edge (or from controller area for stacked memory). Link utilisation adds queueing delay, and memory bandwidth, latency and installed capacity all limit throughput.

### Power, heat and voltage

Dynamic power follows switching activity, voltage and clock; leakage grows with temperature. A 2D thermal solver turns per-cell power into temperatures given the cooler; a resistive power-grid solver turns per-cell current into voltage droop given the regulator phases. Both feed back into timing (hot or drooping blocks clock slower), which changes power and heat again, so the evaluator iterates to a fixed point. Past the thermal limit, or over a workload's board power cap, the chip throttles.

### Manufacturing and reliability

Manufacturing is closed-form: dies per wafer, defect yield (reduced by die area, helped by cache redundancy), speed yield and speed bins (set by guardband and process variation), then die and board cost. Bigger dies yield worse and cost more to mask. Reliability combines electromigration, thermal cycling and oxide wear into a mean time to failure and a three-year warranty failure rate, which feeds market appeal and warranty costs.

### Software and compatibility

The driver team sets a software budget with diminishing returns. A design splits that budget between shader compiler, batching, scheduler hints and locality optimisations. Drivers also mature per architecture family (the set of structural traits of a design); compatibility rises with maturity and drops for unusual architectures, and the market punishes low compatibility.

### The seven benchmarks

| Benchmark | Id | What it rewards |
| --- | --- | --- |
| Polygon Parade | raster | Balanced pipeline with solid texturing and rasterisation hardware |
| Photon Chase | raytrace | Branch prediction, large caches and dedicated ray hardware |
| Particle Forge | compute | Raw vector throughput and memory bandwidth |
| Tensor Grind | matrix | Matrix engines, wide memory and sustained cooling |
| Twitch Arena | esports | Low latency and a fast serial lane over brute width |
| Pocket Quest | mobile | Efficiency under a 5 W board limit: low voltage over peak clocks |
| Studio Crunch | workstation | Versatile hardware and a scheduler that copes with bursty, changing load |

Scores are scaled so that the workload's reference frame rate scores 1000. Records are kept per benchmark for both score and score per watt.

## Research

Research items never grant percentage bonuses. Each one unlocks options in the design space (a process node, die size, block type, memory or cooler, scheduler policy, clock scheme, link medium and so on) and each option has a real downside that the item's description spells out: leakage, yield, cost, wire delay, power density. Ideas become available over the calendar, so a 1998 company cannot jump to 7 nm. Progress is `researchers x 10` points per month.

## Project layout

```
index.html            entry page
src/main.ts           starts the shell
src/sim/              pure, deterministic simulator: layout, evaluation, thermal, power grid,
                      manufacturing, reliability, tech catalog, workloads, design search
src/game/             company state and the monthly tick, market, rivals, research tree,
                      design-to-product spec, save/load
src/render/           procedural pixel art: palette, fonts, sprites, block and link drawing,
                      overlays, feedback effects
src/ui/               app shell (title screen, top bar, navigation) and the App/Store contracts
src/ui/kit/           DOM pixel-UI widgets and base styles
src/ui/editor/        Design screen: floorplan editor, inspector, live evaluation
src/ui/lab/           Lab screen: benchmark suite and design comparison
src/ui/research/      Research screen: tech tree
src/ui/company/       Company screen: finance, staff, tape-out, launch, news
src/ui/market/        Market screen: segments, shares, rivals
src/ui/records/       Records screen: world records
src/ui/shared/        formatting, charts and helpers shared by the management screens
src/ui/onboarding/    first-steps checklist and the simulator primer
src/ui/feedback/      month summary, toasts, event moments, hold-to-fast-forward
tests/                vitest suites for sim, market, rivals, research and save/load
tools/balance.ts      balance report (design search across benchmarks)
```

## Testing and the balance tool

`npm test` runs the vitest suites in `tests/`. The sim is pure and seeded, so results are reproducible.

`npm run balance -- --era early|mid|late [--gens N --pop N --seed N --only a,b]` evolves a design for each benchmark (plus raster score per watt) inside one era's design space, subject to a cost cap and warranty failures, then scores every winner on every objective. The printed cross table has one row per design (the objective it was evolved for) and one column per objective it is judged on. Each cell is that design's fitness divided by the column's own specialist, so the diagonal is 1.00.

The pass criterion is that no design is within 90% of every specialist: the "best worst-case across objectives" line must stay below 0.90. A higher number means one generalist build dominates and the benchmarks are not pulling architectures apart. If a design beats a specialist on another column the tool notes that the search had not converged; raise `--gens` or change the seed.

## Not in this build

- Multiplayer and online leaderboards
- Audio
- Desktop packaging
- Final art polish
