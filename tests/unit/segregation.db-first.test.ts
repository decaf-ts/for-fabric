import "reflect-metadata";
import "@decaf-ts/db-decorators";
import { it } from "@decaf-ts/for-testing";
import {
  Model,
  model,
  type ModelArg,
  required,
} from "@decaf-ts/decorator-validation";
import { column, pk, table } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { transient } from "@decaf-ts/db-decorators";
import { FabricFlavour } from "../../src/shared/constants";
import { privateData, sharedData } from "../../src/shared";

@uses(FabricFlavour)
@table("seg_matrix_db_first_full")
@model()
class FullFabricSegregationModel extends Model {
  @pk()
  id!: string;

  @column()
  @required()
  publicField!: string;

  @transient()
  cache?: string;

  @privateData("private-collection")
  secret?: string;

  @sharedData("shared-collection")
  note?: string;

  constructor(arg?: ModelArg<FullFabricSegregationModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("seg_matrix_db_first_transient")
@model()
class TransientOnlyFabricModel extends Model {
  @pk()
  id!: string;

  @column()
  @required()
  publicField!: string;

  @transient()
  cache?: string;

  constructor(arg?: ModelArg<TransientOnlyFabricModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("seg_matrix_db_first_plain")
@model()
class PlainFabricModel extends Model {
  @pk()
  id!: string;

  @column()
  @required()
  publicField!: string;

  constructor(arg?: ModelArg<PlainFabricModel>) {
    super(arg);
  }
}

describe("segregate with for-fabric (db-decorators imported first)", () => {
  it("classifies public, private, shared and transient properties in one pass", () => {
    const instance = new FullFabricSegregationModel({
      id: "1",
      publicField: "public",
      cache: "cached",
      secret: "secret",
      note: "shared-note",
    });

    const result = instance.segregate() as any;

    expect(result.model).toBeInstanceOf(FullFabricSegregationModel);
    expect(result.model.id).toBe("1");
    expect(result.model.publicField).toBe("public");
    expect(result.model.cache).toBeUndefined();
    expect(result.model.secret).toBeUndefined();
    expect(result.model.note).toBeUndefined();

    expect(result.transient).toEqual({
      cache: "cached",
      secret: "secret",
      note: "shared-note",
    });
    expect(result.public).toEqual({
      id: "1",
      publicField: "public",
    });
    expect(result.privates).toEqual({ secret: "secret" });
    expect(result.shared).toEqual({ note: "shared-note" });
    expect(Object.keys(result).sort()).toEqual([
      "model",
      "privates",
      "public",
      "shared",
      "transient",
    ]);
  });

  it("keeps empty privates/shared buckets for a base-only transient model", () => {
    const instance = new TransientOnlyFabricModel({
      id: "2",
      publicField: "public",
      cache: "cached",
    });

    const result = Model.segregate(instance) as any;

    expect(result.model).toBeInstanceOf(TransientOnlyFabricModel);
    expect(result.model.cache).toBeUndefined();
    expect(result.transient).toEqual({ cache: "cached" });
    expect(result.public).toEqual({ id: "2", publicField: "public" });
    expect(result.privates).toEqual({});
    expect(result.shared).toEqual({});
  });

  it("returns only { model } for a non-transient model", () => {
    const instance = new PlainFabricModel({
      id: "3",
      publicField: "public",
    });

    const result = Model.segregate(instance) as any;

    expect(Object.keys(result)).toEqual(["model"]);
    expect(result.model).toBe(instance);
  });
});
