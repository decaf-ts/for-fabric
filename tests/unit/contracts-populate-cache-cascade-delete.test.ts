import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import * as coreApi from "@decaf-ts/core";
import { Model } from "@decaf-ts/decorator-validation";
import { NotFoundError } from "@decaf-ts/db-decorators";
import { Logging, LogLevel } from "@decaf-ts/logging";
import {
  Cascade,
  cacheModelForPopulate,
  getPopulateKey,
  populate,
  Repository,
} from "@decaf-ts/core";
import { ProductContract } from "../../src/contract/ProductContract";
import { Product } from "../../src/contract/models/Product";
import { Market } from "../../src/contract/models/Market";
import { generateGtin } from "../../src/contract/models/gtin";
import { FabricContractContext } from "../../src/contracts/ContractContext";
import { getIdentityMock, getMockCtx, getStubMock } from "./ContextMock";

const coreHasPopulateEviction =
  typeof (coreApi as Record<string, unknown>).evictModelForPopulate ===
  "function";
const describeEviction = coreHasPopulateEviction ? describe : describe.skip;
if (!coreHasPopulateEviction) {
  console.warn(
    "[for-fabric] populate-cache cascade-delete regression skipped: installed @decaf-ts/core has no evictModelForPopulate (requires >=0.40.1 with the cascade-delete eviction fix). Remove this guard once for-fabric pins the fixed core."
  );
}

Logging.setConfig({ level: LogLevel.error });
jest.setTimeout(30000);

const MARKETS_META = {
  class: Market,
  cascade: { update: Cascade.CASCADE, delete: Cascade.CASCADE },
  populate: true,
} as any;

function createLogStub() {
  const stub: Record<string, jest.Mock> = {
    info: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
    silly: jest.fn(),
    warn: jest.fn(),
    clear: jest.fn(),
  };
  stub.for = jest.fn().mockReturnValue(stub);
  stub.clear.mockReturnValue(stub);
  return stub;
}

function createFabricContractContext(stub: ReturnType<typeof getStubMock>) {
  const logger = createLogStub();
  const ctx = new FabricContractContext();
  ctx.accumulate({
    stub,
    identity: getIdentityMock(),
    clientIdentity: getIdentityMock(),
    logger,
    logging: {
      setLevel: (level: string) =>
        Logging.setConfig({ level: level as LogLevel }),
      getLogger: () => logger,
    },
    cacheForPopulate: {},
  } as any);
  return ctx;
}

interface DeleteAllProbe {
  calls: Array<{ keys: any[]; context: any }>;
  preDeleteCache: Record<string, any>[];
  restore: () => void;
}

function installDeleteAllProbe(
  marketRepo: Repository<Market>,
  fail: boolean
): DeleteAllProbe {
  const original = marketRepo.deleteAll;
  const calls: DeleteAllProbe["calls"] = [];
  const preDeleteCache: Record<string, any>[] = [];
  const spy = jest
    .spyOn(marketRepo, "deleteAll")
    .mockImplementation(function (this: any, keys: any[], ...args: any[]) {
      const context = args[args.length - 1];
      calls.push({ keys, context });
      preDeleteCache.push({
        ...((context?.getOrUndefined?.("cacheForPopulate") || {}) as Record<
          string,
          any
        >),
      });
      if (fail) {
        return Promise.reject(new Error("forced cascade delete failure"));
      }
      return original.call(this, keys, ...args);
    });
  return {
    calls,
    preDeleteCache,
    restore: () => spy.mockRestore(),
  };
}

function buildProduct(
  productCode: string,
  marketIds: string[],
  inventedName = "initial-name"
) {
  return new Product({
    productCode,
    inventedName,
    nameMedicinalProduct: "medicinal",
    markets: marketIds.map((marketId) => new Market({ productCode, marketId })),
  });
}

function preparePayload(
  transientSpy: jest.SpyInstance,
  model: Product
) {
  const segregated = Model.segregate(model);
  transientSpy.mockImplementation(() => segregated.transient || {});
  return segregated.model;
}

