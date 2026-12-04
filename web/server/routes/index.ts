import type { RouteDef } from '../core/router';
import { systemRoutes } from './system';
import { accountRoutes } from './accounts';
import { scheduleRoutes } from './schedule';
import { sessionRoutes } from './sessions';
import { attendanceRoutes } from './attendance';
import { navRoutes } from './nav';
import { lockRoutes } from './locks';
import { securityRoutes } from './security';
import { contactRoutes } from './contacts';
import { recordRoutes } from './records';
import { feeRoutes } from './fees';
import { overviewRoutes } from './overview';
import { exportRoutes } from './export';
import { academyConfigRoutes } from './academyConfig';
import { peopleRoutes } from './people';
import { absenceRoutes } from './absences';
import { holidayRoutes } from './holidays';
import { tournamentRoutes } from './tournaments';
import { studentLifecycleRoutes } from './studentLifecycle';
import { auditRoutes } from './audit';
import { settingsRoutes } from './settings';
import { enginePrefsRoutes } from './enginePrefs';
import { waitingListRoutes } from './waitingLists';
import { engineEventRoutes } from './engineEvents';
import { actionCenterRoutes } from './actionCenter';
import { planningRoutes } from './planning';
import { compensationRequestRoutes } from './compensationRequests';
import { vacantBatchRoutes } from './vacantBatches';
import { forceDeleteRoutes } from './forceDelete';

/** Every API route of Clevermate. Order does not matter (paths are exact patterns). */
export function buildRoutes(): RouteDef[] {
  return [...systemRoutes, ...accountRoutes, ...scheduleRoutes, ...sessionRoutes, ...attendanceRoutes, ...navRoutes, ...lockRoutes, ...securityRoutes, ...contactRoutes, ...recordRoutes, ...feeRoutes, ...overviewRoutes, ...exportRoutes, ...academyConfigRoutes, ...peopleRoutes, ...absenceRoutes, ...holidayRoutes, ...tournamentRoutes, ...studentLifecycleRoutes, ...auditRoutes, ...settingsRoutes, ...enginePrefsRoutes, ...waitingListRoutes, ...engineEventRoutes, ...actionCenterRoutes, ...planningRoutes, ...compensationRequestRoutes, ...vacantBatchRoutes, ...forceDeleteRoutes];
}
