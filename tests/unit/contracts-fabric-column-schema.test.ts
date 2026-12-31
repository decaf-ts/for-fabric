import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/contracts/bootstrap";
import { date, Model, model } from "@decaf-ts/decorator-validation";
import type { ModelArg } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import { column, table } from "@decaf-ts/core";
import Ajv from "ajv";
import { FabricFlavour } from "../../src/shared/constants";
import { DatePattern } from "../../src/contract/models/constants";
import { fabricColumnProperty } from "../../src/contracts/overrides";

class FabricColumnCustomType {
  label?: string;
}

@uses(FabricFlavour)
@table("fabric_audit_like_column_model")
@model()
class FabricAuditLikeColumnModel extends Model {
  @column()
  diffs?: Record<string, any>;

  @column()
  entries?: string[];

  @column()
  payload?: FabricColumnCustomType;

  @column()
  name?: string;

  @column()
  count?: number;

  @column()
  active?: boolean;

  @date(DatePattern)
  deliveredOn?: Date;

  @column()
  recordedAt?: Date;

  constructor(arg?: ModelArg<FabricAuditLikeColumnModel>) {
    super(arg);
  }
}

function collectRefs(value: any, refs: string[] = []): string[] {
  if (!value || typeof value !== "object") return refs;
  if (Array.isArray(value)) {
    value.forEach((item) => collectRefs(item, refs));
    return refs;
  }
  if (typeof value.$ref === "string") refs.push(value.$ref);
  Object.values(value).forEach((item) => collectRefs(item, refs));
  return refs;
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

describe("Fabric @column schema metadata", () => {
  const modelName = FabricAuditLikeColumnModel.name;

  it("emits Ajv-resolvable schemas for Object, Record, Array, custom class, primitive, and Date design types", () => {
    const props = Reflect.getOwnMetadata(
      "fabric:object-properties",
      FabricAuditLikeColumnModel.prototype
    );

    expect(props).toBeDefined();
    expect(props.diffs).toEqual({
      type: "object",
      additionalProperties: true,
    });
    expect(props.entries).toEqual({ type: "array", items: {} });
    expect(props.payload).toEqual({ type: "object" });
    expect(props.name).toEqual({ type: "string" });
    expect(props.count).toEqual({ type: "number" });
    expect(props.active).toEqual({ type: "boolean" });
    expect(props.deliveredOn).toEqual({ type: "string" });
    expect(props.recordedAt).toEqual({ type: "string" });

    expect(collectRefs(props)).toEqual([]);

    const objects = Reflect.getMetadata("fabric:objects", global) || {};
    expect(objects[modelName]).toBeDefined();

    const objectProps = collectObjectProperties(objects[modelName]);
    expect(objectProps.diffs).toEqual({
      type: "object",
      additionalProperties: true,
    });
    expect(objectProps.entries).toEqual({ type: "array", items: {} });
    expect(objectProps.payload).toEqual({ type: "object" });
    expect(objectProps.recordedAt).toEqual({ type: "string" });

    const refs = collectRefs(objects[modelName]);
    refs.forEach((ref) => expect(objects[ref]).toBeDefined());
  });

  it("compiles emitted fabric:objects schemas with Ajv like fabric chaincode bootstrap", () => {
    const objects = Reflect.getMetadata("fabric:objects", global) || {};
    expect(objects[modelName]).toBeDefined();

    const ajv = new Ajv({
      useDefaults: true,
      coerceTypes: false,
      allErrors: true,
      schemas: Object.values(objects),
    });

    const validate = ajv.getSchema(modelName) as any;
    expect(validate).toBeDefined();

    expect(
      validate({
        name: "audit",
        count: 2,
        active: true,
        diffs: { changed: { from: 1, to: 2 } },
        entries: ["a", "b"],
        payload: { label: "nested" },
        deliveredOn: "2024-05-17",
        recordedAt: "2024-05-18",
      })
    ).toBe(true);

    expect(validate({ name: 42, count: "not-a-number" })).toBe(false);
  });

  it("preserves existing metadata and remains idempotent", () => {
    const target: any = {};
    Reflect.defineMetadata(
      "fabric:object-properties",
      { kept: { type: "boolean" } },
      target
    );
    Reflect.defineMetadata("design:type", Object, target, "diffs");

    fabricColumnProperty(target, "diffs");

    const props = Reflect.getOwnMetadata("fabric:object-properties", target);
    expect(props).toEqual({
      kept: { type: "boolean" },
      diffs: { type: "object", additionalProperties: true },
    });

    const snapshot = JSON.parse(JSON.stringify(props));
    fabricColumnProperty(target, "diffs");
    expect(Reflect.getOwnMetadata("fabric:object-properties", target)).toEqual(
      snapshot
    );

    const preservedTarget: any = {};
    const preservedSchema = {
      type: "object",
      additionalProperties: false,
    };
    Reflect.defineMetadata(
      "fabric:object-properties",
      { diffs: preservedSchema },
      preservedTarget
    );
    Reflect.defineMetadata("design:type", Object, preservedTarget, "diffs");

    fabricColumnProperty(preservedTarget, "diffs");
    expect(
      Reflect.getOwnMetadata("fabric:object-properties", preservedTarget)
        .diffs
    ).toEqual(preservedSchema);
  });
});
