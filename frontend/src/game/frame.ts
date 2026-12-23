// Місцева площина гри: метри на схід і північ від південно-західного кута меж міста (city.json bbox), як у паспортах.
import { KX, KY } from '../access';
import type { XY } from './world';

let lon0 = 30.2, lat0 = 50.2;
export function setFrame(bbox: number[]) { [lon0, lat0] = bbox; }
export const toXY = (lon: number, lat: number): XY => [(lon - lon0) * KX, (lat - lat0) * KY];
export const toLL = (p: XY): [number, number] => [lon0 + p[0] / KX, lat0 + p[1] / KY];
