/**
 * @description Fabric shared decorator barrel
 * @summary Imports the shared static overrides eagerly and re-exports the
 * Fabric model, mirror, and segregated-data decorator factories. Importing this
 * barrel applies the restored import-time/static contract (Fabric `Model`
 * statics/prototype helpers and the `"fabric"` segregation classifier) with no
 * separate setup step.
 * @memberOf module:for-fabric.shared
 */
import "../shared/overrides";

export * from "./fabric-decorators";
export * from "./fabric-mirror-decorators";
export * from "./fabric-segregated-decorators";
