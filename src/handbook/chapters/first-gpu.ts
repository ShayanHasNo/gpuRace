import type { Chapter } from '../types';

/**
 * A guided build. Each page ends at a stage from stages.ts that can be opened in the
 * designer. tests/handbook.test.ts asserts every effect claimed here.
 */
export const FIRST_GPU: Chapter = {
  id: 'first-gpu',
  title: 'Build your first GPU',
  intro: 'Three stages, from the least that runs to the reference design. Open each in the designer and put it on the test bench as you go.',
  pages: [
    {
      id: 'minimal',
      title: 'Stage 1: the least that runs',
      stage: 'minimal',
      body: [
        { kind: 'text', text: 'Five blocks and two links make a working chip.' },
        { kind: 'diagram', stage: 'minimal', routes: true, caption: 'One core, wired to the scheduler for tasks and straight to the memory controller for data.' },
        { kind: 'steps', items: [
          'Place a compute block. It is the only block here that does the workload\'s operations.',
          'Place a scheduler and link it to the core. Without that link the core never receives a task.',
          'Place a memory controller touching the die edge and link it to the core. On the starting memory type, two edge cells make one channel; a controller in the middle of the die has no pads and drives nothing.',
          'Place a clock block. Every block runs off its nearest clock.',
          'Place a power block. Every block draws from its nearest one.',
        ] },
        { kind: 'text', text: 'The designer tells you when something essential is missing. Delete the scheduler and the issues list reads "The design has no scheduler." Move the memory controller off the edge and it reads "No memory controller reaches enough of the die edge to drive a memory channel."' },
        { kind: 'text', text: 'Put this stage on the test bench with Matrix multiply at size 128, tile 32. It passes, slowly. Look at the Why panel: most of the lanes\' time is spent stalled waiting on memory, because every data access is a full trip to the board.' },
      ],
      inGame: 'Press "Open this in the designer", save it, then run it on the test bench.',
      seeAlso: ['block:compute', 'block:scheduler', 'block:memctl', 'block:clock', 'block:power', 'link', 'bottleneck:memory-latency'],
    },
    {
      id: 'add-cache',
      title: 'Stage 2: put a cache in the way',
      stage: 'cache',
      body: [
        { kind: 'text', text: 'The fix for waiting on memory is to keep recently used data on the die. Place a cache between the core and the memory controller, and rewire so the route to memory passes through it: memory controller to cache, cache to core.' },
        { kind: 'diagram', stage: 'cache', highlight: ['cache0'], routes: true, caption: 'The cache is on the core\'s route to memory, so every access tries it first.' },
        { kind: 'text', text: 'Run the same multiply again with the same seed. It finishes about four times sooner, and the share of time stalled on memory drops from most of it to under a quarter. Nothing about the core changed: same lanes, same clock. It is simply waiting less.' },
        { kind: 'list', items: [
          'This works because a tiled matrix multiply keeps returning to the same tile, and the tile fits in this cache. Check the miss curve on the bench: the cache\'s marker sits past the point where the curve drops.',
          'Try Colour conversion instead. It streams through the image once and never returns, so the same cache helps it far less.',
          'The cache cost you die area, some leakage power and a little yield.',
        ] },
        { kind: 'note', text: 'An executor takes the quickest route to memory. If you leave a direct link from the memory controller to the core and it is quicker than the way through the cache, the core uses it and the cache is skipped. The designer warns when a cache is on nobody\'s route, and selecting a core shows its route.' },
      ],
      inGame: 'On the bench, choose Stage 1 as "Compare against" and press Run on both.',
      seeAlso: ['block:cache', 'concept:cache-hierarchy', 'concept:miss-curve', 'workload:matmul', 'workload:colorConvert'],
    },
    {
      id: 'second-core',
      title: 'Stage 3: a second core',
      stage: 'two-cores',
      body: [
        { kind: 'text', text: 'Now that one core is mostly busy, a second one is worth having. Place another compute block and link it to the same scheduler and the same cache.' },
        { kind: 'diagram', stage: 'two-cores', highlight: ['core1'], caption: 'Two cores share one scheduler and one cache. This is the company\'s reference design.' },
        { kind: 'text', text: 'The multiply now finishes in about half the time again, because the work divides cleanly into independent tiles and there are twice the lanes. Power nearly doubles as well, and the die runs hotter.' },
        { kind: 'list', items: [
          'The two cores now share the cache\'s capacity and its link to memory. Add enough cores and those become the limit instead.',
          'More lanes do nothing for work that cannot be split. Run Pointer chase from the memory workloads: the second core does not help at all.',
          'Had you added the second core in Stage 1, before the cache, both cores would have spent their time waiting on memory. The order in which you remove limits matters.',
        ] },
      ],
      inGame: 'Compare Stage 2 and Stage 3 on Matrix multiply, then on Pointer chase.',
      seeAlso: ['concept:parallel-width', 'concept:serial-fraction', 'workload:pointerChase', 'concept:peak-vs-achieved'],
    },
    {
      id: 'next',
      title: 'Where to go from here',
      body: [
        { kind: 'text', text: 'You now have the reference design and a method: benchmark, read the biggest loss, change one thing, benchmark again with the same inputs. Some experiments that teach a lot:' },
        { kind: 'list', items: [
          'Shift a core\'s execution mix toward Vector and run Matrix multiply; then toward Texture and run the rasteriser. Specialising for one hurts the other.',
          'Run Matrix multiply at sizes 64, 256 and 1024 on the same design. A chip that is well balanced at one size can be starved for memory at another.',
          'Raise the power block\'s voltage a little at a time and watch clock, power and temperature. Find where throttling takes back what the voltage gave.',
          'Move the cache to the far side of the die and watch the link delay and the memory stall grow.',
          'Lower the timing guardband in the Package tab: a faster clock, and fewer dies that pass speed test.',
        ] },
        { kind: 'text', text: 'Research never makes a chip faster by itself. It unlocks new blocks, materials and options, each with its own costs. The Reference section explains every one of them.' },
      ],
      inGame: 'The research terminal is in the research nook, in the south of the apartment.',
      seeAlso: ['unit:vec', 'unit:tex', 'pkg:guardband', 'concept:thermal-throttling', 'concept:research'],
    },
  ],
};
