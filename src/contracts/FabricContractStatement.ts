import {
  CouchDBAdapter,
  CouchDBGroupOperator,
  CouchDBKeys,
  CouchDBOperator,
  MangoOperator,
  MangoQuery,
  MangoSelector,
} from "@decaf-ts/for-couchdb";
import { Model } from "@decaf-ts/decorator-validation";
import { FabricContractContext } from "./ContractContext";
import { CouchDBStatement } from "@decaf-ts/for-couchdb";
import {
  AdapterFlags,
  Condition,
  ContextualArgs,
  MaybeContextualArg,
  OrderDirection,
  QueryError,
} from "@decaf-ts/core";
import {
  applyMirrorFlags,
  applySegregationFlags,
  extractMspId,
} from "../shared/decorators";

/**
 * @description Statement wrapper for executing Mango queries within Fabric contracts
 * @summary Bridges CouchDB-style queries to Fabric via the FabricContractAdapter, handling identity and primary key projection when needed and resolving aggregate selectors through manual aggregation metadata.
 * @template M - Model type this statement operates on
 * @template R - Result type returned by the statement
 * @param {CouchDBAdapter<any, void, FabricContractContext>} adapter - The Fabric contract adapter used for raw execution
 * @param {Partial<AdapterFlags>} [overrides] - Optional adapter flags overriding the statement defaults
 * @class FabricStatement
 * @extends {CouchDBStatement<M, CouchDBAdapter<any, void, FabricContractContext>, R>}
 * @example
 * ```typescript
 * const stmt = new FabricStatement<MyModel, MyModel[]>(adapter);
 * const result = await stmt.raw<MyModel[]>({ selector: { type: "MyModel" } });
 * ```
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant App
 *   participant Statement
 *   participant Adapter
 *   participant Ledger
 *   App->>Statement: raw({ selector })
 *   Statement->>Adapter: adapter.raw(mango, true, ctx)
 *   Adapter->>Ledger: Evaluate query
 *   Adapter-->>Statement: rows
 *   Statement-->>App: models
 */
export class FabricStatement<M extends Model, R> extends CouchDBStatement<
  M,
  CouchDBAdapter<any, void, FabricContractContext>,
  R
