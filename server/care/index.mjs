// Assembles every Care service around one store. Used by server/index.mjs and by the tests.

import { createCore } from './core.mjs';
import { createFamilyService } from './family.mjs';
import { createIdentity } from './identity.mjs';
import { createMyUpchar } from './myupchar.mjs';
import { createMissionService } from './mission.mjs';
import { createPassportService } from './passport.mjs';
import { createPharmacyService } from './pharmacy.mjs';
import { createRadarService } from './radar.mjs';
import { createShortageService } from './shortage.mjs';
import { createSosService } from './sos.mjs';
import { createStorage } from './store.mjs';
import { createVault } from './util.mjs';

export async function createCare({ config, storage, now = () => Date.now(), fetchImpl }) {
  const { store, blobs } = storage ?? (await createStorage(config.care));
  if (!store) {
    return { configured: false, reason: 'The Care workspace has no database configured (set FIREBASE_SERVICE_ACCOUNT_JSON, or CARE_STORE=file for local development).' };
  }
  const vault = createVault(config.care.dataKey, { fallbackSecret: config.sessionSecret, allowDerived: !config.isProduction });
  const core = createCore({ store, config, now });
  const identity = createIdentity({ config, store, now, fetchImpl });
  const family = createFamilyService({ core, blobs: vault.available ? blobs : null, vault });
  const myupchar = createMyUpchar({ apiKey: config.care.myupcharApiKey, fetchImpl, now });
  const radar = createRadarService({ core, myupchar });
  const care = {
    configured: true, store, blobs, vault, core, identity, family, radar,
    pharmacy: createPharmacyService({ core, blobs: vault.available ? blobs : null, vault }),
    sos: createSosService({ core }),
    mission: createMissionService({ core, family }),
    shortage: createShortageService({ core }),
    passport: createPassportService({ core }),
    documentsEnabled: !!blobs && vault.available,
  };
  /** Background upkeep (single instance): expire SOS requests and create refill reminders. */
  let timers = [];
  care.start = () => {
    const run = (fn, label) => () => fn().catch(() => console.warn(`[care] ${label} job failed`));
    timers = [
      setInterval(run(() => care.sos.sweepExpired(), 'sos-expiry'), 5 * 60 * 1000),
      setInterval(run(() => family.scanRefills(), 'refill-reminders'), 60 * 60 * 1000),
    ];
    timers.forEach((t) => t.unref?.());
    run(() => family.scanRefills(), 'refill-reminders')();
  };
  care.stop = async () => {
    timers.forEach(clearInterval);
    await store.flush?.();
  };
  return care;
}
