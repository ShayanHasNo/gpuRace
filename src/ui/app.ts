/**
 * What every screen gets. Screens are plain functions:
 *   export function mountX(root: HTMLElement, app: App): () => void   (returns its cleanup)
 * A screen re-renders from app.store.get() whenever the store notifies.
 */
import type { ActionResult, GameState } from '../game/types';
import type { EvalContext, GpuDesign, TechCatalog } from '../sim/types';

export type ScreenId = 'design' | 'lab' | 'research' | 'company' | 'market' | 'records';

export interface Store {
  get(): GameState;
  /** Called after every state change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export interface Actions {
  advanceMonth(): ActionResult;
  /** Create or overwrite a saved design; returns its id in message when ok. */
  saveDesign(design: GpuDesign, id?: string): ActionResult;
  deleteDesign(id: string): ActionResult;
  /** Order masks for a saved design. Costs the tape-out fee; silicon returns after the lead time. */
  tapeOut(designId: string, productName: string): ActionResult;
  /** Put taped-out silicon on sale. */
  launch(productId: string, price: number, monthlyBuild: number): ActionResult;
  setPrice(productId: string, price: number): ActionResult;
  setMonthlyBuild(productId: string, units: number): ActionResult;
  discontinue(productId: string): ActionResult;
  startResearch(itemId: string): ActionResult;
  queueResearch(itemId: string): ActionResult;
  cancelResearch(): ActionResult;
  hire(role: 'engineers' | 'researchers' | 'driverDevs', delta: number): ActionResult;
  newGame(companyName: string, seed?: number): ActionResult;
  save(): ActionResult;
  load(): ActionResult;
}

export interface App {
  store: Store;
  actions: Actions;
  tech: TechCatalog;
  /** Evaluation context (software budget, driver maturity) for a design in the current game. */
  evalContext(design: GpuDesign): EvalContext;
  /** Switch screen. `designId` opens that saved design in the editor. */
  navigate(screen: ScreenId, params?: { designId?: string }): void;
}
