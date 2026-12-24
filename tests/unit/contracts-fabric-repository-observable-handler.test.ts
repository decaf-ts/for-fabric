import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/shared/overrides";

import { BaseModel, column, pk, table } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { model, ModelArg } from "@decaf-ts/decorator-validation";
import { BulkCrudOperationKeys, OperationKeys } from "@decaf-ts/db-decorators";
import { FabricFlavour } from "../../src/shared/constants";
import {
  NamespaceCollection,
  privateData,
  sharedData,
} from "../../src/shared/decorators";
import { FabricContractRepositoryObservableHandler } from "../../src/contracts/FabricContractRepositoryObservableHandler";
import { FabricContractContext } from "../../src/contracts/ContractContext";

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

@uses(FabricFlavour)
@table("handler_public_doc")
@model()
class HandlerPublicDoc extends BaseModel {
  @pk()
  id!: string;

  @column()
  title?: string;

  constructor(arg?: ModelArg<HandlerPublicDoc>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("handler_partial_doc")
@model()
class HandlerPartialDoc extends BaseModel {
  @pk()
  id!: string;

  @column()
  title?: string;

  @column()
  @privateData("handler-private-col")
  secret?: string;

  @column()
  @sharedData("handler-shared-col")
  sharedNote?: string;

  constructor(arg?: ModelArg<HandlerPartialDoc>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@sharedData(NamespaceCollection("handler-namespace"))
@table("handler_full_shared")
@model()
class HandlerFullShared extends BaseModel {
  @pk()
  id!: string;

  @column()
  name?: string;

  constructor(arg?: ModelArg<HandlerFullShared>) {
    super(arg);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeLogger = () => ({
  for: jest.fn().mockReturnThis(),
  clear: jest.fn().mockReturnThis(),
  info: jest.fn(),
  error: jest.fn(),
  verbose: jest.fn(),
  debug: jest.fn(),
  silly: jest.fn(),
  warn: jest.fn(),
});

const makeCtx = (stub: { setEvent: jest.Mock }, fullResult = false) => {
  const ctx = new FabricContractContext();
  ctx.accumulate({ stub, logger: makeLogger() } as any);
  if (fullResult) ctx.put("observeFullResult", true);
  return ctx;
};

const emitted = (stub: { setEvent: jest.Mock }, index = 0) => {
  const [eventName, buffer] = stub.setEvent.mock.calls[index];
  return {
    eventName,
    buffer,
    raw: buffer.toString(),
    payload: JSON.parse(buffer.toString()),
  };
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("FabricContractRepositoryObservableHandler", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("emits supported Fabric events with generated name and id-only payload by default", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub);

    await handler.updateObservers(
      "assets",
      OperationKeys.CREATE,
      "id-1",
      "owner1",
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const event = emitted(stub);
    expect(event.eventName).toBe("assets_create_owner1");
    expect(event.payload).toEqual({ id: "id-1" });
  });

  it("uses Model.tableName(clazz) for class inputs", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const payload = new HandlerPublicDoc({ id: "pub-1", title: "Public" });

    await handler.updateObservers(
      HandlerPublicDoc,
      OperationKeys.CREATE,
      "pub-1",
      "orgb",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const event = emitted(stub);
    expect(event.eventName).toBe("handler_public_doc_create_orgb");
    expect(event.payload.id).toBe("pub-1");
    expect(event.payload.result).toEqual(
      expect.objectContaining({ id: "pub-1", title: "Public" })
    );
  });

  it("projects partial private/shared models to public fields and never leaks values", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const payload = new HandlerPartialDoc({
      id: "p-1",
      title: "Public Title",
      secret: "very-secret-value",
      sharedNote: "very-shared-value",
    });

    await handler.updateObservers(
      HandlerPartialDoc,
      OperationKeys.UPDATE,
      "p-1",
      "orgb",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const event = emitted(stub);
    expect(event.eventName).toBe("handler_partial_doc_update_orgb");
    expect(event.payload.id).toBe("p-1");
    expect(event.payload.result).toEqual(
      expect.objectContaining({ id: "p-1", title: "Public Title" })
    );
    expect(event.payload.result).not.toHaveProperty("secret");
    expect(event.payload.result).not.toHaveProperty("sharedNote");
    expect(event.raw).not.toContain("very-secret-value");
    expect(event.raw).not.toContain("very-shared-value");
    expect(event.raw).not.toContain('"secret"');
    expect(event.raw).not.toContain('"sharedNote"');
    expect(event.raw).not.toContain("__privateCollection");
  });

  it("emits fully segregated events with only the public pk projection", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    ctx.markFullySegregated();
    const payload = new HandlerFullShared({
      id: "f-1",
      name: "hidden-shared-name",
    });

    await handler.updateObservers(
      HandlerFullShared,
      OperationKeys.CREATE,
      "f-1",
      "orgb",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const event = emitted(stub);
    expect(event.eventName).toBe("handler_full_shared_create_orgb");
    expect(event.payload.id).toBe("f-1");
    expect(event.payload.result).toEqual({ id: "f-1" });
    expect(event.raw).not.toContain("hidden-shared-name");
    expect(event.raw).not.toContain('"name"');
  });

  it("projects bulk array payloads entry by entry without leaking private/shared values", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const payload = [
      new HandlerPartialDoc({
        id: "b-1",
        title: "First",
        secret: "bulk-secret-1",
        sharedNote: "bulk-shared-1",
      }),
      new HandlerPartialDoc({
        id: "b-2",
        title: "Second",
        secret: "bulk-secret-2",
        sharedNote: "bulk-shared-2",
      }),
    ];

    await handler.updateObservers(
      HandlerPartialDoc,
      BulkCrudOperationKeys.CREATE_ALL,
      ["b-1", "b-2"],
      "orgb",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const event = emitted(stub);
    expect(event.eventName).toBe("handler_partial_doc_createAll_orgb");
    expect(event.payload.id).toEqual(["b-1", "b-2"]);
    expect(Array.isArray(event.payload.result)).toBe(true);
    expect(event.payload.result).toHaveLength(2);
    expect(event.payload.result[0]).toEqual(
      expect.objectContaining({ id: "b-1", title: "First" })
    );
    expect(event.payload.result[1]).toEqual(
      expect.objectContaining({ id: "b-2", title: "Second" })
    );
    for (const value of [
      "bulk-secret-1",
      "bulk-secret-2",
      "bulk-shared-1",
      "bulk-shared-2",
    ]) {
      expect(event.raw).not.toContain(value);
    }
    expect(event.raw).not.toContain('"secret"');
    expect(event.raw).not.toContain('"sharedNote"');
  });

  it("passes through unsupported events untouched", async () => {
    const handler = new FabricContractRepositoryObservableHandler([
      OperationKeys.CREATE,
    ]);
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);

    await handler.updateObservers(
      "assets",
      BulkCrudOperationKeys.DELETE_ALL,
      "batch-1",
      undefined,
      { hello: "world" },
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      BulkCrudOperationKeys.DELETE_ALL,
      Buffer.from(JSON.stringify({ hello: "world" }))
    );
  });

  it("passes through custom event payloads unchanged", async () => {
    const handler = new FabricContractRepositoryObservableHandler([]);
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const payload = { custom: true, nested: { value: 1 } };

    await handler.updateObservers(
      "assets",
      "customEvent",
      "custom-1",
      "orgb",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "customEvent",
      Buffer.from(JSON.stringify(payload))
    );
  });

  it("emits ERC20-style custom event payloads from the explicit payload slot", async () => {
    const handler = new FabricContractRepositoryObservableHandler([]);
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const payload = { from: "0x0", to: "alice", value: 250 };

    await handler.updateObservers(
      "erc20_wallets",
      "Transfer",
      "",
      "",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "Transfer",
      Buffer.from(JSON.stringify(payload))
    );
  });

  it("tolerates the legacy owner-only custom event arg shape without throwing", async () => {
    const handler = new FabricContractRepositoryObservableHandler([]);
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const legacyPayload = { from: "0x0", to: "alice", value: 1000 };

    await expect(
      handler.updateObservers(
        "erc20_wallets",
        "Transfer",
        "legacy-1",
        legacyPayload,
        ctx
      )
    ).resolves.toBeUndefined();

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "Transfer",
      Buffer.from(JSON.stringify(legacyPayload))
    );
  });

  it("projects plain entries unchanged for non-transient models", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = { setEvent: jest.fn() };
    const ctx = makeCtx(stub, true);
    const payload = { id: "plain-1", title: "no model wrapper" };

    await handler.updateObservers(
      "assets",
      OperationKeys.CREATE,
      "plain-1",
      "orgb",
      payload,
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const event = emitted(stub);
    expect(event.payload).toEqual({
      id: "plain-1",
      result: { id: "plain-1", title: "no model wrapper" },
    });
  });
});
