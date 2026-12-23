// Де гра під'єднується до карти двійника. deck.ts знає лише цей файл: поки гру не відкрито, тут null і нічого не коштує.
import type { Layer, PickingInfo } from '@deck.gl/core';
import type { Footprints } from '../trees';

export interface GameView {
  /** Ключ змін контурів і висот: інший ключ — тайли будівель перемальовуються. */
  key: string;
  /** Дані тайла з правками гри: знесені будівлі зникають, надбудовані вищають. */
  edit(tile: any, data: any): any;
  /** Нові будівлі, крани, знаки, дерева. look — світло й матеріал, як у будівель міста. */
  layers(look: { night: number; haze: number[]; material: unknown; realistic: boolean }): Layer[];
  /** Контури нових будівель, щоб дерева не росли крізь них, і чи знесено наявну. */
  footprints(): Footprints[];
  gone: ReadonlySet<number>;
  /** Клік ставить об'єкт чи точку контуру: true — вибирати об'єкт під курсором не треба. */
  place(lon: number, lat: number): boolean;
  pick(hits: PickingInfo[]): void;
  /** Підказка біля курсора: null — нічого, undefined — звичайна. */
  tooltip(info: PickingInfo): string | null | undefined;
}
export const hook: { view: GameView | null } = { view: null };
