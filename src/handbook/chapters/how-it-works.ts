import type { Chapter } from '../types';

/** Read-in-order introduction. Describes the game's model, not any real product. */
export const HOW_IT_WORKS: Chapter = {
  id: 'how-it-works',
  title: 'How a GPU works',
  intro: 'Seven short pages. By the end you will know what every block on the die is for and why a chip is as fast as it is.',
  pages: [
    {
      id: 'what-for',
      title: 'What a GPU is for',
      body: [
        { kind: 'text', text: 'A graphics processor does one kind of job well: the same small calculation, repeated an enormous number of times, on data that mostly does not depend on its neighbours. Shade a million pixels. Multiply two matrices. Move ten thousand particles one step.' },
        { kind: 'text', text: 'Because the pieces are independent, a GPU does many of them at once on many simple lanes of hardware instead of one piece at a time on one clever lane. Almost everything about designing one follows from that: you are building a machine that keeps a lot of lanes busy and fed with data.' },
        { kind: 'list', items: [
          'Work is counted in operations: one multiply-add, one texture sample, one step down a ray-tracing tree.',
          'A workload is a real computation with a known number of operations of each kind. The test bench really computes it and checks the answer.',
          'How long your chip would take to do those operations is what the simulator works out.',
        ] },
        { kind: 'note', text: 'Being fast at one workload does not make a chip fast at another. A matrix multiply and a ray tracer ask for different operations and treat memory in opposite ways.' },
      ],
      inGame: 'Walk to the test bench by the window and open it to see the workload library.',
      seeAlso: ['concept:workload', 'op:vec', 'op:mat'],
    },
    {
      id: 'the-parts',
      title: 'The parts on the die',
      body: [
        { kind: 'text', text: 'The die is a grid of cells, one square millimetre each. You place blocks on it and wire them together. There are eight kinds of block, and a chip needs at least five of them to run at all.' },
        { kind: 'diagram', stage: 'two-cores', caption: 'The reference design: two compute clusters, one cache, one memory controller, a scheduler, a clock and a power block.' },
        { kind: 'table', head: ['Block', 'Job', 'Needed to run?'], rows: [
          ['Compute', 'Programmable lanes that can do any operation', 'yes (or a fixed-function block)'],
          ['Fixed function', 'Hard-wired lanes for one kind of operation', 'no'],
          ['Scheduler', 'Hands tasks to the executors', 'yes'],
          ['Memory controller', 'The door to the memory chips on the board', 'yes'],
          ['Cache', 'A small, fast copy of recently used data', 'no, but nearly always worth it'],
          ['Router', 'A switch that lets several blocks share links', 'no'],
          ['Clock', 'Sets the pace for the blocks near it', 'yes'],
          ['Power', 'Feeds current to the blocks near it', 'yes'],
        ] },
        { kind: 'text', text: 'Compute and fixed-function blocks are the executors: they are the only blocks that do the workload\'s operations. Everything else exists to keep them supplied with tasks, data, clock edges and current.' },
      ],
      inGame: 'In the designer, the palette on the left lists the eight block kinds.',
      seeAlso: ['block:compute', 'block:fixed', 'block:scheduler', 'block:memctl', 'block:cache', 'block:router', 'block:clock', 'block:power'],
    },
    {
      id: 'task-flow',
      title: 'How work reaches a lane',
      body: [
        { kind: 'text', text: 'A workload arrives as tasks: a tile of an image, a batch of rays, one block of a matrix. The scheduler hands each task to an executor it is linked to. An executor with no route to a scheduler never receives work and sits idle.' },
        { kind: 'diagram', stage: 'two-cores', highlight: ['sched0', 'core0', 'core1'], caption: 'The scheduler is linked to both cores. Each task makes a round trip along that link.' },
        { kind: 'list', items: [
          'Small tasks mean many round trips, so a scheduler far from its cores, or too small for the task rate, holds them back.',
          'A workload only has so many independent tasks at once. Lanes beyond that number have nothing to do.',
          'Some work cannot be split at all and runs on a single lane. No amount of extra lanes speeds that part up.',
          'If executors differ (say, one built for vector maths and one for textures), a smarter scheduling policy sends each kind of work to the hardware that is good at it. Smarter policies need a bigger, slower scheduler.',
        ] },
      ],
      inGame: 'Select a core in the designer: its dispatch route to the scheduler is drawn in teal.',
      seeAlso: ['block:scheduler', 'concept:parallel-width', 'concept:serial-fraction', 'policy:static', 'policy:worksteal'],
    },
    {
      id: 'inside-compute',
      title: 'Inside a compute cluster',
      body: [
        { kind: 'text', text: 'A compute cluster is a set of identical lanes. Its area is shared out between kinds of execution unit, and that mix decides what it is good at.' },
        { kind: 'table', head: ['Unit', 'Best at'], rows: [
          ['Integer (ALU)', 'control, addresses, integer work; the best general unit for ray traversal, and useful for rasterisation'],
          ['Scalar float (FP)', 'shading maths, one value at a time'],
          ['Vector', 'the same maths on many values at once; matrix work when there is no matrix block'],
          ['Texture', 'filtered texture sampling, and little else'],
          ['Branch predictor', 'does no work itself; makes wrong guesses at branches rarer'],
        ] },
        { kind: 'text', text: 'Every unit can attempt every operation, but badly outside its speciality. Each unit\'s time is split between kinds of operation so the whole mix the workload asks for gets done. How close that split comes to the best possible one depends on the scheduler: a simple policy lets each cluster balance the mix on its own, a smarter one sends each kind of work to the hardware that is best at it.' },
        { kind: 'list', items: [
          'Pipeline depth: more stages let the clock run faster, but a wrongly guessed branch throws away more work and the extra latches cost area.',
          'Issue width: a wider lane can start several operations per cycle when the work allows it, and overlap memory waits, but its area grows faster than its width.',
          'Numeric formats: a vector datapath built for 16-bit or 8-bit numbers packs two or four times as many per lane. Each extra format it carries costs area.',
        ] },
      ],
      inGame: 'Select a compute block: the Execution area mix sliders set the unit shares.',
      seeAlso: ['block:compute', 'unit:vec', 'unit:bp', 'concept:pipeline-depth', 'concept:issue-width', 'format:fp16'],
    },
    {
      id: 'memory',
      title: 'Memory: the usual culprit',
      body: [
        { kind: 'text', text: 'Operations need data, and the data lives in memory chips on the board, a long way from the lanes in time. A trip to memory costs tens of nanoseconds; a lane could have done dozens of operations in that time. A lane waiting on memory is stalled.' },
        { kind: 'text', text: 'A cache is a small, fast store on the die. It sits on the route between an executor and the memory controller. If the data a lane wants is in the cache, the trip to memory is avoided.' },
        { kind: 'diagram', stage: 'two-cores', highlight: ['core0', 'cache0', 'mem0'], routes: true, caption: 'core0\'s memory route: through cache0 to the memory controller on the die edge.' },
        { kind: 'list', items: [
          'There are no cache "levels" to declare. Whatever caches lie on the route from an executor to memory, in that order, are its hierarchy.',
          'Whether a cache helps depends on the workload. Every workload has a measured miss curve: how often it would miss in a cache of each size. A workload that streams through data once gains almost nothing; one that keeps returning to the same tile gains a lot once the tile fits.',
          'A bigger cache holds more but answers more slowly, leaks more power and lowers yield.',
          'With ordinary board memory, the memory controller needs cells on the die edge for its pads; more edge cells mean more channels and more bandwidth. (Stacked memory, a later technology, connects through the face of the controller instead.) Bandwidth is shared by everything on the chip.',
        ] },
      ],
      inGame: 'On the test bench, the Memory panel shows the workload\'s miss curve with your caches marked on it.',
      seeAlso: ['block:cache', 'block:memctl', 'concept:cache-hierarchy', 'concept:miss-curve', 'bottleneck:memory-latency', 'pkg:memory'],
    },
    {
      id: 'clock-power-heat',
      title: 'Clock, power and heat',
      body: [
        { kind: 'text', text: 'The clock sets how many steps per second the lanes take. Every block has a fastest clock it can keep up with, set by how much logic sits in one pipeline stage, how long its wires are, and how far it is from its clock source. Each block belongs to its nearest clock block, and a clock domain runs at the pace of its slowest member.' },
        { kind: 'text', text: 'Power blocks deliver current. Each block draws from its nearest one. Higher voltage makes logic switch faster and so raises the clock, but power rises with the square of voltage, and current travelling across the die loses voltage on the way.' },
        { kind: 'list', items: [
          'Power becomes heat. Heat spreads through the silicon and leaves through the cooler. Hot spots form where dense, busy blocks sit together.',
          'Leakage, the power a transistor wastes just by being on, grows with temperature, so heat feeds itself.',
          'At 100 C the chip throttles: it slows its clock until it is safe. A design that throttles has paid for speed it cannot use.',
          'Spreading hot blocks apart helps cooling but lengthens wires, which slows the clock and the trip to cache. Placement is a compromise.',
        ] },
        { kind: 'note', text: 'Clock, voltage, power and temperature all depend on each other. The simulator solves them together, which is why moving one block can change numbers on the other side of the die.' },
      ],
      inGame: 'In the designer, switch the overlay to Temp or Voltage to see the maps.',
      seeAlso: ['block:clock', 'block:power', 'concept:clock-domain', 'concept:power-rail', 'concept:thermal-throttling', 'pkg:cooler', 'pkg:guardband'],
    },
    {
      id: 'what-fast-means',
      title: 'What "fast" means',
      body: [
        { kind: 'text', text: 'Every benchmark result has two throughput numbers. Theoretical peak is what the execution hardware could do at its full, unthrottled clock with every stall removed. Achieved is what it really delivers. The gap between them is the interesting part.' },
        { kind: 'list', items: [
          'Stalled on memory: lanes waiting for data.',
          'Flushed by branches: work thrown away after a wrong guess.',
          'Waiting on dispatch: lanes waiting for the scheduler.',
          'Idle: more lanes than the workload has independent tasks, or bursty work spread unevenly.',
          'Held back: a saturated link, router, cache or memory channel; a thermal or power limit.',
          'Serial: the part of the job that only one lane can do.',
        ] },
        { kind: 'text', text: 'Designing a GPU is the loop of finding the biggest loss, changing the design to shrink it, and finding out what you made worse in exchange. Raising the peak only pays when the chip is already achieving most of it.' },
        { kind: 'note', text: 'A result only counts if the computation was correct. A narrow number format can be fast and wrong; the bench checks every output against a double-precision reference.' },
      ],
      inGame: 'On the test bench, the "Why" panel shows peak against achieved and where the rest went.',
      seeAlso: ['concept:peak-vs-achieved', 'bottleneck:memory-latency', 'bottleneck:serial', 'concept:correctness', 'chapter:first-gpu'],
    },
  ],
};
