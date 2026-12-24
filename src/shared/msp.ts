function normalizeMspBase(mspId: string): string {
  return mspId.replace(/MSP$/i, "").toLowerCase();
}

/**
 * @description Checks whether two MSP identifiers refer to the same organization.
 * @summary Compares exact values first, then falls back to a case-insensitive
 * comparison with any trailing `MSP` suffix removed. Fabric organizations can be
 * referenced either by their short org name (for example `orga`) or by their
 * channel MSP id (`OrgaMSP`), so mirror metadata and collection generation use
 * this helper to treat both forms as equivalent.
 * @param {string} [identityMsp] - MSP id observed on the identity/context.
 * @param {string} [mirrorMsp] - MSP id (or org name) stored on mirror metadata.
 * @return {boolean} True when both identifiers resolve to the same organization.
 * @function mspIdMatches
 * @example
 * mspIdMatches("OrgaMSP", "orga"); // true
 * mspIdMatches("OrgaMSP", "OrgB"); // false
 * @memberOf module:for-fabric.shared
 */
export function mspIdMatches(
  identityMsp: string | undefined,
  mirrorMsp: string | undefined
): boolean {
  if (!identityMsp || !mirrorMsp) return false;
  if (identityMsp === mirrorMsp) return true;
  return normalizeMspBase(identityMsp) === normalizeMspBase(mirrorMsp);
}

/**
 * @description Resolves an MSP id (or org name) to a channel MSP id.
 * @summary Uses an exact/case-insensitive match from the supplied known MSP ids
 * when available; otherwise converts a short org name to the `<Capitalized>MSP`
 * convention used by the deployment. Values already ending in `MSP` are kept.
 * @param {string} mspId - MSP id or short organization name.
 * @param {Array<string | undefined>} [known] - Candidate channel MSP ids.
 * @return {string} The resolved channel MSP id.
 * @function canonicalMspId
 * @example
 * canonicalMspId("orga", ["OrgaMSP", "OrgbMSP"]); // "OrgaMSP"
 * canonicalMspId("orgb"); // "OrgbMSP"
 * canonicalMspId("OrgaMSP"); // "OrgaMSP"
 * @memberOf module:for-fabric.shared
 */
export function canonicalMspId(
  mspId: string,
  known: Array<string | undefined> = []
): string {
  if (/MSP$/i.test(mspId)) return mspId;
  const match = known.find((candidate) => !!candidate && mspIdMatches(candidate, mspId));
  if (match) return match;
  return `${mspId.charAt(0).toUpperCase()}${mspId.slice(1)}MSP`;
}
