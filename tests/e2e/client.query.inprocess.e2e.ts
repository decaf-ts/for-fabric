import { it } from "@decaf-ts/for-testing";
import { Model, model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import {
  Adapter,
  BaseModel,
  Condition,
  index,
  OrderDirection,
  pk,
  PersistenceKeys,
  PreparedStatementKeys,
  table,
  view,
} from "@decaf-ts/core";
import {
  CouchDBKeys,
  count,
  distinct,
  groupBy,
  max,
  min,
  sum,
} from "@decaf-ts/for-couchdb";
import { OperationKeys } from "@decaf-ts/db-decorators";
import { ValidationError } from "@decaf-ts/db-decorators";
import {
  FabricClientAdapter,
  FabricClientRepository,
} from "../../src/client";
import { FabricClientStatement } from "../../src/client/FabricClientStatement";
import { FabricClientPaginator } from "../../src/client/FabricClientPaginator";
import { FabricFlavour } from "../../src/shared/constants";
import { OtherProduct } from "../../src/contract/models/OtherProduct";
import { Address } from "../../src/contract/Address";
import { Product } from "../../src/contract/models/Product";
import { peerConfigFor } from "./fabric.helpers";

jest.setTimeout(60000);

@uses(FabricFlavour)
@table("inproc_view_model")
@model()
class InprocViewModel extends BaseModel {
  @pk({ type: String })
  id!: string;

  @required()
  @view({ name: "by_status", ddoc: "inproc_view_ddoc" })
  @count({ name: "count_status", ddoc: "inproc_agg_ddoc" })
  @sum({ name: "sum_value", ddoc: "inproc_sum_ddoc" })
  @max({ name: "max_value", ddoc: "inproc_max_ddoc" })
  @min({ name: "min_value", ddoc: "inproc_min_ddoc" })
  @distinct({ name: "distinct_status", ddoc: "inproc_distinct_ddoc" })
  @groupBy({ name: "group_status", ddoc: "inproc_group_ddoc" })
  @index([OrderDirection.ASC, OrderDirection.DSC])
  status!: string;

  @required()
  value!: number;

  constructor(arg?: ModelArg<InprocViewModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table()
@model()
class InprocNoteModel extends BaseModel {
  @pk()
  id!: string;

  @required()
  @index([OrderDirection.ASC, OrderDirection.DSC])
  name!: string;

  constructor(arg?: ModelArg<InprocNoteModel>) {
    super(arg);
  }
}

describe("for-fabric E2E (in-process): query statement building and repository wrappers", () => {
  let adapter: FabricClientAdapter;
  let evaluateSpy: jest.SpyInstance;
  let rawSpy: jest.SpyInstance;
  let viewSpy: jest.SpyInstance;

  const recordFor = (clazz: any, extra: Record<string, any> = {}) => {
    const tableName = Model.tableName(clazz);
    if (clazz === Address) {
      return { [CouchDBKeys.TABLE]: tableName, _id: "address__1", id: 1, ...extra };
    }
    if (clazz === InprocNoteModel) {
      return {
        [CouchDBKeys.TABLE]: tableName,
        _id: "inproc_note_model__n-1",
        id: "n-1",
        name: "note",
        ...extra,
      };
    }
    if (clazz === OtherProduct) {
      return {
        [CouchDBKeys.TABLE]: tableName,
        productCode: "00000000000000",
        inventedName: "x",
        nameMedicinalProduct: "y",
        ...extra,
      };
    }
    return { [CouchDBKeys.TABLE]: tableName, ...extra };
  };

  const pageFor = (clazz: any) => ({
    current: 1,
    total: 2,
    count: 2,
    bookmark: "bm-1",
    data: [recordFor(clazz), recordFor(clazz, { id: 2, productCode: "11111111111111" })],
  });

  beforeAll(() => {
    adapter = new FabricClientAdapter(
      peerConfigFor("orgb"),
      `inproc-query-${Date.now()}`
    );
    Adapter.setCurrent(adapter.alias);

    evaluateSpy = jest
      .spyOn(adapter, "evaluateTransaction")
      .mockImplementation(async (_ctx: any, api: string, args: any[], _t: any, _e: any, clazz: any) => {
        if (api === "healthcheck") {
          return Buffer.from(JSON.stringify({ healthcheck: true, version: "1" }));
        }
        if (api === PersistenceKeys.STATEMENT) {
          const name = String(args?.[0] || "");
          const key = name.toLowerCase();
          if (key.includes("countof")) {
            return Buffer.from(JSON.stringify(2));
          }
          if (key.includes("maxof") || key.includes("minof") || key.includes("avgof") || key.includes("sumof")) {
            return Buffer.from(JSON.stringify(5));
          }
          if (key.includes("distinctof")) {
            return Buffer.from(JSON.stringify(["a", "b"]));
          }
          if (key.includes("groupof")) {
            return Buffer.from(JSON.stringify({ g: [recordFor(clazz)] }));
          }
          if (key.includes("paginateby") || key.includes("page")) {
            return Buffer.from(JSON.stringify(pageFor(clazz)));
          }
          if (key.includes("findoneby")) {
            return Buffer.from(JSON.stringify(recordFor(clazz)));
          }
          return Buffer.from(JSON.stringify([recordFor(clazz)]));
        }
        if (api === "raw") {
          return Buffer.from(JSON.stringify([recordFor(clazz || OtherProduct)]));
        }
        return Buffer.from(JSON.stringify(recordFor(clazz || OtherProduct)));
      });

    rawSpy = jest
      .spyOn(adapter, "raw")
      .mockImplementation(async (_q: any, _d: any, clazz: any) => [
        recordFor(clazz),
      ]);

    viewSpy = jest
      .spyOn(adapter, "view")
      .mockResolvedValue({
        rows: [{ key: "status-a", value: 3 }],
      } as any);
  });

  afterAll(async () => {
    await adapter?.shutdown?.();
  });

  afterEach(() => {
    evaluateSpy.mockClear();
    rawSpy.mockClear();
    viewSpy.mockClear();
  });

  const repoFor = <M extends Model>(clazz: any) =>
    new FabricClientRepository<M>(adapter, clazz, true);

  it("executes repository CRUD wrappers and statement/prepared APIs in-process", async () => {
    const repo = repoFor<OtherProduct>(OtherProduct);

    // CRUD wrappers with adapter I/O stubbed
    const createSpy = jest
      .spyOn(adapter, "create")
      .mockResolvedValue(recordFor(OtherProduct) as any);
    const updateSpy = jest
      .spyOn(adapter, "update")
      .mockResolvedValue(recordFor(OtherProduct) as any);
    const deleteSpy = jest
      .spyOn(adapter, "delete")
      .mockResolvedValue(recordFor(OtherProduct) as any);
    const createAllSpy = jest
      .spyOn(adapter, "createAll")
      .mockResolvedValue([recordFor(OtherProduct)] as any);
    const updateAllSpy = jest
      .spyOn(adapter, "updateAll")
      .mockResolvedValue([recordFor(OtherProduct)] as any);
    const deleteAllSpy = jest
      .spyOn(adapter, "deleteAll")
      .mockResolvedValue([recordFor(OtherProduct)] as any);
    const readAllSpy = jest
      .spyOn(adapter, "readAll")
      .mockResolvedValue([recordFor(OtherProduct)] as any);
    const readSpy = jest
      .spyOn(adapter, "read")
      .mockResolvedValue(recordFor(OtherProduct) as any);

    const model = new OtherProduct({
      productCode: "00000000000000",
      inventedName: "inproc",
      nameMedicinalProduct: "inproc",
    });

    await repo.create(model);
    await repo.update(model);
    await repo.read("00000000000000");
    await repo.delete("00000000000000");
    await repo.createAll([model]);
    await repo.readAll(["00000000000000"]);
    await repo.updateAll([model]);
    await repo.deleteAll(["00000000000000"]);
    expect(repo.createAll([])).resolves.toEqual([]);
    expect(createSpy).toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalled();
    expect(deleteSpy).toHaveBeenCalled();
    expect(readSpy).toHaveBeenCalled();
    expect(createAllSpy).toHaveBeenCalled();
    expect(readAllSpy).toHaveBeenCalled();
    expect(updateAllSpy).toHaveBeenCalled();
    expect(deleteAllSpy).toHaveBeenCalled();

    // validation branch in createAll
    const validatingRepo = repoFor<OtherProduct>(OtherProduct);
    (validatingRepo as any)._overrides.ignoreValidation = false;
    await expect(
      validatingRepo.createAll([
        new OtherProduct({
          productCode: "",
          inventedName: "",
          nameMedicinalProduct: "",
        }),
      ])
    ).rejects.toThrow(ValidationError);

    // prepare/legacy mirror flag branch
    repo.create(
      new OtherProduct({
        productCode: "22222222222222",
        inventedName: "mirror",
        nameMedicinalProduct: "mirror",
      })
    );

    // Statement-backed repository APIs
    await repo.select().execute();
    await repo.select().where(Condition.attribute<OtherProduct>("inventedName").eq("x")).orderBy("inventedName", OrderDirection.ASC).limit(2).offset(1).execute();
    await repo.select(["inventedName"]).where(Condition.attribute<OtherProduct>("nameMedicinalProduct").eq("y")).execute();
    await repo.findBy("inventedName", "x");
    await repo.findOneBy("inventedName", "x");
    await repo.listBy("inventedName", OrderDirection.ASC);
    await repo.paginateBy("inventedName", OrderDirection.ASC, { offset: 1, limit: 2 });
    await repo.find("x", OrderDirection.ASC);
    await repo.page("x", OrderDirection.ASC, { offset: 1, limit: 2 });
    await repo.statement("findBy", "inventedName", "x");
    await repo.countOf();
    await repo.maxOf("counter");
    await repo.minOf("counter");
    await repo.avgOf("counter");
    await repo.sumOf("counter");
    await repo.distinctOf("inventedName");
    await repo.groupOf("inventedName");
    const ctx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    const health = await repo.healthcheck(ctx);
    expect(health).toBeDefined();

    // raw statement paginator access path
    const paginator = new FabricClientPaginator<OtherProduct>(
      adapter,
      {} as any,
      2,
      OtherProduct
    );
    expect(() => (paginator as any).prepare({})).toThrow();
    expect(FabricClientPaginator.isSerializedPage({ data: [] })).toBeTruthy();
    expect(FabricClientPaginator.isSerializedPage(null)).toBeFalsy();
  });

  it("executes afterRead handlers in repository.statement for all result shapes", async () => {
    const repo = repoFor<OtherProduct>(OtherProduct);
    const ctx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    ctx.accumulate({ afterQueryHandlers: true } as any);
    // array, model, page and raw scalar branches
    await repo.statement("findBy", "inventedName", "x", ctx);
    await repo.statement("findOneBy", "inventedName", "x", ctx);
    await repo.statement("paginateBy", "inventedName", OrderDirection.ASC, { limit: 1, offset: 1 }, ctx);
    await repo.statement("countOf", ctx);
  });

  it("builds raw Mango queries for all condition operators and aggregates", async () => {
    const stmt = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);

    const conditions: Condition<any>[] = [
      Condition.attribute<OtherProduct>("inventedName").eq("x"),
      Condition.attribute<OtherProduct>("inventedName").dif("x"),
      Condition.attribute<OtherProduct>("inventedName").regexp("^a"),
      Condition.attribute<OtherProduct>("counter").gt(1),
      Condition.attribute<OtherProduct>("counter").gte(1),
      Condition.attribute<OtherProduct>("counter").lt(5),
      Condition.attribute<OtherProduct>("counter").lte(5),
      Condition.attribute<OtherProduct>("inventedName").startsWith("pre"),
      Condition.attribute<OtherProduct>("inventedName").endsWith("suf"),
      Condition.attribute<OtherProduct>("counter").between(1, 5),
      Condition.attribute<OtherProduct>("inventedName").eq("a").and(
        Condition.attribute<OtherProduct>("nameMedicinalProduct").eq("b")
      ),
      Condition.attribute<OtherProduct>("inventedName").eq("a").or(
        Condition.attribute<OtherProduct>("nameMedicinalProduct").eq("b")
      ),
      Condition.attribute<OtherProduct>("inventedName").eq("a").not("b"),
      Condition.attribute<OtherProduct>("internalMaterialCode").exists(true),
    ];

    for (const condition of conditions) {
      const built = (stmt as any).parseCondition(condition);
      expect(built).toBeDefined();
    }

    // parseCondition error branches
    expect(() =>
      (stmt as any).parseCondition({
        attr1: 123,
        operator: "startsWith",
        comparison: "a",
      })
    ).toThrow();
    expect(() =>
      (stmt as any).parseCondition({
        attr1: "name",
        operator: "startsWith",
        comparison: 123,
      })
    ).toThrow();
    expect(() =>
      (stmt as any).parseCondition({
        attr1: 123,
        operator: "endsWith",
        comparison: "a",
      })
    ).toThrow();
    expect(() =>
      (stmt as any).parseCondition({
        attr1: "name",
        operator: "endsWith",
        comparison: 123,
      })
    ).toThrow();
    expect(() =>
      (stmt as any).parseCondition({
        attr1: "name",
        operator: "between",
        comparison: [1],
      })
    ).toThrow();

    // build with AND / OR group conditions, ordering and offset
    const groupStmt = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);
    groupStmt
      .from(OtherProduct)
      .where(
        Condition.attribute<OtherProduct>("inventedName").eq("a").and(
          Condition.attribute<OtherProduct>("nameMedicinalProduct").eq("b")
        )
      )
      .orderBy("inventedName", OrderDirection.DSC)
      .limit(3)
      .offset(2);
    const builtAnd = (groupStmt as any).build();
    expect(builtAnd.selector).toBeDefined();
    expect(builtAnd.limit).toBe(3);
    expect(builtAnd.skip).toBe(2);

    const orStmt = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);
    orStmt
      .from(OtherProduct)
      .where(
        Condition.attribute<OtherProduct>("inventedName").eq("a").or(
          Condition.attribute<OtherProduct>("nameMedicinalProduct").eq("b")
        )
      );
    expect((orStmt as any).build().selector).toBeDefined();

    // simple where plus orderBy adds missing sort field to selector
    const simpleStmt = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);
    simpleStmt
      .from(OtherProduct)
      .where(Condition.attribute<OtherProduct>("inventedName").eq("a"))
      .orderBy("nameMedicinalProduct", OrderDirection.ASC);
    expect((simpleStmt as any).build().sort).toBeDefined();

    // complex execute -> raw path with processRecord composite id parsing
    const ctx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    const noteStmt = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);
    const results = await noteStmt
      .from(InprocNoteModel)
      .where(Condition.attribute<InprocNoteModel>("name").eq("note"))
      .execute(ctx);
    expect(Array.isArray(results)).toBe(true);
    expect(rawSpy).toHaveBeenCalled();

    // raw with selectSelector returns results untouched
    const selectStmt = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);
    selectStmt.from(OtherProduct).select(["inventedName"]);
    const rawRes = await selectStmt.raw({ selector: {} } as any, ctx);
    expect(Array.isArray(rawRes)).toBe(true);

    // raw with afterQueryHandlers on no select
    const rawCtx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    rawCtx.accumulate({ afterQueryHandlers: true } as any);
    const noSelect = new FabricClientStatement<any, any>(adapter, {
      allowRawStatements: true,
      forcePrepareSimpleQueries: false,
      forcePrepareComplexQueries: false,
    } as any);
    noSelect.from(OtherProduct);
    await noSelect.raw({ selector: {} } as any, rawCtx);

    // paginator raw page interface throws Unsupported by design
    const pag = new FabricClientPaginator<OtherProduct>(adapter, {} as any, 1, OtherProduct);
    await expect(pag.page(1, ctx)).rejects.toThrow();
  });

  it("covers aggregate view query building and view response processing", async () => {
    const mkStmt = () =>
      new FabricClientStatement<any, any>(adapter, {
        allowRawStatements: true,
        forcePrepareSimpleQueries: false,
        forcePrepareComplexQueries: false,
      } as any);

    const ctx = await adapter.context(OperationKeys.READ, {}, InprocViewModel);

    // orderBy group error branches handled by core Statement
    const groupStmt = mkStmt();
    groupStmt.from(InprocViewModel).groupBy("status");
    expect(() => groupStmt.orderBy("status", OrderDirection.ASC)).not.toThrow();
    expect(() => groupStmt.from(InprocViewModel).orderBy("status", OrderDirection.ASC).groupBy("status")).toThrow();

    viewSpy.mockResolvedValue({
      rows: [
        { key: "a", value: 10 },
        { key: "b", value: 20 },
      ],
    } as any);

    const countStmt = mkStmt();
    countStmt.from(InprocViewModel).count();
    const countQuery = (countStmt as any).build();
    expect(countQuery.aggregate).toBe(true);
    const countResult = await countStmt.raw(countQuery as any, ctx);
    expect(countResult).toBeDefined();

    const distinctStmt = mkStmt();
    distinctStmt.from(InprocViewModel).distinct("status");
    const distinctQuery = (distinctStmt as any).build();
    const distinctResult = await distinctStmt.raw(distinctQuery as any, ctx);
    expect(distinctResult).toBeDefined();

    const avgStmt = mkStmt();
    avgStmt.from(InprocViewModel).avg("status");
    const avgQuery = (avgStmt as any).build();
    const avgResult = await avgStmt.raw(avgQuery as any, ctx);
    expect(avgResult).toBeDefined();

    const sumStmt = mkStmt();
    sumStmt.from(InprocViewModel).sum("status");
    await sumStmt.raw((sumStmt as any).build() as any, ctx);

    const maxStmt = mkStmt();
    maxStmt.from(InprocViewModel).max("status");
    await maxStmt.raw((maxStmt as any).build() as any, ctx);

    const minStmt = mkStmt();
    minStmt.from(InprocViewModel).min("status");
    await minStmt.raw((minStmt as any).build() as any, ctx);

    // aggregate on model without view metadata throws
    const bogus = mkStmt();
    bogus.from(OtherProduct).count();
    expect(() => (bogus as any).build()).toThrow();

    // direct response-processing branches
    const processor = countStmt as any;
    expect(
      processor.processViewResponse(
        { kind: "count", meta: {}, descriptor: {}, countDistinct: true },
        { rows: [{ key: "a" }, { key: "b" }] }
      )
    ).toBe(2);
    expect(
      processor.processViewResponse(
        { kind: "count", meta: {}, descriptor: {} },
        { rows: [] }
      )
    ).toBe(0);
    expect(
      processor.processViewResponse(
        { kind: "max", meta: {}, descriptor: {} },
        { rows: [] }
      )
    ).toBeNull();
    expect(
      processor.processViewResponse(
        { kind: "groupBy", meta: { returnDocs: false }, descriptor: {} },
        { rows: [{ key: "a" }] }
      )
    ).toEqual(["a"]);
    expect(
      processor.processViewResponse(
        { kind: "count", meta: { returnDocs: true }, descriptor: {} },
        { rows: [{ value: { doc: true } }] }
      )
    ).toEqual([{ doc: true }]);
    expect(() =>
      processor.processViewResponse(
        { kind: "avg", meta: {}, descriptor: {} },
        { rows: [] }
      )
    ).toThrow();

    // handleAverage with zero count
    jest
      .spyOn(adapter, "view")
      .mockResolvedValueOnce({ rows: [{ value: 10 }] } as any)
      .mockResolvedValueOnce({ rows: [{ value: 0 }] } as any);
    const avgZero = await processor.handleAverage(
      {
        kind: "avg",
        attribute: "value",
        sumDescriptor: { ddoc: "d", view: "v", options: {} },
        countDescriptor: { ddoc: "d", view: "c", options: {} },
      },
      ctx
    );
    expect(avgZero).toBe(0);

    await expect(
      processor.handleAverage({ kind: "count" }, ctx)
    ).rejects.toThrow();
  });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _unused = [Product, PreparedStatementKeys];
