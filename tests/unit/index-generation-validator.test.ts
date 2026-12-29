import { it } from "@decaf-ts/for-testing";
import "../../src/shared/overrides";
import {
  column,
  index,
  OrderDirection,
  pk,
  table,
} from "@decaf-ts/core";
import {
  model,
  Model,
  ModelArg,
} from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import type { Logger } from "@decaf-ts/logging";
import { FabricFlavour } from "../../src/shared/constants";
import { generateModelIndexes } from "../../src/client/indexes/generation";
import { History } from "../../src/contract/trackedModels/History";
import { OtherAudit } from "../../src/contract/trackedModels/OtherAudit";
import { OtherBatchShared } from "../../src/contract/trackedModels/OtherBatchShared";
import { Leaflet as OtherLeaflet } from "../../src/contract/trackedModels/OtherLeaflet";
import { OtherLeafletFile } from "../../src/contract/trackedModels/OtherLeafletFile";
import { OtherMarket } from "../../src/contract/trackedModels/OtherMarket";
import { OtherProduct } from "../../src/contract/trackedModels/OtherProduct";
import { OtherProductImage } from "../../src/contract/trackedModels/OtherProductImage";
import { OtherProductShared } from "../../src/contract/trackedModels/OtherProductShared";
import { OtherProductStrength } from "../../src/contract/trackedModels/OtherProductStrength";

Model.setBuilder(Model.fromModel);

const verboseLogger = {
  verbose: jest.fn(),
  for: jest.fn().mockReturnThis(),
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  silly: jest.fn(),
  clear: jest.fn(),
} as unknown as Logger;

function fieldName(entry: unknown): string {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const keys = Object.keys(entry as Record<string, unknown>);
    return keys.length ? keys[0] : "";
  }
  return "";
}

function duplicateFields(indexes: any[]): Array<{ index: string; field: string }> {
  const issues: Array<{ index: string; field: string }> = [];
  indexes.forEach((idx) => {
    const fields = (idx?.index?.fields || []).map(fieldName).filter(Boolean);
    const seen = new Set<string>();
    fields.forEach((field: string) => {
      if (seen.has(field)) {
        issues.push({ index: idx.name ?? idx.ddoc, field });
      }
      seen.add(field);
    });
  });
  return issues;
}

@uses(FabricFlavour)
@table("fabric_malformed_duplicate_index")
@model()
class MalformedFabricIndexModel extends Model {
  @pk()
  id!: string;

  @column()
  @index([OrderDirection.ASC], ["status"])
  status!: string;

  constructor(arg?: ModelArg<MalformedFabricIndexModel>) {
    super(arg);
  }
}

const trackedModels = [
  History,
  OtherAudit,
  OtherBatchShared,
  OtherLeaflet,
  OtherLeafletFile,
  OtherMarket,
  OtherProduct,
  OtherProductImage,
  OtherProductShared,
  OtherProductStrength,
];

describe("Fabric generated index validation", () => {
  it("generates duplicate-free fields for every tracked contract model", () => {
    trackedModels.forEach((modelCtor) => {
      const indexes = generateModelIndexes(modelCtor as any, verboseLogger);
      expect(indexes.length).toBeGreaterThan(0);
      expect(duplicateFields(indexes)).toEqual([]);
    });
  });

  it("deduplicates malformed duplicate compositions without throwing", () => {
    const indexes = generateModelIndexes(
      MalformedFabricIndexModel as any,
      verboseLogger
    );
    expect(indexes.length).toBeGreaterThan(0);
    expect(duplicateFields(indexes)).toEqual([]);
    const statusIndexes = indexes.filter((index) =>
      (index?.index?.fields || []).some((field: unknown) => fieldName(field) === "status")
    );
    expect(statusIndexes.length).toBeGreaterThan(0);
    statusIndexes.forEach((index) => {
      const statusOccurrences = (index?.index?.fields || [])
        .map(fieldName)
        .filter((field: string) => field === "status");
      expect(statusOccurrences).toHaveLength(1);
    });
  });
});
