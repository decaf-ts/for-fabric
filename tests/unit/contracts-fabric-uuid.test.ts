import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/contracts/bootstrap";
import {
  column,
  pk,
  table,
  uuid,
  UUID,
} from "@decaf-ts/core";
import {
  model,
  Model,
  required,
} from "@decaf-ts/decorator-validation";
import type { ModelArg } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import { FabricFlavour } from "../../src/shared/constants";
import { FabricCrudContract } from "../../src/contracts/crud/crud-contract";
import { fabricUuidGenerator } from "../../src/contracts/overrides";
import { uuidFromSeed } from "../../src/contracts/uuid";
import { getMockCtx } from "./ContextMock";

@uses(FabricFlavour)
@table("fabric_uuid_create_model")
@model()
class FabricUuidCreateModel extends Model {
  @pk()
  @uuid((m: FabricUuidCreateModel) => `fabric-uuid:${m.name}`)
  id!: string;

  @column()
  @required()
  name!: string;

  constructor(arg?: ModelArg<FabricUuidCreateModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("fabric_uuid_update_model")
@model()
class FabricUuidUpdateModel extends Model {
  @pk()
  id!: string;

  @column()
  @required()
  name!: string;

  @uuid(true, (m: FabricUuidUpdateModel) => `fabric-uuid-update:${m.name}`)
  token!: string;

  constructor(arg?: ModelArg<FabricUuidUpdateModel>) {
    super(arg);
  }
}

class FabricUuidCreateContract extends FabricCrudContract<FabricUuidCreateModel> {
  constructor() {
    super("FabricUuidCreateContract", FabricUuidCreateModel);
  }
}

class FabricUuidUpdateContract extends FabricCrudContract<FabricUuidUpdateModel> {
  constructor() {
    super("FabricUuidUpdateContract", FabricUuidUpdateModel);
  }
}

describe("Fabric scoped UUID generator", () => {
  it("exposes a generator that delegates to uuidFromSeed", async () => {
    await expect(fabricUuidGenerator.generate("seed-1")).resolves.toBe(
      await uuidFromSeed("seed-1")
    );
  });

  it("creates a deterministic UUID through the Fabric contract path", async () => {
    const contract = new FabricUuidCreateContract();
    const ctx = getMockCtx();

    const created = (await contract.create(
      ctx as any,
      new FabricUuidCreateModel({ name: "alpha" })
    )) as FabricUuidCreateModel;

    const expected = await uuidFromSeed("fabric-uuid:alpha");
    expect(created.id).toBe(expected);
    expect(created.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  it("produces the same deterministic UUID for repeated creation with the same seed", async () => {
    const firstContract = new FabricUuidCreateContract();
    const first = (await firstContract.create(
      getMockCtx() as any,
      new FabricUuidCreateModel({ name: "same-seed" })
    )) as FabricUuidCreateModel;

    const secondContract = new FabricUuidCreateContract();
    const second = (await secondContract.create(
      getMockCtx() as any,
      new FabricUuidCreateModel({ name: "same-seed" })
    )) as FabricUuidCreateModel;

    expect(first.id).toBe(await uuidFromSeed("fabric-uuid:same-seed"));
    expect(second.id).toBe(first.id);
  });

  it("recomputes an update-enabled uuid on update", async () => {
    const contract = new FabricUuidUpdateContract();
    const createCtx = getMockCtx();
    const created = (await contract.create(
      createCtx as any,
      new FabricUuidUpdateModel({ id: "update-1", name: "alpha" })
    )) as FabricUuidUpdateModel;

    expect(created.token).toBe(
      await uuidFromSeed("fabric-uuid-update:alpha")
    );
    createCtx.stub.commit();

    const updateCtx = getMockCtx();
    updateCtx.stub = createCtx.stub;
    const updated = (await contract.update(
      updateCtx as any,
      new FabricUuidUpdateModel({
        id: "update-1",
        name: "beta",
        token: created.token,
      })
    )) as FabricUuidUpdateModel;

    expect(updated.token).toBe(
      await uuidFromSeed("fabric-uuid-update:beta")
    );
    expect(updated.token).not.toBe(created.token);

    const overrideCtx = getMockCtx();
    overrideCtx.stub = createCtx.stub;
    (overrideCtx as any).allowGenerationOverride = true;
    const overridden = (await contract.update(
      overrideCtx as any,
      new FabricUuidUpdateModel({
        id: "update-1",
        name: "gamma",
        token: "preset-token",
      })
    )) as FabricUuidUpdateModel;

    expect(overridden.token).toBe("preset-token");
  });

  it("preserves allowGenerationOverride on create", async () => {
    const contract = new FabricUuidCreateContract();
    const overriddenCtx = getMockCtx();
    (overriddenCtx as any).allowGenerationOverride = true;

    const overridden = (await contract.create(
      overriddenCtx as any,
      new FabricUuidCreateModel({ id: "preset-id", name: "alpha" })
    )) as FabricUuidCreateModel;

    expect(overridden.id).toBe("preset-id");

    const generated = (await contract.create(
      getMockCtx() as any,
      new FabricUuidCreateModel({ id: "preset-id", name: "alpha" })
    )) as FabricUuidCreateModel;

    expect(generated.id).toBe(await uuidFromSeed("fabric-uuid:alpha"));
    expect(generated.id).not.toBe("preset-id");
  });

  it("leaves the core UUID generator synchronous and random", () => {
    const first = UUID.instance.generate("fixed-seed");
    const second = UUID.instance.generate("fixed-seed");

    expect(typeof first).toBe("string");
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(second).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(first).not.toBe(second);
  });
});
