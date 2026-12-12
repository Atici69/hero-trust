import {
  expireStoredPrivateMediaSession,
  listExpiredPrivateMediaSessions,
  listDuePrivateMediaDeletions,
  schedulePrivateMediaDeletionRetry,
  confirmStoredPrivateMediaDeletion
} from "./private-media-store.mjs";

/**
 * Internal scheduled cleanup only. No upload/read/list operation is performed.
 * R2 delete is idempotent; if the DB confirmation fails after storage deletion,
 * the next sweep safely repeats the delete before marking the row deleted.
 */
export async function sweepPrivateMediaDeletions(db, {
  bucket, now = Date.now(), limit = 25
} = {}) {
  if (!bucket) {
    return Object.freeze({ enabled: false, expiredQueued: 0, deleted: 0, retriesScheduled: 0 });
  }
  if (typeof bucket.delete !== "function") throw new TypeError("Invalid private media bucket");
  if (!Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError("Invalid private media sweep options");
  }

  const expired = await listExpiredPrivateMediaSessions(db, { now, limit });
  let expiredQueued = 0;
  for (const session of expired) {
    const queued = await expireStoredPrivateMediaSession(db, {
      tenantId: session.tenantId,
      sessionId: session.sessionId,
      now
    });
    if (queued?.state === "deletion_pending") expiredQueued++;
  }

  const due = await listDuePrivateMediaDeletions(db, { now, limit });
  let deleted = 0;
  let retriesScheduled = 0;
  for (const item of due) {
    try {
      await bucket.delete(item.objectKey);
      const confirmed = await confirmStoredPrivateMediaDeletion(db, {
        tenantId: item.tenantId,
        sessionId: item.session.sessionId,
        now,
        storageConfirmed: true
      });
      if (confirmed?.state === "deleted") deleted++;
    } catch {
      const retry = await schedulePrivateMediaDeletionRetry(db, {
        tenantId: item.tenantId,
        sessionId: item.session.sessionId,
        now
      });
      if (retry) retriesScheduled++;
    }
  }

  return Object.freeze({ enabled: true, expiredQueued, deleted, retriesScheduled });
}
