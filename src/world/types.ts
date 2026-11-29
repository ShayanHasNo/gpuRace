/**
 * Contracts for the walkable company. The world is the game's navigation: rooms and objects
 * lead to the systems; there is no global menu.
 *
 * Coordinates: tiles, origin top-left, x right, y down. One tile is TILE logical pixels.
 * A character occupies roughly one tile; its position is its feet.
 */

export const TILE = 16;

export type Dir = 'up' | 'down' | 'left' | 'right';

export type Floor =
  | 'none' // outside the building
  | 'carpet' // offices
  | 'wood' // executive office, conference room
  | 'lab' // anti-static lab flooring
  | 'tile' // corridor
  | 'concrete' // server/utility
  | 'cleanroom'; // perforated raised floor

/** Places the player can use. Each maps to one focused interface. */
export type StationId =
  | 'architecture' // GPU design workstation
  | 'testing' // computational test bench
  | 'research' // research terminal
  | 'executive' // executive desk computer: finances, strategy, time
  | 'conference' // conference table: market, rivals, records
  | 'software' // software workstation: drivers and compiler focus
  | 'handbook' // reference stand: the engineering handbook
  | 'hardware-lab' // not built yet: for-lease door
  | 'fab'; // not built yet: for-lease door

export type ObjectKind =
  | 'executiveDesk'
  | 'desk'
  | 'workstation' // desk with tower PC and two monitors
  | 'testBench' // open bench: GPU board on a riser, PSU, cabling, monitor
  | 'oscilloscope'
  | 'thermalCamera' // on a tripod, aimed at the bench
  | 'powerMeter'
  | 'researchTerminal'
  | 'whiteboard' // wall mounted
  | 'conferenceTable'
  | 'chair'
  | 'serverRack'
  | 'phone'
  | 'plant'
  | 'shelf' // component storage
  | 'cabinet'
  | 'printer'
  | 'coffee'
  | 'sofa'
  | 'waferCase' // display case with a wafer
  | 'boardRack' // rack of prototype boards
  | 'referenceStand' // lectern with an open reference binder and a shelf of manuals
  | 'door'
  | 'leaseDoor' // door to space the company does not have yet
  | 'window'
  | 'rug'
  | 'bin';

export interface WorldObject {
  id: string;
  kind: ObjectKind;
  x: number;
  y: number;
  /** Footprint in tiles. */
  w: number;
  h: number;
  /** Blocks movement. */
  solid: boolean;
  facing?: Dir;
  /** If set, pressing E next to the object opens this station. */
  station?: StationId;
  /** Shown in the interaction prompt, e.g. "Architecture workstation". */
  label?: string;
}

export interface Room {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  floor: Floor;
}

export type NpcRole = 'architect' | 'test' | 'software' | 'research';

export interface NpcSpec {
  id: string;
  name: string;
  role: NpcRole;
  /** Index into the character looks the art provides. */
  look: number;
  /** Where they work, and other spots they walk to (whiteboard, coffee, a colleague). */
  home: { x: number; y: number; facing: Dir };
  haunts: { x: number; y: number }[];
}

export interface WorldMap {
  width: number;
  height: number;
  /** Row strings, one char per tile: '#' wall, '.' walkable floor, ' ' outside. */
  tiles: string[];
  rooms: Room[];
  objects: WorldObject[];
  npcs: NpcSpec[];
  spawn: { x: number; y: number; facing: Dir };
}

/** Live state the world shows on its equipment. */
export interface WorldActivity {
  /** A benchmark is running: bench monitors, fans and instruments come alive. */
  benchRunning: boolean;
  /** Stations to mark with a small "something new here" indicator. */
  attention: StationId[];
}

export interface WorldCallbacks {
  /** The player pressed E at a station. The host opens the interface and pauses the world. */
  onInteract(station: StationId, object: WorldObject): void;
  /** The player pressed E facing an employee. */
  onTalk(npc: NpcSpec): void;
  /** Called every frame; keep it cheap. */
  activity(): WorldActivity;
}

export interface WorldHandle {
  /** Stop input and animation while a station interface is open; resume when it closes. */
  pause(): void;
  resume(): void;
  /** Put the player in front of a station (quick travel). */
  travel(station: StationId): void;
  /** Stations the player has used, in first-visit order. */
  visited(): StationId[];
  destroy(): void;
}

/** State of an object the art may want when drawing it. */
export interface ObjectState {
  /** Equipment is doing something (benchmark running, someone working at it). */
  active: boolean;
  /** The player is close enough to use it. */
  highlighted: boolean;
}
