import type { RouteDef } from '../core/router';
import { systemRoutes } from './system';
import { accountRoutes } from './accounts';

/** Every API route of Clevermate. Order does not matter (paths are exact patterns). */
export function buildRoutes(): RouteDef[] {
  return [...systemRoutes, ...accountRoutes];
}
