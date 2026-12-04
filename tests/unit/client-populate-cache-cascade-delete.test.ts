import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import * as coreApi from "@decaf-ts/core";
import "@decaf-ts/core";
import "@decaf-ts/db-decorators";
import { Model } from "@decaf-ts/decorator-validation";
import {
  BulkCrudOperationKeys,
  NotFoundError,
} from "@decaf-ts/db-decorators";
import { Logging, LogLevel } from "@decaf-ts/logging";
import {
  Cascade,
  cacheModelForPopulate,
  cascadeDelete,
  Context,
  getPopulateKey,
  populate,
  Repository,
} from "@decaf-ts/core";
import { FabricClientAdapter } from "../../src/client/FabricClientAdapter";
import { FabricClientContext } from "../../src/client/FabricClientContext";
import { FabricClientRepository } from "../../src/client/FabricClientRepository";
import { Product } from "../../src/contract/models/Product";
import { Market } from "../../src/contract/models/Market";
import type { PeerConfig } from "../../src/shared/types";

const coreHasPopulateEviction =
  typeof (coreApi as Record<string, unknown>).evictModelForPopulate ===
  "function";
const describeEviction = coreHasPopulateEviction ? describe : describe.skip;
if (!coreHasPopulateEviction) {
  console.warn(
    "[for-fabric] populate-cache cascade-delete regression skipped: installed @decaf-ts/core has no evictModelForPopulate (requires >=0.40.1 with the cascade-delete eviction fix). Remove this guard once for-fabric pins the fixed core."
  );
}

jest.mock("@hyperledger/fabric-gateway", () => ({
  connect: jest.fn(),
}));

jest.mock("@grpc/grpc-js", () => {
  const Client = jest.fn().mockImplementation(function Client(endpoint) {
    this.endpoint = endpoint;
    this.close = jest.fn();
  });
  return {
    Client,
    loadPackageDefinition: jest.fn(() => ({})),
    credentials: {
      createSsl: jest.fn(() => "tls"),
    },
  };
});

jest.mock("fabric-network", () => {
  const Gateway = jest.fn().mockImplementation(() => ({
    connect: jest.fn(),
    getNetwork: jest.fn(),
    disconnect: jest.fn(),
  }));
  return {
    Gateway,
    Wallets: {
      newInMemoryWallet: jest.fn().mockResolvedValue({ put: jest.fn() }),
    },
  };
});

Logging.setConfig({ level: LogLevel.error });
jest.setTimeout(30000);

const MARKETS_META = {
  class: Market,
  cascade: { update: Cascade.CASCADE, delete: Cascade.CASCADE },
  populate: true,
} as any;

const mockKeyPem =
  "-----BEGIN PRIVATE KEY-----\nMIICeAIBADANBgkqhkiG9w0BAQEFAASCAmIwggJeAgEAAoGBAMock\n-----END PRIVATE KEY-----";
const mockCertPem =
  "-----BEGIN CERTIFICATE-----\nMIIC0jCCAbqgAwIBAgIJAJEd\n-----END CERTIFICATE-----";

const config: PeerConfig = {
  cryptoPath: "/tmp",
  keyCertOrDirectoryPath: mockKeyPem,
  certCertOrDirectoryPath: mockCertPem,
  tlsCert: mockCertPem,
  allowGatewayOverride: false,
  mspMap: {},
  peerEndpoint: "localhost:7051",
  peerHostAlias: "peer0.org1.example.com",
  chaincodeName: "product",
  mspId: "Org1MSP",
  channel: "mychannel",
};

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

function newAdapter() {
  const adapter = new FabricClientAdapter(
    Object.assign({}, config),
    `cascade-client-${Math.random().toString(36).slice(2)}`
  );
  const log = createLogStub();
  Object.defineProperty(adapter, "log", {
    get: () => log,
    configurable: true,
  });
  return adapter;
}

function createContext() {
  const ctx = new FabricClientContext();
  const logger = createLogStub();
  ctx.accumulate({ logger, cacheForPopulate: {} } as any);
  return ctx;
}

function encode(records: any[]) {
  return new TextEncoder().encode(
    JSON.stringify(records.map((r) => JSON.stringify(r)))
  );
}

