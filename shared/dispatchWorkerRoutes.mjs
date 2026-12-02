export const workerPaths = Object.freeze({
  assembly: '/dispatch/assembly',
  packing: '/dispatch/packing',
  loading: '/dispatch/loading',
  stocktake: '/dispatch/stocktakes',
});
export function workerRoutes(user) {
  return (user?.workerStages || []).flatMap(stage => {
    const path = workerPaths[stage];
    return path ? (stage === 'assembly' ? [path, '/dispatch/prepacks'] : [path]) : [];
  });
}
export function workerLanding(user) {
  return workerRoutes(user)[0] || '/no-access';
}
