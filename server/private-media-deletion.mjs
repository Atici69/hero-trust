import {
  assertPrivateMediaTenantScope,
  transitionPrivateMediaSession
} from "./private-media-session.mjs";

/**
 * Moves an expired session into the deletion queue. This changes metadata only;
 * it never reads or uploads media.
 */
export function expirePrivateMediaSession(session, { tenantId, now }) {
  assertPrivateMediaTenantScope(session, tenantId);
  if (!Number.isSafeInteger(now) || now <= 0) throw new TypeError("Invalid now");
  if (session.state === "deleted" || session.state === "deletion_pending") return session;
  if (now < session.expiresAt) return session;
  return transitionPrivateMediaSession(session, "deletion_pending", {
    now,
    deletionReason: "expired"
  });
}

/**
 * Executes one deletion attempt through a provider adapter.
 *
 * Adapter contract:
 *   deleteObject({ key }) -> Promise<{ deleted: true }>
 *
 * The adapter MUST treat an already-absent object as successfully deleted,
 * enforce private-bucket access, and avoid logging the key. A false, malformed,
 * or thrown result never advances the session to "deleted".
 */
export async function attemptPrivateMediaDeletion(session, {
  tenantId, storage, now
}) {
  assertPrivateMediaTenantScope(session, tenantId);
  if (!Number.isSafeInteger(now) || now <= 0) throw new TypeError("Invalid now");

  if (session.state === "deleted") {
    return Object.freeze({ session, deleted: true, alreadyDeleted: true });
  }
  if (session.state !== "deletion_pending") {
    throw new TypeError("Media session is not pending deletion");
  }
  if (!storage || typeof storage.deleteObject !== "function") {
    throw new TypeError("Private storage adapter is unavailable");
  }

  let result;
  try {
    result = await storage.deleteObject({ key: session.objectKey });
  } catch {
    return Object.freeze({ session, deleted: false, retryable: true });
  }
  if (!result || result.deleted !== true) {
    return Object.freeze({ session, deleted: false, retryable: true });
  }

  const deletedSession = transitionPrivateMediaSession(session, "deleted", {
    now,
    deletionConfirmed: true
  });
  return Object.freeze({ session: deletedSession, deleted: true, alreadyDeleted: false });
}
