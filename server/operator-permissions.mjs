/**
 * Server-side least-privilege authorization for verified operator identities.
 * OPERATOR_PERMISSIONS is JSON: { "<verified-sub>": ["tenant:read", ...] }.
 * Never pass unverified request claims to this module.
 */
export const OPERATOR_PERMISSIONS = Object.freeze([
  "tenant:read",
  "tenant:manage",
  "tenant:key:issue",
  "tenant:key:revoke",
  "audit:read"
]);

const allowed = new Set(OPERATOR_PERMISSIONS);

export function authorizeOperator(claims, requiredPermission, env) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims) ||
      typeof claims.subject !== "string" || !claims.subject ||
      claims.subject.length > 256 || typeof requiredPermission !== "string" ||
      !allowed.has(requiredPermission) || typeof env?.OPERATOR_PERMISSIONS !== "string" ||
      env.OPERATOR_PERMISSIONS.length > 16_384) return false;
  try {
    const map = JSON.parse(env.OPERATOR_PERMISSIONS);
    if (!map || typeof map !== "object" || Array.isArray(map)) return false;
    const permissions = Object.prototype.hasOwnProperty.call(map, claims.subject)
      ? map[claims.subject] : null;
    if (!Array.isArray(permissions) || permissions.length > OPERATOR_PERMISSIONS.length) return false;
    const unique = new Set(permissions);
    if (unique.size !== permissions.length ||
        permissions.some(permission => typeof permission !== "string" || !allowed.has(permission))) return false;
    return unique.has(requiredPermission);
  } catch {
    return false;
  }
}