describeEviction("FabricClientAdapter cascade delete populate-cache regression", () => {
  let adapter: FabricClientAdapter;
  let parentRepo: FabricClientRepository<Product>;
  let ledger: Map<string, Market>;
  let submitSpy: jest.SpyInstance;

  const productCode = "0123456789012";
  const retainedId = `${productCode}:us`;
  const removedId = `${productCode}:eu`;

  function installSubmit(behavior: "delete" | "reject") {
    submitSpy = jest
      .spyOn(adapter as any, "submitTransaction")
      .mockImplementation(async (_ctx: any, operation: string, args: any[]) => {
        if (operation !== BulkCrudOperationKeys.DELETE_ALL) {
          throw new Error(`Unexpected operation ${operation}`);
        }
        if (behavior === "reject") {
          throw new Error("forced submitTransaction failure");
        }
        const ids = JSON.parse(args[0]) as string[];
        const deleted = ids.map((id) => {
          const record = ledger.get(id);
          if (!record) throw new NotFoundError(`Missing market ${id}`);
          ledger.delete(id);
          return record;
        });
        return encode(deleted);
      });
  }

  beforeEach(() => {
    adapter = newAdapter();
    parentRepo = new FabricClientRepository(adapter, Product);
    ledger = new Map<string, Market>();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function seedLedger() {
    const retained = new Market({
      productCode,
      marketId: "us",
      id: retainedId,
    });
    const removed = new Market({
      productCode,
      marketId: "eu",
      id: removedId,
    });
    ledger.set(retainedId, retained);
    ledger.set(removedId, removed);
    return { retained, removed };
  }

  async function seedCache(
    ctx: Context<any>,
    retained: Market,
    removed: Market
  ) {
    const parent = new Product({ productCode });
    await cacheModelForPopulate(
      ctx,
      parent,
      "markets",
      retainedId,
      retained
    );
    await cacheModelForPopulate(
      ctx,
      parent,
      "markets",
      removedId,
      removed
    );
    ctx.accumulate({
      cacheForPopulate: {
        ...(ctx.get("cacheForPopulate") || {}),
        [`${getPopulateKey(Product.name, "markets", removedId)}:cache`]:
          removed,
      },
    } as any);
  }

  function models() {
    const oldModel = new Product({
      productCode,
      markets: [retainedId, removedId],
    });
    const updatedModel = new Product({
      productCode,
      markets: [retainedId],
    });
    return { oldModel, updatedModel };
  }

  it("1. cascade update delegates to FabricClientAdapter.deleteAll and evicts the removed market from the same-context populate cache", async () => {
    const { retained, removed } = seedLedger();
    const ctx = createContext();
    await seedCache(ctx, retained, removed);
    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );
    expect(ctx.get("cacheForPopulate")).toHaveProperty([canonicalRemoved]);
    expect(ctx.get("cacheForPopulate")).toHaveProperty([
      `${canonicalRemoved}:cache`,
    ]);

    installSubmit("delete");
    const deleteAllSpy = jest.spyOn(adapter, "deleteAll");
    const { oldModel, updatedModel } = models();

    await cascadeDelete.call(
      parentRepo as any,
      ctx,
      MARKETS_META,
      "markets" as any,
      updatedModel,
      oldModel
    );

    expect(deleteAllSpy).toHaveBeenCalledTimes(1);
    expect(deleteAllSpy.mock.calls[0][0]).toBe(Market);
    expect(deleteAllSpy.mock.calls[0][1]).toEqual([removedId]);
    expect(submitSpy).toHaveBeenCalledWith(
      expect.anything(),
      BulkCrudOperationKeys.DELETE_ALL,
      [JSON.stringify([removedId])],
      undefined,
      undefined,
      Market
    );

    const cache = ctx.get("cacheForPopulate") || {};
    expect(cache).toHaveProperty([
      getPopulateKey(Product.name, "markets", retainedId),
    ]);
    expect(cache).not.toHaveProperty([canonicalRemoved]);
    expect(cache).not.toHaveProperty([`${canonicalRemoved}:cache`]);
    expect(ledger.has(removedId)).toBe(false);
    expect(ledger.has(retainedId)).toBe(true);

    const marketRepo = Repository.forModel(
      Market,
      adapter.alias
    ) as Repository<Market>;
    const readSpy = jest
      .spyOn(marketRepo, "read")
      .mockImplementation(async (id: any) => {
        if (!ledger.has(String(id)))
          throw new NotFoundError(`Missing market ${id}`);
        return ledger.get(String(id)) as Market;
      });

    const retainedTarget: any = new Product({ productCode });
    retainedTarget.markets = [retainedId];
    await populate.call(
      parentRepo as any,
      ctx,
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
        parentRepo as any,
        ctx,
        MARKETS_META,
        "markets" as any,
        removedTarget
      )
    ).rejects.toThrow(NotFoundError);
  });

  it("2. retained market keeps its canonical cache entry and is served without a repository read", async () => {
    const { retained, removed } = seedLedger();
    const ctx = createContext();
    await seedCache(ctx, retained, removed);

    installSubmit("delete");
    const { oldModel, updatedModel } = models();
    await cascadeDelete.call(
      parentRepo as any,
      ctx,
      MARKETS_META,
      "markets" as any,
      updatedModel,
      oldModel
    );

    const canonicalRetained = getPopulateKey(
      Product.name,
      "markets",
      retainedId
    );
    expect(ctx.get("cacheForPopulate")).toHaveProperty([canonicalRetained]);

    const marketRepo = Repository.forModel(
      Market,
      adapter.alias
    ) as Repository<Market>;
    const readSpy = jest.spyOn(marketRepo, "read");
    const target: any = new Product({ productCode });
    target.markets = [retainedId];
    await populate.call(
      parentRepo as any,
      ctx,
      MARKETS_META,
      "markets" as any,
      target
    );

    expect((target.markets[0] as Market).id).toBe(retainedId);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("3. a failed FabricClientAdapter.deleteAll throws and leaves the populate cache intact", async () => {
    const { retained, removed } = seedLedger();
    const ctx = createContext();
    await seedCache(ctx, retained, removed);
    const canonicalRemoved = getPopulateKey(
      Product.name,
      "markets",
      removedId
    );

    installSubmit("reject");
    const deleteAllSpy = jest.spyOn(adapter, "deleteAll");
    const { oldModel, updatedModel } = models();

    await expect(
      cascadeDelete.call(
        parentRepo as any,
        ctx,
        MARKETS_META,
        "markets" as any,
        updatedModel,
        oldModel
      )
    ).rejects.toThrow();

    expect(deleteAllSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy).toHaveBeenCalled();
    const cache = ctx.get("cacheForPopulate") || {};
    expect(cache).toHaveProperty([canonicalRemoved]);
    expect(cache).toHaveProperty([`${canonicalRemoved}:cache`]);
    expect(ledger.has(removedId)).toBe(true);
  });
});
