// Чи малюється місто повною сценою (render/scene.ts). Окремо від неї, бо підкладка (map.ts) вантажиться раніше за deck.gl.
import { quality } from '../quality';
import { state } from '../state';

/** Чи вміє відеокарта буфери з повним діапазоном яскравості: уточнює Scene.setup. */
export const support = { float: true };
/** Реалістичний вигляд, достатній пристрій (quality.ts), без рельєфу. */
export const sceneOn = () => state.realistic && !state.paint && !state.terrain && quality().samples > 0 && support.float;
