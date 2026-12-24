import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/shared/overrides";

import { OperationKeys } from "@decaf-ts/db-decorators";
import { FabricContractContext } from "../../src/contracts/ContractContext";
import {
  recordFabricEvent,
  withFabricEventScope,
  type FabricEventCandidate,
} from "../../src/contracts/FabricEventScope";
import { FabricContractRepositoryObservableHandler } from "../../src/contracts/FabricContractRepositoryObservableHandler";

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

const makeStub = () => ({ setEvent: jest.fn() });

const makeCtx = (stub: { setEvent: jest.Mock }, fullResult = false) => {
  const ctx = new FabricContractContext();
  ctx.accumulate({ stub, logger: makeLogger() } as any);
  if (fullResult) ctx.put("observeFullResult", true);
  return ctx;
};

const candidate = (
  name: string,
  payload: Record<string, any>,
  options: Partial<FabricEventCandidate> = {}
): FabricEventCandidate => ({
  name,
  payload: Buffer.from(JSON.stringify(payload)),
  custom: false,
  ...options,
});

describe("FabricEventScope", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("returns false when recording without an active scope", () => {
    const stub = makeStub();
    expect(
      recordFabricEvent(stub as any, candidate("tbl_create_Org", { id: "1" }))
    ).toBe(false);
    expect(stub.setEvent).not.toHaveBeenCalled();
  });

  it("flushes exactly one selected event when the outermost scope succeeds", async () => {
    const stub = makeStub();
    const result = await withFabricEventScope(
      stub as any,
      { preferredTable: "tbl", preferredEvent: OperationKeys.CREATE },
      async () => {
        expect(
          recordFabricEvent(
            stub as any,
            candidate("tbl_create_Org", { id: "1" }, {
              table: "tbl",
              event: OperationKeys.CREATE,
            })
          )
        ).toBe(true);
        expect(stub.setEvent).not.toHaveBeenCalled();
        return "ok";
      }
    );

    expect(result).toBe("ok");
    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "tbl_create_Org",
      Buffer.from(JSON.stringify({ id: "1" }))
    );
  });

  it("emits nothing when the transaction throws and leaves no scope behind", async () => {
    const stub = makeStub();
    await expect(
      withFabricEventScope(stub as any, { preferredTable: "tbl" }, async () => {
        recordFabricEvent(stub as any, candidate("tbl_create_Org", { id: "x" }));
        throw new Error("transaction failed");
      })
    ).rejects.toThrow("transaction failed");

    expect(stub.setEvent).not.toHaveBeenCalled();

    await withFabricEventScope(stub as any, { preferredTable: "tbl" }, () => {
      recordFabricEvent(stub as any, candidate("tbl_create_Org", { id: "y" }));
    });
    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "tbl_create_Org",
      Buffer.from(JSON.stringify({ id: "y" }))
    );
  });

  it("flushes once for nested scopes only when the outermost scope exits", async () => {
    const stub = makeStub();
    await withFabricEventScope(stub as any, {}, async () => {
      await withFabricEventScope(stub as any, {}, async () => {
        recordFabricEvent(
          stub as any,
          candidate("a_event", { id: "a" }, { table: "a" })
        );
        recordFabricEvent(
          stub as any,
          candidate("b_event", { id: "b" }, { table: "b" })
        );
        recordFabricEvent(
          stub as any,
          candidate("c_event", { id: "c" }, { table: "c" })
        );
      });
      expect(stub.setEvent).not.toHaveBeenCalled();
    });

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "c_event",
      Buffer.from(JSON.stringify({ id: "c" }))
    );
  });

  it("lets custom events win over generated CRUD events", async () => {
    const stub = makeStub();
    await withFabricEventScope(
      stub as any,
      { preferredTable: "tbl", preferredEvent: OperationKeys.CREATE },
      () => {
        recordFabricEvent(
          stub as any,
          candidate("tbl_create_Org", { id: "generated" }, {
            table: "tbl",
            event: OperationKeys.CREATE,
          })
        );
        recordFabricEvent(
          stub as any,
          candidate("Transfer", { from: "a", to: "b", value: 1 }, {
            custom: true,
          })
        );
      }
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "Transfer",
      Buffer.from(JSON.stringify({ from: "a", to: "b", value: 1 }))
    );
  });

  it("tie-breaks same-name candidates deterministically regardless of insertion order", async () => {
    const first = candidate("tbl_create_Org", { id: "a" }, {
      table: "tbl",
      event: OperationKeys.CREATE,
    });
    const second = candidate("tbl_create_Org", { id: "b" }, {
      table: "tbl",
      event: OperationKeys.CREATE,
    });
    const expectedPayload = Buffer.from(JSON.stringify({ id: "b" }));

    const stubA = makeStub();
    await withFabricEventScope(stubA as any, { preferredTable: "tbl" }, () => {
      recordFabricEvent(stubA as any, first);
      recordFabricEvent(stubA as any, second);
    });
    expect(stubA.setEvent).toHaveBeenCalledTimes(1);
    expect(stubA.setEvent).toHaveBeenCalledWith(
      "tbl_create_Org",
      expectedPayload
    );

    const stubB = makeStub();
    await withFabricEventScope(stubB as any, { preferredTable: "tbl" }, () => {
      recordFabricEvent(stubB as any, second);
      recordFabricEvent(stubB as any, first);
    });
    expect(stubB.setEvent).toHaveBeenCalledTimes(1);
    expect(stubB.setEvent).toHaveBeenCalledWith(
      "tbl_create_Org",
      expectedPayload
    );
  });

  it("tie-breaks custom candidates deterministically by name and payload", async () => {
    const emitOrder = async (reverse: boolean) => {
      const stub = makeStub();
      const entries = [
        candidate("CustomA", { v: 1 }, { custom: true }),
        candidate("CustomB", { v: 2 }, { custom: true }),
      ];
      if (reverse) entries.reverse();
      await withFabricEventScope(stub as any, {}, () => {
        for (const entry of entries) recordFabricEvent(stub as any, entry);
      });
      expect(stub.setEvent).toHaveBeenCalledTimes(1);
      return stub.setEvent.mock.calls[0];
    };

    const forward = await emitOrder(false);
    const reverse = await emitOrder(true);
    expect(forward).toEqual(reverse);
    expect(forward[0]).toBe("CustomB");
  });

  it("filters by preferred table before preferred event", async () => {
    const stub = makeStub();
    await withFabricEventScope(
      stub as any,
      { preferredTable: "tbl", preferredEvent: OperationKeys.CREATE },
      () => {
        recordFabricEvent(
          stub as any,
          candidate("other_create_Org", { id: "other" }, {
            table: "other",
            event: OperationKeys.CREATE,
          })
        );
        recordFabricEvent(
          stub as any,
          candidate("tbl_update_Org", { id: "tbl-update" }, {
            table: "tbl",
            event: OperationKeys.UPDATE,
          })
        );
      }
    );

    expect(stub.setEvent).toHaveBeenCalledWith(
      "tbl_update_Org",
      Buffer.from(JSON.stringify({ id: "tbl-update" }))
    );
  });

  it("prefers its table and event over unrelated side-effect candidates in a single-level scope", async () => {
    const stub = makeStub();
    await withFabricEventScope(
      stub as any,
      { preferredTable: "tbl", preferredEvent: OperationKeys.CREATE },
      () => {
        recordFabricEvent(
          stub as any,
          candidate("public_audit_create", { id: "audit" }, {
            table: "public_audit",
            event: OperationKeys.CREATE,
          })
        );
        recordFabricEvent(
          stub as any,
          candidate("cascade_create_Child", { id: "child" }, {
            table: "cascade_child",
            event: OperationKeys.CREATE,
          })
        );
        recordFabricEvent(
          stub as any,
          candidate("tbl_update_Org", { id: "tbl-update" }, {
            table: "tbl",
            event: OperationKeys.UPDATE,
          })
        );
        recordFabricEvent(
          stub as any,
          candidate("tbl_create_Org", { id: "tbl-create" }, {
            table: "tbl",
            event: OperationKeys.CREATE,
          })
        );
      }
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "tbl_create_Org",
      Buffer.from(JSON.stringify({ id: "tbl-create" }))
    );
  });

  it("retains a nested inner scope's preference after the inner scope exits", async () => {
    const stub = makeStub();
    await withFabricEventScope(
      stub as any,
      { preferredTable: "outer", preferredEvent: OperationKeys.UPDATE },
      async () => {
        await withFabricEventScope(
          stub as any,
          { preferredTable: "inner", preferredEvent: OperationKeys.CREATE },
          () => {
            recordFabricEvent(
              stub as any,
              candidate("inner_create_Org", { id: "inner-create" }, {
                table: "inner",
                event: OperationKeys.CREATE,
              })
            );
            recordFabricEvent(
              stub as any,
              candidate("outer_update_Org", { id: "outer-update" }, {
                table: "outer",
                event: OperationKeys.UPDATE,
              })
            );
          }
        );
        expect(stub.setEvent).not.toHaveBeenCalled();

        recordFabricEvent(
          stub as any,
          candidate("inner_delete_Org", { id: "inner-delete" }, {
            table: "inner",
            event: OperationKeys.DELETE,
          })
        );
        recordFabricEvent(
          stub as any,
          candidate("public_audit_update", { id: "audit-update" }, {
            table: "public_audit",
            event: OperationKeys.UPDATE,
          })
        );
      }
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "inner_create_Org",
      Buffer.from(JSON.stringify({ id: "inner-create" }))
    );
  });

  it("buffers handler emissions inside a scope and emits them once on exit", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = makeStub();
    const ctx = makeCtx(stub, true);

    await withFabricEventScope(
      stub as any,
      { preferredTable: "assets", preferredEvent: OperationKeys.CREATE },
      async () => {
        await handler.updateObservers(
          "assets",
          OperationKeys.CREATE,
          "asset-1",
          "Org1MSP",
          { id: "asset-1", name: "generated" },
          ctx
        );
        expect(stub.setEvent).not.toHaveBeenCalled();
      }
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    const [eventName, payload] = stub.setEvent.mock.calls[0];
    expect(eventName).toBe("assets_create_Org1MSP");
    expect(JSON.parse(payload.toString())).toEqual({
      id: "asset-1",
      result: { id: "asset-1", name: "generated" },
    });
  });

  it("lets a custom handler event win over a generated handler event in the same transaction", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = makeStub();
    const ctx = makeCtx(stub, true);

    await withFabricEventScope(
      stub as any,
      { preferredTable: "assets", preferredEvent: OperationKeys.CREATE },
      async () => {
        await handler.updateObservers(
          "assets",
          OperationKeys.CREATE,
          "asset-1",
          "Org1MSP",
          { id: "asset-1" },
          ctx
        );
        await handler.updateObservers(
          "assets",
          "Transfer",
          "asset-1",
          "Org1MSP",
          { from: "a", to: "b", value: 10 },
          ctx
        );
        expect(stub.setEvent).not.toHaveBeenCalled();
      }
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "Transfer",
      Buffer.from(JSON.stringify({ from: "a", to: "b", value: 10 }))
    );
  });

  it("lets direct handler calls emit immediately when no transaction scope is active", async () => {
    const handler = new FabricContractRepositoryObservableHandler();
    const stub = makeStub();
    const ctx = makeCtx(stub);

    await handler.updateObservers(
      "assets",
      OperationKeys.CREATE,
      "asset-direct",
      "Org1MSP",
      { id: "asset-direct" },
      ctx
    );

    expect(stub.setEvent).toHaveBeenCalledTimes(1);
    expect(stub.setEvent).toHaveBeenCalledWith(
      "assets_create_Org1MSP",
      Buffer.from(JSON.stringify({ id: "asset-direct" }))
    );
  });
});
