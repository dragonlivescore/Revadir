/**
 * ============================================================================
 * DOMAIN SERVICES RUNTIME FACTORY (P2.3)
 * ============================================================================
 * Gom 7 domain service tách khỏi singleton `DataService`, hỗ trợ tạo runtime
 * độc lập để kiểm thử hoặc quản lý vòng đời `startAll` / `stopAll` / `disposeAll`.
 */

import { LifecycleScheduler, appScheduler } from "../lifecycle-scheduler.js";
import { TournamentRepository } from "./tournament-repository.js";
import { SyncCoordinator } from "./sync-coordinator.js";
import { OfflineMutationQueue } from "./offline-mutation-queue.js";
import { PresenceService } from "./presence-service.js";
import { AuditRepository } from "./audit-repository.js";
import { BackupService } from "./backup-service.js";
import { EngineFailoverController } from "./engine-failover-controller.js";

export {
  LifecycleScheduler,
  TournamentRepository,
  SyncCoordinator,
  OfflineMutationQueue,
  PresenceService,
  AuditRepository,
  BackupService,
  EngineFailoverController
};

export function createDataServiceRuntime(host = {}, { scheduler = appScheduler } = {}) {
  const effectiveHost = host && typeof host === "object" ? host : {};
  const effectiveScheduler = scheduler || new LifecycleScheduler();

  const tournamentRepo = new TournamentRepository({ host: effectiveHost, scheduler: effectiveScheduler });
  const syncCoordinator = new SyncCoordinator({ host: effectiveHost, scheduler: effectiveScheduler });
  const offlineQueue = new OfflineMutationQueue({ host: effectiveHost, scheduler: effectiveScheduler });
  const presence = new PresenceService({ host: effectiveHost, scheduler: effectiveScheduler });
  const audit = new AuditRepository({ host: effectiveHost, scheduler: effectiveScheduler });
  const backup = new BackupService({ host: effectiveHost, scheduler: effectiveScheduler });
  const failover = new EngineFailoverController({ host: effectiveHost, scheduler: effectiveScheduler });

  const all = [tournamentRepo, syncCoordinator, offlineQueue, presence, audit, backup, failover];

  return {
    scheduler: effectiveScheduler,
    tournamentRepo,
    syncCoordinator,
    offlineQueue,
    presence,
    audit,
    backup,
    failover,
    startAll(slug = "") {
      all.forEach((svc) => svc.start(slug));
    },
    stopAll() {
      all.forEach((svc) => svc.stop());
    },
    disposeAll() {
      all.forEach((svc) => svc.dispose());
      effectiveScheduler.disposeAll();
    },
    getDiagnostics() {
      return {
        scheduler: effectiveScheduler.getSnapshot(),
        services: {
          tournamentRepo: tournamentRepo.getState(),
          syncCoordinator: syncCoordinator.getState(),
          offlineQueue: offlineQueue.getState(),
          presence: presence.getState(),
          audit: audit.getState(),
          backup: backup.getState(),
          failover: failover.getState()
        }
      };
    }
  };
}
