import { AbsMigration, migration } from "@decaf-ts/core/migrations";

/**
 * @description No-op migration reference used by the Fabric E2E contract
 * @summary Registers the `for-fabric-e2e-1.0.0` migration for the `hlf-fabric` flavour so deployment and E2E flows can exercise the migration contract end-to-end. All lifecycle phases are no-ops.
 * @class ForFabricE2EMigration
 * @extends {AbsMigration<any>}
 */
@migration("for-fabric-e2e-1.0.0", "hlf-fabric")
export class ForFabricE2EMigration extends AbsMigration<any> {
  /**
   * @description Returns the Fabric contract context as the migration query runner
   * @param {any} conn - The connection/context supplied by the migration runner
   * @return {any} The query runner to use for migration phases
   */
  protected getQueryRunner(conn: any): any {
    return conn;
  }

  /**
   * @description Prepares the migration (no-op)
   * @return {Promise<void>} Resolves immediately
   */
  async up(): Promise<void> {
    return;
  }

  /**
   * @description Reverts the migration (no-op)
   * @return {Promise<void>} Resolves immediately
   */
  async down(): Promise<void> {
    return;
  }

  /**
   * @description Applies the migration (no-op)
   * @return {Promise<void>} Resolves immediately
   */
  async migrate(): Promise<void> {
    return;
  }
}
