import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import { Context, pk } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { OperationKeys } from "@decaf-ts/db-decorators";
import {
  model,
  Model,
  required,
} from "@decaf-ts/decorator-validation";
import type { ModelArg } from "@decaf-ts/decorator-validation";
import { table } from "@decaf-ts/core";
import type { Client } from "@grpc/grpc-js";
import { FabricClientAdapter } from "../../src/client/FabricClientAdapter";
import { FabricClientDispatch } from "../../src/client/FabricClientDispatch";
import { FabricClientRepository } from "../../src/client/FabricClientRepository";
import { FabricFlavour } from "../../src/shared/constants";

const TABLE = "tst_observer_subclass_token";

@uses(FabricFlavour)
@table(TABLE)
@model()
class Token extends Model {
  @pk()
  id!: string;

  @required()
  name!: string;

  constructor(arg?: ModelArg<Token>) {
    super(arg);
  }
}

@table(TABLE)
@model()
class TokenModel extends Token {}

const createAdapter = () => {
  return new FabricClientAdapter(
    {
      cryptoPath: "/tmp",
      keyCertOrDirectoryPath: "/tmp/key",
      certCertOrDirectoryPath: "/tmp/cert",
      tlsCert: "tls",
      peerEndpoint: "peer:7051",
      peerHostAlias: "peer",
      chaincodeName: "testcc",
      mspId: "Org1MSP",
      channel: "testChannel",
      evaluateTimeout: 1000,
      endorseTimeout: 1000,
      submitTimeout: 1000,
      commitTimeout: 1000,
    } as any,
    `observer-subclass-adapter-${Math.random().toString(36).slice(2)}`
  );
};

const flushDispatch = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Repository observer model subclass events", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("notifies a subclass repository observing the same table", async () => {
    const adapter = createAdapter();
    const dispatch = new FabricClientDispatch({
      close: jest.fn(),
    } as unknown as Client);
    jest.spyOn(adapter, "Dispatch").mockReturnValue(dispatch);
    // Do not open a real gateway subscription: this test drives the native
    // event handling path directly with a simulated chaincode event.
    (dispatch as any).start = jest.fn().mockResolvedValue(undefined);

    const baseRepo = new FabricClientRepository(adapter, Token, true);
    const subclassRepo = new FabricClientRepository(adapter, TokenModel, true);
    const baseObserver = {
      refresh: jest.fn().mockResolvedValue(undefined),
    };
    const subclassObserver = {
      refresh: jest.fn().mockResolvedValue(undefined),
    };

    baseRepo.observe(baseObserver);
    subclassRepo.observe(subclassObserver);
    expect((dispatch as any).adapter).toBe(adapter);

    const ctx = await adapter.context(OperationKeys.CREATE, {}, Token);
    const result = { id: "token-1", name: "Token" };
    (dispatch as any).models = [Token];
    (dispatch as any).listeningStack = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: `${TABLE}_create_Org1MSP`,
          payload: new TextEncoder().encode(
            JSON.stringify({ id: "token-1", result })
          ),
        };
      },
      close: jest.fn().mockResolvedValue(undefined),
    };

    await (dispatch as any).handleEvents(ctx);
    await flushDispatch();

    expect(baseObserver.refresh).toHaveBeenCalledWith(
      Token,
      OperationKeys.CREATE,
      "token-1",
      result,
      expect.anything()
    );
    expect(subclassObserver.refresh).toHaveBeenCalledWith(
      Token,
      OperationKeys.CREATE,
      "token-1",
      result,
      expect.anything()
    );
  });

  it("notifies the observer when a remote event identifies the model by name", async () => {
    const adapter = createAdapter();
    const dispatch = new FabricClientDispatch({
      close: jest.fn(),
    } as unknown as Client);
    jest.spyOn(adapter, "Dispatch").mockReturnValue(dispatch);

    const uiRepo = new FabricClientRepository(adapter, TokenModel, true);
    const uiObserver = {
      refresh: jest.fn().mockResolvedValue(undefined),
    };
    uiRepo.observe(uiObserver);

    const ctx = await adapter.context(OperationKeys.CREATE, {}, Token);
    await adapter.updateObservers(
      Token.name,
      OperationKeys.CREATE,
      "token-1",
      ctx
    );
    await flushDispatch();

    expect(uiObserver.refresh).toHaveBeenCalledWith(
      Token.name,
      OperationKeys.CREATE,
      "token-1",
      expect.anything()
    );
    uiRepo.unObserve(uiObserver);
  });

  it("matches event filters by table name and by model name", async () => {
    const adapter = createAdapter();
    const uiRepo = new FabricClientRepository(adapter, TokenModel, true);
    const ctx = await adapter.context(OperationKeys.CREATE, {}, Token);
    const filter = uiRepo.filters.onlyOnCreate;

    expect(filter(TABLE, OperationKeys.CREATE, 1, ctx)).toBe(true);
    expect(filter(Token.name, OperationKeys.CREATE, 1, ctx)).toBe(true);
    expect(filter(Token, OperationKeys.CREATE, 1, ctx)).toBe(true);
    expect(filter("unrelated", OperationKeys.CREATE, 1, ctx)).toBe(false);
    expect(filter(Token.name, OperationKeys.UPDATE, 1, ctx)).toBe(false);
  });
});