describeEviction("ProductContract cascade delete populate-cache regression", () => {
  let contract: ProductContract;
  let transientSpy: jest.SpyInstance;
  let stub: ReturnType<typeof getStubMock>;
  let baseCtx: ReturnType<typeof getMockCtx>;

  beforeEach(() => {
    contract = new ProductContract();
    stub = getStubMock();
    baseCtx = getMockCtx();
    Object.assign(baseCtx, { stub });
    transientSpy = jest.spyOn(contract as any, "getTransientData");
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function createProduct(productCode: string, marketIds: string[]) {
    const payload = preparePayload(
      transientSpy,
      buildProduct(productCode, marketIds)
    );
    await contract.create(baseCtx as any, payload.serialize());
    stub.commit();
  }

  async function loadProduct(productCode: string) {
    const key = stub.createCompositeKey("product", [productCode]);
    const state = await stub.getState(key);
    return new Product(JSON.parse(state.toString()));
  }

  async function marketExists(marketId: string) {
    const key = stub.createCompositeKey("market", [marketId]);
    try {
      await stub.getState(key);
      return true;
    } catch (e) {
      if (e instanceof NotFoundError) return false;
      throw e;
    }
  }

  async function seedAndUpdate(
    productCode: string,
    retainedId: string,
    removedId: string,
    fail: boolean
  ) {
    const loaded = await loadProduct(productCode);
    const retained = new Market({
      productCode,
      marketId: retainedId.split(":")[1],
      id: retainedId,
    });
    const removed = new Market({
      productCode,
      marketId: removedId.split(":")[1],
      id: removedId,
    });

    const updateCtx = createFabricContractContext(stub);
    await cacheModelForPopulate(
      updateCtx,
      loaded,
      "markets",
      retainedId,
      retained
    );
    await cacheModelForPopulate(
      updateCtx,
      loaded,
      "markets",
      removedId,
      removed
    );
    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );
    updateCtx.accumulate({
      cacheForPopulate: {
        ...(updateCtx.get("cacheForPopulate") || {}),
        [`${canonicalRemoved}:cache`]: removed,
      },
    } as any);

    const marketRepo = Repository.forModel(Market);
    const probe = installDeleteAllProbe(marketRepo, fail);

    const payload = preparePayload(
      transientSpy,
      new Product({ ...loaded, markets: [retained] })
    );
    let result: Product | undefined;
    let error: unknown;
    try {
      result = Model.deserialize(
        (await contract.update(updateCtx as any, payload.serialize())) as any
      ) as Product;
    } catch (e) {
      error = e;
    } finally {
      probe.restore();
    }
    return { result, error, updateCtx, probe };
  }

  it("1. cascade update removing one of two markets evicts the removed child so same-context populate cannot surface it", async () => {
    const productCode = generateGtin();
    const retainedId = `${productCode}:us`;
    const removedId = `${productCode}:eu`;
    await createProduct(productCode, ["us", "eu"]);
    expect(await marketExists(removedId)).toBe(true);

    const { result, error, probe } = await seedAndUpdate(
      productCode,
      retainedId,
      removedId,
      false
    );
    stub.commit();

    expect(error).toBeUndefined();
    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0].keys).toEqual([removedId]);

    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );
    const cascadeCtx = probe.calls[0].context;
    expect(probe.preDeleteCache[0]).toHaveProperty([canonicalRemoved]);
    expect(probe.preDeleteCache[0]).toHaveProperty([
      `${canonicalRemoved}:cache`,
    ]);

    const cache = cascadeCtx.get("cacheForPopulate") || {};
    expect(cache).toHaveProperty([
      getPopulateKey(Product.name, "markets", retainedId),
    ]);
    expect(cache).not.toHaveProperty([canonicalRemoved]);
    expect(cache).not.toHaveProperty([`${canonicalRemoved}:cache`]);

    expect(result!.markets).toHaveLength(1);
    expect((result!.markets[0] as Market).id).toBe(retainedId);

    const productRepo = Repository.forModel(Product);
    const marketRepo = Repository.forModel(Market);
    const readSpy = jest.spyOn(marketRepo, "read");

    const retainedTarget: any = new Product({ productCode });
    retainedTarget.markets = [retainedId];
    await populate.call(
      productRepo as any,
      cascadeCtx,
      MARKETS_META,
      "markets" as any,
      retainedTarget
    );
    expect((retainedTarget.markets[0] as Market).id).toBe(retainedId);
    expect(readSpy).not.toHaveBeenCalled();

    const removedTarget: any = new Product({ productCode });
    removedTarget.markets = [removedId];
    await expect(
      populate.call(
        productRepo as any,
        cascadeCtx,
        MARKETS_META,
        "markets" as any,
        removedTarget
      )
    ).rejects.toThrow(NotFoundError);

    expect(await marketExists(removedId)).toBe(false);
    expect(await marketExists(retainedId)).toBe(true);
  });

  it("2. retained market keeps its canonical populate cache entry and is served without a repository read", async () => {
    const productCode = generateGtin();
    const retainedId = `${productCode}:us`;
    const removedId = `${productCode}:eu`;
    await createProduct(productCode, ["us", "eu"]);

    const { error, probe } = await seedAndUpdate(
      productCode,
      retainedId,
      removedId,
      false
    );
    stub.commit();
    expect(error).toBeUndefined();

    const cascadeCtx = probe.calls[0].context;
    const canonicalRetained = getPopulateKey(
      Product.name,
      "markets",
      retainedId
    );
    const cache = cascadeCtx.get("cacheForPopulate") || {};
    expect(cache).toHaveProperty([canonicalRetained]);

    const productRepo = Repository.forModel(Product);
    const marketRepo = Repository.forModel(Market);
    const readSpy = jest.spyOn(marketRepo, "read");
    const target: any = new Product({ productCode });
    target.markets = [retainedId];
    await populate.call(
      productRepo as any,
      cascadeCtx,
      MARKETS_META,
      "markets" as any,
      target
    );

    expect((target.markets[0] as Market).id).toBe(retainedId);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("3. a failed cascade delete throws and leaves the seeded populate cache entry intact", async () => {
    const productCode = generateGtin();
    const retainedId = `${productCode}:us`;
    const removedId = `${productCode}:eu`;
    await createProduct(productCode, ["us", "eu"]);

    const { error, probe } = await seedAndUpdate(
      productCode,
      retainedId,
      removedId,
      true
    );

    expect(error).toBeDefined();
    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0].keys).toEqual([removedId]);

    const cascadeCtx = probe.calls[0].context;
    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );
    expect(probe.preDeleteCache[0]).toHaveProperty([canonicalRemoved]);
    expect(probe.preDeleteCache[0]).toHaveProperty([
      `${canonicalRemoved}:cache`,
    ]);
    const cache = cascadeCtx.get("cacheForPopulate") || {};
    expect(cache).toHaveProperty([canonicalRemoved]);
    expect(cache).toHaveProperty([`${canonicalRemoved}:cache`]);

    expect(await marketExists(removedId)).toBe(true);
  });

  async function seedParentCache(
    ctx: FabricContractContext,
    product: Product,
    retainedId: string,
    removedId: string
  ) {
    const retained = new Market({
      productCode: product.productCode,
      marketId: retainedId.split(":")[1],
      id: retainedId,
    });
    const removed = new Market({
      productCode: product.productCode,
      marketId: removedId.split(":")[1],
      id: removedId,
    });
    await cacheModelForPopulate(ctx, product, "markets", retainedId, retained);
    await cacheModelForPopulate(ctx, product, "markets", removedId, removed);
    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );
    ctx.accumulate({
      cacheForPopulate: {
        ...(ctx.get("cacheForPopulate") || {}),
        [`${canonicalRemoved}:cache`]: removed,
        [`${getPopulateKey(Product.name, "markets", retainedId)}:cache`]:
          retained,
      },
    } as any);
  }

  async function runParentDelete(
    kind: "delete" | "deleteAll",
    productCode: string
  ) {
    const retainedId = `${productCode}:us`;
    const removedId = `${productCode}:eu`;
    await createProduct(productCode, ["us", "eu"]);
    const loaded = await loadProduct(productCode);

    const deleteCtx = createFabricContractContext(stub);
    await seedParentCache(deleteCtx, loaded, retainedId, removedId);
    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );
    expect(deleteCtx.get("cacheForPopulate")).toHaveProperty([canonicalRemoved]);

    const marketRepo = Repository.forModel(Market);
    const probe = installDeleteAllProbe(marketRepo, false);
    try {
      if (kind === "delete") {
        await contract.delete(deleteCtx as any, productCode);
      } else {
        await contract.deleteAll(
          deleteCtx as any,
          JSON.stringify([productCode])
        );
      }
    } finally {
      probe.restore();
    }
    stub.commit();
    return { probe, retainedId, removedId, canonicalRemoved };
  }

  it("4. contract.delete cascade delegation removes the product's markets and evicts their populate cache entries", async () => {
    const productCode = generateGtin();
    const { probe, retainedId, removedId, canonicalRemoved } =
      await runParentDelete("delete", productCode);

    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0].keys.sort()).toEqual([removedId, retainedId].sort());
    expect(probe.preDeleteCache[0]).toHaveProperty([canonicalRemoved]);

    const cache = probe.calls[0].context.get("cacheForPopulate") || {};
    for (const id of [retainedId, removedId]) {
      const canonical = getPopulateKey(Product.name, "markets", id);
      expect(cache).not.toHaveProperty([canonical]);
      expect(cache).not.toHaveProperty([`${canonical}:cache`]);
    }

    expect(await marketExists(retainedId)).toBe(false);
    expect(await marketExists(removedId)).toBe(false);
  });

  it("5. contract.deleteAll cascade delegation removes the product's markets and evicts their populate cache entries", async () => {
    const productCode = generateGtin();
    const { probe, retainedId, removedId, canonicalRemoved } =
      await runParentDelete("deleteAll", productCode);

    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0].keys.sort()).toEqual([removedId, retainedId].sort());
    expect(probe.preDeleteCache[0]).toHaveProperty([canonicalRemoved]);

    const cache = probe.calls[0].context.get("cacheForPopulate") || {};
    for (const id of [retainedId, removedId]) {
      const canonical = getPopulateKey(Product.name, "markets", id);
      expect(cache).not.toHaveProperty([canonical]);
      expect(cache).not.toHaveProperty([`${canonical}:cache`]);
    }

    expect(await marketExists(retainedId)).toBe(false);
    expect(await marketExists(removedId)).toBe(false);
  });
});
