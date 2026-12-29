/**
 * @description Fabric version constants and import-time library registration
 * @summary Exports the package version placeholders and registers the package
 * name/version with `Metadata.registerLibrary` as an import-time side effect.
 * Registering the Fabric library version requires no separate setup step.
 * @memberOf module:for-fabric
 */
import { Metadata } from "@decaf-ts/decoration";

/**
 * @description Stores the current package version
 * @summary A constant representing the version of the `@decaf-ts/for-fabric` package.
 * @const VERSION
 * @memberOf module:for-fabric
 */
export const VERSION = "##VERSION##";

/**
 * @description Represents the current commit hash of the module build.
 * @summary Stores the current git commit hash for the package. The build replaces
 * the placeholder with the actual commit hash at publish time.
 * @const COMMIT
 */
export const COMMIT = "##COMMIT##";

/**
 * @description Represents the full version string of the module.
 * @summary Stores the semver version and commit hash for the package.
 * The build replaces the placeholder with the actual `<version>-<commit>` value at publish time.
 * @const FULL_VERSION
 */
export const FULL_VERSION = "##FULL_VERSION##";

/**
 * @description Stores the current package name
 * @summary A constant representing the `@decaf-ts/for-fabric` package name used when registering the library version with decoration metadata.
 * @const PACKAGE_NAME
 * @memberOf module:for-fabric
 */
export const PACKAGE_NAME = "##PACKAGE##";

/**
 * @description Registers the Fabric library version at import time
 * @summary Calls `Metadata.registerLibrary` with the package name and version
 * when this module loads, part of the restored import-time/static contract.
 * @memberOf module:for-fabric
 */
Metadata.registerLibrary(PACKAGE_NAME, VERSION);
