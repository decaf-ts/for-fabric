import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/contracts/bootstrap";
import {
  date,
  Model,
  model,
  ValidationKeys,
} from "@decaf-ts/decorator-validation";
import type { ModelArg } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import { table } from "@decaf-ts/core";
import { FabricFlavour } from "../../src/shared/constants";
import { DatePattern } from "../../src/contract/models/constants";
import { FabricBaseModel } from "../../src/shared/model/FabricBaseModel";

// @ts-expect-error fabric-contract-api ships no declarations for its internal utils module
import { generateSchema as generateSchemaUntyped } from "fabric-contract-api/lib/annotations/utils.js";
import Ajv from "ajv";

const generateSchema = generateSchemaUntyped as (
  type: string,
  fullPath?: boolean
) => Record<string, any>;
const ajv = new Ajv();

function expectFabricDateSchema(schema: any) {
  expect(schema).toEqual(generateSchema("string", false));
  expect(schema).toEqual({ type: "string" });
  expect(schema.$ref).toBeUndefined();
  expect(JSON.stringify(schema)).not.toContain("string:date");

  const validate = ajv.compile(schema);
  expect(validate("2024-05-17")).toBe(true);
  expect(validate(20240517)).toBe(false);
}

@uses(FabricFlavour)
@model()
class FabricDatedOrder extends Model {
  @date(DatePattern)
  deliveredOn?: Date;

  constructor(arg?: ModelArg<FabricDatedOrder>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@model()
class FabricDatedShipment extends Model {
  @date(DatePattern)
  shippedAt?: Date;

  constructor(arg?: ModelArg<FabricDatedShipment>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("fabric_dated_inherited_model")
@model()
class FabricDatedInherited extends FabricBaseModel {
  @date(DatePattern)
  deliveredOn?: Date;

  constructor(arg?: ModelArg<FabricDatedInherited>) {
    super(arg);
  }
}

function collectObjectProperties(entry: any): Record<string, any> {
  if (!entry) return {};
  const own = entry.properties || {};
  const fromAllOf = (entry.allOf || [])
    .map((part: any) => part.properties || {})
    .reduce(
      (acc: Record<string, any>, props: Record<string, any>) => ({
        ...acc,
        ...props,
      }),
      {}
    );
  return { ...fromAllOf, ...own };
}

describe("Fabric DATE decoration", () => {
  it("registers fabric:object-properties string metadata for a Fabric model", () => {
    const props = Reflect.getMetadata(
      "fabric:object-properties",
      FabricDatedOrder.prototype
    );

    expect(props).toBeDefined();
    expect(props.deliveredOn).toEqual({ type: "string" });
  });

  it("registers the extension independently for a second Fabric model", () => {
    const props = Reflect.getMetadata(
      "fabric:object-properties",
      FabricDatedShipment.prototype
    );

    expect(props).toBeDefined();
    expect(props.shippedAt).toEqual({ type: "string" });
    expect(
      Object.prototype.hasOwnProperty.call(props, "deliveredOn")
    ).toBe(false);
  });

  it("resolves fabric-contract-api generateSchema for an explicit Fabric @date field", () => {
    const props = Reflect.getMetadata(
      "fabric:object-properties",
      FabricDatedOrder.prototype
    );

    expectFabricDateSchema(props.deliveredOn);
  });

  it("resolves inherited FabricBaseModel createdAt/updatedAt metadata to string schemas without unknown $refs", () => {
    const baseProps = Reflect.getMetadata(
      "fabric:object-properties",
      FabricBaseModel.prototype
    );
    expect(baseProps).toBeDefined();
    expectFabricDateSchema(baseProps.createdAt);
    expectFabricDateSchema(baseProps.updatedAt);

    const inheritedProps = Reflect.getMetadata(
      "fabric:object-properties",
      FabricDatedInherited.prototype
    );
    expect(inheritedProps).toBeDefined();
    expectFabricDateSchema(inheritedProps.deliveredOn);

    const objects = Reflect.getMetadata("fabric:objects", global) || {};
    expect(objects.FabricBaseModel).toBeDefined();
    expect(objects.FabricDatedInherited).toBeDefined();

    const baseObjectProps = collectObjectProperties(
      objects.FabricBaseModel
    );
    expectFabricDateSchema(baseObjectProps.createdAt);
    expectFabricDateSchema(baseObjectProps.updatedAt);

    const inheritedObjectProps = collectObjectProperties(
      objects.FabricDatedInherited
    );
    expectFabricDateSchema(inheritedObjectProps.deliveredOn);
  });

  it("keeps decorator-validation date validation working for valid inputs", () => {
    const fromString = new FabricDatedOrder({
      deliveredOn: "2024-05-17",
    });
    expect(fromString.hasErrors()).toBeUndefined();
    expect(fromString.deliveredOn).toBeInstanceOf(Date);

    const fromDate = new FabricDatedOrder({
      deliveredOn: new Date(2024, 4, 17),
    });
    expect(fromDate.hasErrors()).toBeUndefined();
    expect(fromDate.deliveredOn).toBeInstanceOf(Date);

    const shipment = new FabricDatedShipment({
      shippedAt: "2024-05-18",
    });
    expect(shipment.hasErrors()).toBeUndefined();
    expect(shipment.shippedAt).toBeInstanceOf(Date);
  });

  it("keeps decorator-validation date validation working for invalid dates", () => {
    const invalid = new FabricDatedOrder({
      deliveredOn: "not-a-date",
    });

    const errors = invalid.hasErrors() as any;

    expect(errors).toBeDefined();
    expect(errors.deliveredOn).toBeDefined();
    expect(errors.deliveredOn[ValidationKeys.DATE]).toBeDefined();
  });
});
