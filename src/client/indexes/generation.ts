import { Constructor } from "@decaf-ts/decoration";
import {
  CreateIndexRequest,
  CouchDBDesignDoc,
  generateIndexes,
  generateViews,
  validateGeneratedIndexes,
} from "@decaf-ts/for-couchdb";
import { Model, ModelConstructor } from "@decaf-ts/decorator-validation";
import type { Logger } from "@decaf-ts/logging";

/**
 * @description Alias for a generated CouchDB index request
 * @summary Re-exports `CreateIndexRequest` under a shorter name for Fabric index artifacts.
 * @typedef {CreateIndexRequest} Index
 * @memberOf module:for-fabric.client
 */
export type Index = CreateIndexRequest;

function resolvePrimaryKeyField<M extends Model>(
  m: Constructor<M>,
  log: Logger
): string | undefined {
  try {
    return String(Model.pk(m));
  } catch {
    const message = `Skipping ${m.name} while extracting indexes: no primary key is defined`;
    log.verbose(message);
    return undefined;
  }
}

function withDefaultQueryPkTieBreaker(
  indexes: Index[],
  pkField: string
): Index[] {
  if (!pkField) {
    return indexes;
  }

  return indexes.map((index) => {
    const fields = (index as any)?.index?.fields;
    if (
      !index?.name ||
      typeof index.name !== "string" ||
      !index.name.includes("defaultQuery") ||
      !Array.isArray(fields) ||
      fields.length === 0
    ) {
      return index;
    }

    const sortedFields = fields.filter(
      (field: any) => typeof field === "object" && !Array.isArray(field)
    );
    if (sortedFields.length !== fields.length) {
      return index;
    }

    const hasPk = fields.some((field: any) => {
      if (!field || typeof field !== "object" || Array.isArray(field)) {
        return false;
      }
      return Object.prototype.hasOwnProperty.call(field, pkField);
    });

    if (hasPk) {
      return index;
    }

    const lastField = fields[fields.length - 1] as Record<string, any>;
    const lastDirection = String(
      Object.values(lastField || {})[0] || "asc"
    ).toLowerCase();
    const direction = lastDirection === "desc" ? "desc" : "asc";

    return Object.assign({}, index, {
      index: Object.assign({}, (index as any).index, {
        fields: [
          ...fields,
          {
            [pkField]: direction,
          },
        ],
      }),
    });
  });
}

function ensureDirectoryExistence(filePath: string) {
  const fs = require("fs");
  const path = require("path");
  const dirname: string = path.dirname(filePath);
  if (fs.existsSync(dirname)) {
    return true;
  }
  ensureDirectoryExistence(dirname);
  fs.mkdirSync(dirname);
}

/**
 * @description Generates validated CouchDB indexes for a Fabric model
 * @summary Calls `generateIndexes` for the model, appends the model's primary key as a tie-breaker to `defaultQuery` indexes that do not already include it (using the last field's sort direction), then validates the final declarations with `validateGeneratedIndexes`. Duplicate fields introduced by the PK tie-breaker or model metadata therefore fail fast with `IndexError` instead of producing an invalid index file.
 * @template M - The model type
 * @param {Constructor<M>} m - The model constructor to generate indexes for
 * @param {Logger} log - Logger used when the model has no resolvable primary key
 * @returns {Index[]} The validated generated index declarations
 * @throws {IndexError} When a generated index repeats a field after the PK tie-breaker is applied
 * @function generateModelIndexes
 * @memberOf module:for-fabric.client
 */
export function generateModelIndexes<M extends Model>(
  m: Constructor<M>,
  log: Logger
): Index[] {
  const indexes = generateIndexes([m]);
  const pkField = resolvePrimaryKeyField(m, log);
  const result = withDefaultQueryPkTieBreaker(indexes, pkField || "");
  validateGeneratedIndexes(result);
  return result;
}

export function generateModelDesignDocs<M extends Model>(
  m: Constructor<M>,
  accum?: Record<string, CouchDBDesignDoc>
): CouchDBDesignDoc[] {
  const views = generateViews([m]);
  const storage: Record<string, CouchDBDesignDoc> = accum || {};
  views.forEach((doc) => {
    storage[doc._id] = doc;
  });
  return views;
}

export function readModelFile(file: any) {
  const path = require("path");
  const filePath = path.resolve(file.parentPath, file.name);
  const exports = require(filePath);

  const values = Object.values(exports).filter((e) => {
    try {
      const m = new (e as Constructor)();
      return m instanceof Model;
    } catch {
      return false;
    }
  }) as ModelConstructor<any>[];
  return values;
}

export async function readModelFolders(
  ...folders: string[]
): Promise<ModelConstructor<any>[]> {
  const fs = require("fs");
  const path = require("path");

  const result: ModelConstructor<any>[] = [];

  for (const folder of folders) {
    const resolvedFolder = path.resolve(folder);
    const files = fs
      .readdirSync(resolvedFolder, {
        withFileTypes: true,
        recursive: true,
      })
      .filter((f: any) => f.isFile() && f.name.endsWith("js"));
    for (const file of files) {
      result.push(...readModelFile(file));
    }
  }
  return result;
}

export function writeIndexes(
  indexes: Index[],
  p: string = process.cwd(),
  collection?: string
) {
  const fs = require("fs");
  const path = require("path");

  indexes.forEach((index) => {
    const file = path.resolve(
      path.join(
        p,
        `./META-INF/statedb/couchdb/${collection ? `collections/${collection}/` : ""}indexes/${index.name}.json`
      )
    );
    ensureDirectoryExistence(file);
    fs.writeFileSync(file, JSON.stringify(index, undefined, 2));
  });
}

export function writeDesignDocs(
  designDocs: CouchDBDesignDoc[],
  p: string = process.cwd(),
  collection?: string
) {
  if (!designDocs.length) return;
  const fs = require("fs");
  const path = require("path");

  designDocs.forEach((doc) => {
    const docId = doc._id.replace(/^_design\//, "");
    const file = path.resolve(
      path.join(
        p,
        `./META-INF/statedb/couchdb/${collection ? `collections/${collection}/` : ""}design_docs/${docId}.json`
      )
    );
    ensureDirectoryExistence(file);
    const payload = { ...doc };
    delete payload._rev;
    fs.writeFileSync(file, JSON.stringify(payload, undefined, 2));
  });
}
