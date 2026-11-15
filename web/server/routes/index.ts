import type { RouteDef } from '../core/router';
import { systemRoutes } from './system';
import { accountRoutes } from './accounts';
import { scheduleRoutes } from './schedule';

/** Every API route of Clevermate. Order does not matter (paths are exact patterns). */
export function buildRoutes(): RouteDef[] {
  return [...systemRoutes, ...accountRoutes, ...scheduleRoutes];
}
