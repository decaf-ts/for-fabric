import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import { BaseModel, Condition, pk, table } from "@decaf-ts/core";
import { model } from "@decaf-ts/decorator-validation";
import { count, groupBy } from "@decaf-ts/for-couchdb";
import { FabricStatement } from "../../src/contracts/FabricContractStatement";
import { FabricContractAdapter } from "../../src/contracts/ContractAdapter";
import { FabricContractContext } from "../../src/contracts/ContractContext";

@table("fabric_aggregate_model")
@model()
class FabricAggregateModel extends BaseModel {
  @pk({ type: String })
  id!: string;

  @count({ name: "count_by_counter" })
  counter!: number;

  @groupBy({ name: "group_by_bucket" })
  bucket!: string;
}

describe("FabricStatement aggregation compatibility", () => {
  const context = new FabricContractContext();
  const logger = {
    for: jest.fn().mockReturnThis(),
    clear: jest.fn().mockReturnThis(),
    info: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    silly: jest.fn(),
  };
  context.accumulate({ logger } as any);

  function createAdapter(rawResponse: any) {
    return {
      raw: jest.fn().mockResolvedValue(rawResponse),
      view: jest.fn(),
      revert: jest.fn((record: any) => record),
      log: {
        for: jest.fn().mockReturnThis(),
        clear: jest.fn().mockReturnThis(),
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
        silly: jest.fn(),
      },
    };
  }

  it("keeps manual count aggregation and never enters the view aggregation path", async () => {
    const adapter = createAdapter({
      docs: [
        { id: "1", counter: 10, bucket: "a" },
        { id: "2", counter: 20, bucket: "a" },
        { id: "3", counter: 30, bucket: "b" },
      ],
    });
    const statement = new FabricStatement(
      adapter as unknown as FabricContractAdapter,
      context
    );
    (statement as any).fromSelector = FabricAggregateModel;
    (statement as any).count("counter");
    (statement as any).where(
      Condition.attribute<FabricAggregateModel>("counter").gte(10)
    );

    const query = (statement as any).build();

    expect((statement as any).supportsViewAggregation()).toBe(false);
    expect((statement as any).shouldUseManualAggregation()).toBe(true);
    expect((query as any).aggregate).toBeUndefined();
    expect((statement as any).manualAggregation).toBeDefined();

    const result = await (statement as any).raw(query, context);
    const manualQuery = adapter.raw.mock.calls[0][0];
    expect(adapter.view).not.toHaveBeenCalled();
    expect(manualQuery.selector).toBeDefined();
    expect(adapter.raw.mock.calls[0][1]).toBe(false);
    expect(result).toBe(3);
  });

  it("keeps manual groupBy aggregation instead of querying a groupBy view", async () => {
    const adapter = createAdapter({
      docs: [
        { id: "1", counter: 10, bucket: "a" },
        { id: "2", counter: 20, bucket: "a" },
        { id: "3", counter: 30, bucket: "b" },
      ],
    });
    const statement = new FabricStatement(
      adapter as unknown as FabricContractAdapter,
      context
    );
    (statement as any).fromSelector = FabricAggregateModel;
    (statement as any).groupBy("bucket");

    const query = (statement as any).build();
    expect((query as any).aggregate).toBeUndefined();
    expect((statement as any).manualAggregation).toBeDefined();

    const grouped = await (statement as any).raw(query, context);
    expect(adapter.view).not.toHaveBeenCalled();
    expect(adapter.raw).toHaveBeenCalled();
    expect(grouped.a).toHaveLength(2);
    expect(grouped.b).toHaveLength(1);
  });
});