> {
  constructor(
    adapter: CouchDBAdapter<any, void, FabricContractContext>,
    overrides?: Partial<AdapterFlags>
  ) {
    super(adapter);
    if (overrides) {
      this.overrides = overrides;
    }
  }

  protected override async executionPrefix(
    method: any,
    ...args: MaybeContextualArg<FabricContractContext>
  ) {
    const newArgs = args.filter(
      (arg) => arg !== undefined && arg !== null
    ) as MaybeContextualArg<FabricContractContext>;
    return super.executionPrefix(method, ...newArgs);
  }

  /**
   * @description Indicates aggregates are evaluated manually
   * @summary Fabric contracts do not expose CouchDB map/reduce views, so aggregate selectors are always computed manually by the adapter.
   * @return {boolean} Always true
   */
  protected override shouldUseManualAggregation(): boolean {
    return true;
  }

  /**
   * @description Builds manual aggregation metadata for the statement's aggregate selector
   * @summary Maps avg, countDistinct, count, max, min, sum and distinct selectors to the descriptor object consumed by the adapter's manual aggregation path. Uses empty `ddoc`/`view` descriptors because Fabric has no CouchDB views; countDistinct and distinct include the `countDistinct` flag.
   * @return {any} The aggregate descriptor, or undefined when no selector or no aggregate selector is set
   */
  protected override buildAggregateInfo(): any {
    if (!this.fromSelector) return undefined;
    const descriptor = () => ({
      ddoc: "",
      view: "",
      options: {},
    });
    const info = (
      kind: string,
      attribute?: string,
      countDistinct: boolean = false
    ) => ({
      kind,
      meta: {
        kind,
        attribute,
      },
      descriptor: descriptor(),
      ...(countDistinct ? { countDistinct: true } : {}),
    });

    if (this.avgSelector) {
      return {
        kind: "avg",
        attribute: String(this.avgSelector),
        sumDescriptor: descriptor(),
        countDescriptor: descriptor(),
      };
    }

    if (typeof this.countDistinctSelector !== "undefined") {
      const attribute =
        this.countDistinctSelector == null
          ? undefined
          : String(this.countDistinctSelector);
      return info("distinct", attribute, true);
    }

    if (typeof this.countSelector !== "undefined") {
      const attribute =
        this.countSelector == null
          ? undefined
          : String(this.countSelector);
      return info("count", attribute);
    }

    if (this.maxSelector) return info("max", String(this.maxSelector));
    if (this.minSelector) return info("min", String(this.minSelector));
    if (this.sumSelector) return info("sum", String(this.sumSelector));
    if (this.distinctSelector)
      return info("distinct", String(this.distinctSelector));

    return undefined;
  }

  protected override build(): MangoQuery {
    const log = this.log.for(this.build);
    this.manualAggregation = undefined;
    const aggregateInfo = this.buildAggregateInfo();
    if (aggregateInfo) {
      if (this.shouldUseManualAggregation()) {
        this.manualAggregation = aggregateInfo;
      } else {
        return this.createAggregateQuery(aggregateInfo);
      }
    }
    const selectors: MangoSelector = {};
    selectors[CouchDBKeys.TABLE] = {};
    selectors[CouchDBKeys.TABLE] = Model.tableName(this.fromSelector);
    const query: MangoQuery = { selector: selectors };
    if (this.selectSelector) query.fields = this.selectSelector as string[];

    if (this.whereCondition) {
      const condition: MangoSelector = this.parseCondition(
        Condition.and(
          this.whereCondition,
          Condition.attribute<M>(CouchDBKeys.TABLE as keyof M).eq(
            query.selector[CouchDBKeys.TABLE]
          )
        )
      ).selector;
      const selectorKeys = Object.keys(condition) as MangoOperator[];
      if (
        selectorKeys.length === 1 &&
        Object.values(CouchDBGroupOperator).indexOf(selectorKeys[0]) !== -1
      )
        switch (selectorKeys[0]) {
          case CouchDBGroupOperator.AND:
            condition[CouchDBGroupOperator.AND] = [
              ...Object.values(
                condition[CouchDBGroupOperator.AND] as MangoSelector
              ).reduce((accum: MangoSelector[], val: any) => {
                const keys = Object.keys(val);
                if (keys.length !== 1)
                  throw new Error(
                    "Too many keys in query selector. should be one"
                  );
                const k = keys[0];
                if (k === CouchDBGroupOperator.AND)
                  accum.push(...(val[k] as any[]));
                else accum.push(val);
                return accum;
              }, []),
            ];
            query.selector = condition;
            break;
          case CouchDBGroupOperator.OR: {
            const s: Record<any, any> = {};
            s[CouchDBGroupOperator.AND] = [
              condition,
              ...Object.entries(query.selector).map(([key, val]) => {
                const result: Record<any, any> = {};
                result[key] = val;
                return result;
              }),
            ];
            query.selector = s;
            break;
          }
          default:
            throw new Error("This should be impossible");
        }
      else {
        Object.entries(condition).forEach(([key, val]) => {
          if (query.selector[key])
            log.warn(
              `A ${key} query param is about to be overridden: ${query.selector[key]} by ${val}`
            );
          query.selector[key] = val;
        });
      }
    }

    if (this.orderBySelectors?.length) {
      query.sort = query.sort || [];
      query.selector = query.selector || ({} as MangoSelector);
      for (const [selectorKey, direction] of this.orderBySelectors) {
        const selector = selectorKey as string;
        const rec: Record<string, OrderDirection> = {};
        rec[selector] = direction as OrderDirection;
        (query.sort as Record<string, OrderDirection>[]).push(rec);
        if (!query.selector[selector]) {
          query.selector[selector] = {} as MangoSelector;
          (query.selector[selector] as MangoSelector)[CouchDBOperator.BIGGER] =
            null;
        }
      }
    }

    if (this.limitSelector) {
      query.limit = this.limitSelector;
    }

    if (this.offsetSelector) query.skip = this.offsetSelector;
    this.attachDefaultQueryIndex(query);
    log.debug(`built mango query ${JSON.stringify(query)}`);

    return query;
  }

  override async execute(
    ...args: MaybeContextualArg<FabricContractContext>
  ): Promise<R> {
    const { log, ctx, ctxArgs } = this.logCtx(args, this.execute);

    const msp = extractMspId(ctx.identity);

    const { privateCols, sharedCols } = Model.collectionsFor(this.fromSelector);
    const collections = [
      ...new Set(
        await Promise.all(
          [...privateCols, ...sharedCols].map((c) =>
            typeof c === "string" ? c : c(this.fromSelector, msp, ctx)
          )
        )
      ),
    ];

    applySegregationFlags(new this.fromSelector(), collections, ctx);
    await applyMirrorFlags(this.adapter, this.fromSelector, msp, ctx);

    try {
      if (this.prepared) return this.executePrepared(...(args as any));
      log.silly(`Building raw statement...`);
      const query = this.build();
      log.silly(`executing raw statement`);
      const results = (await this.raw<R>(
        query,
        true,
        ...(ctxArgs as ContextualArgs<FabricContractContext>)
      )) as unknown as R;
      if (this.hasAggregation()) {
        return results;
      }
      if (!this.selectSelector) {
        if (this.groupBySelectors?.length) {
          const grouped = this.revertGroupedResults(results, (r) =>
            this.processRecord(r, ctx)
          ) as R;
          return (await this.applyAfterHandlersToResult(grouped, ctx)) as R;
        }
        if (Array.isArray(results)) {
          const mapped = results.map((r) =>
            this.processRecord(r, ctx)
          ) as unknown as R;
          return (await this.applyAfterHandlersToResult(mapped, ctx)) as R;
        }
        const single = this.processRecord(results, ctx) as unknown as R;
        return (await this.applyAfterHandlersToResult(single, ctx)) as R;
      }
      return results;
    } catch (e: unknown) {
      throw new QueryError(e as Error);
    }
  }
}
