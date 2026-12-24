import {
  Context as Ctx,
  Contract,
  Info,
  Transaction,
} from "fabric-contract-api";
import { Constructor, Metadata } from "@decaf-ts/decoration";
import {
  Adapter,
  MaybeContextualArg,
  MethodOrOperation,
  MigrationError,
  PersistenceKeys,
} from "@decaf-ts/core";
import { Migration } from "@decaf-ts/core";
import {
  FabricContextualizedArgs,
  FabricContractAdapter,
} from "./ContractAdapter";
import {
  FabricFlavour,
  healthcheck,
  MissingContextError,
} from "../shared/index";
import { InternalError } from "@decaf-ts/db-decorators";
import { FabricContractContext } from "./ContractContext";
import { VERSION, PACKAGE_NAME } from "../version";

/**
 * @description Fabric chaincode contract for running registered data migrations
 * @summary Exposes a `migrate` transaction that finds a migration by reference among registered `hlf-fabric` migrations and runs up, migrate and down around the Fabric contract context. Empty or unknown migration registries are handled gracefully and unknown references raise `MigrationError`.
 * @class MigrationContract
 * @extends {Contract}
 */
@Info({
  title: "MigrationContract",
  description: "Contract for managing data migrations",
})
export class MigrationContract extends Contract {
  private _adapter?: FabricContractAdapter;

  protected initialized: boolean = false;

  constructor() {
    super(MigrationContract.name);
  }

  protected get adapter() {
    if (!this._adapter) {
      try {
        this._adapter = Adapter.get(FabricFlavour) as any;
        if (!this._adapter)
          throw new InternalError(`failed to load adapter. instantiation`);
      } catch {
        try {
          this._adapter = new FabricContractAdapter();
        } catch (e: unknown) {
          throw new InternalError(`Failed to instantiate adapter: ${e}`);
        }
      }
    }
    return this._adapter;
  }

  /**
   * @description Runs a registered migration by reference
   * @summary Parses optional JSON array migration arguments, locates the migration with the matching reference, then invokes `up`, `migrate` and `down` in order using the contract context as the query runner.
   * @param {Ctx} context - The Fabric chaincode transaction context
   * @param {string} reference - The migration reference to execute
   * @param {string} [migrationArgs] - Optional JSON-encoded array of extra migration arguments
   * @return {Promise<void>} Resolves when the migration completes
   * @throws {InternalError} When migrationArgs is not a JSON array
   * @throws {MigrationError} When the reference is not found or any migration phase fails
   */
  @Transaction()
  async migrate(
    context: Ctx,
    reference: string,
    migrationArgs?: string
  ): Promise<void> {
    let argz: any[] = [];
    if (migrationArgs) {
      argz = JSON.parse(migrationArgs) as any;
      if (!Array.isArray(argz)) {
        throw new InternalError("Migration arguments must be an array");
      }
    }
    const { log, ctx } = (
      await this.logCtx([context], PersistenceKeys.MIGRATION, true)
    ).for(this.migrate);

    const migrations = this.getRegisteredMigrations();

    const migrationMeta = migrations.find((m) => m.reference === reference);

    if (!migrationMeta) {
      throw new MigrationError(`Migration ${reference} not found`);
    }

    log.verbose(`migration ${reference} found`);
    const MigrationClass: Constructor<Migration<any, any>> =
      migrationMeta.class;
    const m = new MigrationClass();
    // For Fabric, use the context as the query runner
    const qr: any = ctx;
    const ctxArgs = [...argz, ctx] as [...any[], typeof ctx];

    try {
      log.verbose(`migration ${reference} up`);
      await m.up(qr, this.adapter, ...ctxArgs);
    } catch (e: unknown) {
      throw new MigrationError(
        `failed to initialize migration ${m.reference}: ${e}`
      );
    }
    try {
      log.verbose(`migration ${reference} migrate`);
      await m.migrate(qr, this.adapter, ...ctxArgs);
    } catch (e: unknown) {
      throw new MigrationError(`failed to migrate ${m.reference}: ${e}`);
    }
    try {
      log.verbose(`migration ${reference} down`);
      await m.down(qr, this.adapter, ...ctxArgs);
    } catch (e: unknown) {
      throw new MigrationError(
        `failed to conclude migration ${m.reference}: ${e}`
      );
    }
  }

  /**
   * @description Lists migrations registered for the Fabric flavour
   * @summary Reads Decorator metadata migrations, tolerating an empty or unavailable migration registry, and returns only entries whose metadata flavour matches `FabricFlavour`.
   * @return {Array<{class: any, reference: string, flavour: string}>} The registered Fabric migrations
   */
  protected getRegisteredMigrations(): Array<{
    class: any;
    reference: string;
    flavour: string;
  }> {
    const migrations: Array<{
      class: any;
      reference: string;
      flavour: string;
    }> = [];

    const migrationList = (() => {
      try {
        return Metadata.migrations() || [];
      } catch {
        return [] as Array<[string, any]>;
      }
    })();

    for (const [, MigrationClass] of migrationList) {
      const meta = Metadata.get(MigrationClass, PersistenceKeys.MIGRATION);

      if (!meta) continue;

      if (meta.flavour !== FabricFlavour) continue;

      migrations.push({
        class: MigrationClass,
        reference: meta.reference,
        flavour: meta.flavour,
      });
    }

    return migrations;
  }

  protected async init(ctx: Ctx | FabricContractContext): Promise<void> {
    const { log } = (
      await this.logCtx([ctx], PersistenceKeys.INITIALIZATION, true)
    ).for(this.init);
    log.info(`Running contract ${this.getName()} initialization...`);
    this.initialized = true;
    log.info(`Contract initialization completed.`);
  }

  async healthcheck(
    ctx: Ctx | FabricContractContext
  ): Promise<string | healthcheck> {
    const { log } = (await this.logCtx([ctx], "healthcheck", true)).for(
      this.healthcheck
    );
    log.info(`Running Healthcheck: ${this.initialized}...`);
    return {
      healthcheck: this.initialized,
      version: VERSION,
      package: PACKAGE_NAME,
    };
  }

  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD
  ): FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>;
  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD,
    allowCreate: false
  ): FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>;
  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD,
    allowCreate: true
  ): Promise<
    FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
  >;
  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD,
    allowCreate: boolean = false
  ):
    | Promise<
        FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
      >
    | FabricContextualizedArgs<ARGS, METHOD extends string ? true : false> {
    const ctx = args.pop();
    if (!ctx || !ctx.stub) {
      throw new MissingContextError(`No valid context provided...`);
    }
    const contextualized = this.adapter["logCtx"](
      [undefined, ...args] as any,
      operation,
      allowCreate as any,
      ctx
    ) as
      | FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
      | Promise<
          FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
        >;
    function squashArgs(ctx: FabricContextualizedArgs) {
      ctx.ctxArgs.shift(); // removes added model to args
      return ctx as any;
    }

    if (!(contextualized instanceof Promise)) return squashArgs(contextualized);
    return contextualized.then(squashArgs);
  }
}
