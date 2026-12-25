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
import { FabricFlavour } from "../../src/shared/constants";
import { DatePattern } from "../../src/contract/models/constants";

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

describe("Fabric DATE decoration", () => {
  it("registers fabric:object-properties string:date metadata for a Fabric model", () => {
    const props = Reflect.getMetadata(
      "fabric:object-properties",
      FabricDatedOrder.prototype
    );

    expect(props).toBeDefined();
    expect(props.deliveredOn).toEqual({ $ref: "string:date" });
  });

  it("registers the extension independently for a second Fabric model", () => {
    const props = Reflect.getMetadata(
      "fabric:object-properties",
      FabricDatedShipment.prototype
    );

    expect(props).toBeDefined();
    expect(props.shippedAt).toEqual({ $ref: "string:date" });
    expect(
      Object.prototype.hasOwnProperty.call(props, "deliveredOn")
    ).toBe(false);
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
