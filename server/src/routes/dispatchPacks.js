/**
 * routes/dispatchPacks.js
 * Pack sizes (from BC), numbered prepacks (assembler job) and the chiller DPL print.
 */
import * as packs from '../controllers/dispatchPackController.js';

export function registerDispatchPackRoutes(router, { canDispAssemble, canDispatch }) {
  router.get(   '/dispatch/pack-items',            ...canDispAssemble, packs.packItems);
  router.get(   '/dispatch/prepacks',              ...canDispAssemble, packs.listPrepacks);
  router.get(   '/dispatch/prepacks/stock',        ...canDispAssemble, packs.prepackStock);
  router.get(   '/dispatch/prepacks/lookup',       ...canDispAssemble, packs.lookupPrepack);
  router.get(   '/dispatch/prepacks/applied',       ...canDispAssemble, packs.appliedPrepacks);
  router.get(   '/dispatch/prepacks/trace',         ...canDispAssemble, packs.tracePrepack);
  router.get(   '/dispatch/prepacks/session',       ...canDispAssemble, packs.prepackSession);
  router.post(  '/dispatch/prepacks/session/start', ...canDispAssemble, packs.startPrepackSession);
  router.post(  '/dispatch/prepacks/session/end',   ...canDispAssemble, packs.endPrepackSession);
  router.get(   '/dispatch/prepacks/productivity',  ...canDispAssemble, packs.prepackProductivity);
  router.get(   '/dispatch/prepacks/labels',       ...canDispAssemble, packs.prepackLabels);
  router.post(  '/dispatch/prepacks',              ...canDispAssemble, packs.createPrepacks);
  router.post(  '/dispatch/prepacks/void',         ...canDispAssemble, packs.voidPrepacks);
  router.post(  '/dispatch/prepacks/:id/void',     ...canDispAssemble, packs.voidPrepack);
  router.get(   '/dispatch/orders/:id/dpl',        ...canDispatch,     packs.orderDpl);
}
