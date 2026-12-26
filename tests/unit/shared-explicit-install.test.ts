import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { it } from "@decaf-ts/for-testing";
import { Metadata } from "@decaf-ts/decoration";
import {
  Model,
  ModelArg,
  model,
  required,
} from "@decaf-ts/decorator-validation";
import { column, pk, table } from "@decaf-ts/core";
import { transient } from "@decaf-ts/db-decorators";
import {
  chaincode,
  channel,
  contract,
  mirror,
  ownedBy,
  privateData,
  sharedData,
  submission,
  transactionId,
} from "../../src/shared/decorators";
import {
  FOR_FABRIC_EXTENSION,
  installFabricShared,
  uninstallFabricShared,
} from "../../src/shared/extensions";
import {
  chaincodeOf,
  channelOf,
  collectionsFor,
  contractOf,
  isPrivate,
  isShared,
  mirrored,
  mirroredAt,
  ownerOf,
  submissionOf,
} from "../../src/shared/introspection";
import { PACKAGE_NAME, VERSION } from "../../src/version";

const MODEL_STATICS = [
  "isPrivate",
  "isShared",
  "mirrored",
  "ownerOf",
  "mirroredAt",
  "collectionsFor",
  "chaincodeOf",
  "contractOf",
  "channelOf",
  "submissionOf",
] as const;

const MODEL_PROTOTYPE_METHODS = ["isShared", "isPrivate"] as const;

const FREE_FUNCTIONS = [
  "isPrivate",
  "isShared",
  "mirrored",
  "ownerOf",
  "mirroredAt",
  "collectionsFor",
  "chaincodeOf",
  "contractOf",
  "channelOf",
  "submissionOf",
] as const;

const FREE_FUNCTIONS_MAP = {
  isPrivate,
  isShared,
  mirrored,
  ownerOf,
  mirroredAt,
  collectionsFor,
  chaincodeOf,
  contractOf,
  channelOf,
  submissionOf,
};

const EXPECTED_KEYS = [
  ...MODEL_STATICS.map((name) => `static:Model.${name}`),
  ...MODEL_PROTOTYPE_METHODS.map((name) => `prototype:Model.${name}`),
].sort();

const STATICS_SOURCE = JSON.stringify([...MODEL_STATICS]);
const PROTOTYPE_SOURCE = JSON.stringify([...MODEL_PROTOTYPE_METHODS]);
const FREE_SOURCE = JSON.stringify([...FREE_FUNCTIONS]);

const PACKAGE_ROOT = resolve(__dirname, "../..");

type ModuleKind = "esm" | "cjs";

function staticTypesExpression(name: string): string {
  return `const ${name} = Object.fromEntries(${STATICS_SOURCE}.map((key) => [key, typeof Model[key]]));`;
}

function prototypeTypesExpression(name: string): string {
  return `const ${name} = Object.fromEntries(${PROTOTYPE_SOURCE}.map((key) => [key, typeof Model.prototype[key]]));`;
}

function moduleScript(moduleKind: ModuleKind, withModelDeps = false): string {
  if (moduleKind === "esm") {
    const entry = pathToFileURL(
      resolve(PACKAGE_ROOT, "lib/esm/index.js")
    ).href;
    const lines = withModelDeps
      ? [
          'import { Metadata } from "@decaf-ts/decoration";',
          'import { Model, model } from "@decaf-ts/decorator-validation";',
          'import { pk, column } from "@decaf-ts/core";',
          'import { transient } from "@decaf-ts/db-decorators";',
          `import * as mod from ${JSON.stringify(entry)};`,
        ]
      : [
          'import { Metadata } from "@decaf-ts/decoration";',
          'import { Model } from "@decaf-ts/decorator-validation";',
          `import * as mod from ${JSON.stringify(entry)};`,
        ];
    return lines.join("\n");
  }
  const entry = resolve(PACKAGE_ROOT, "lib/cjs/index.cjs");
  const lines = withModelDeps
    ? [
        'const { Metadata } = require("@decaf-ts/decoration");',
        'const { Model, model } = require("@decaf-ts/decorator-validation");',
        'const { pk, column } = require("@decaf-ts/core");',
        'const { transient } = require("@decaf-ts/db-decorators");',
        `const mod = require(${JSON.stringify(entry)});`,
      ]
    : [
        'const { Metadata } = require("@decaf-ts/decoration");',
        'const { Model } = require("@decaf-ts/decorator-validation");',
        `const mod = require(${JSON.stringify(entry)});`,
      ];
  return lines.join("\n");
}

function runFreshProcess(
  moduleKind: ModuleKind,
  body: string,
  withModelDeps = false
): any {
  const script = [
    moduleScript(moduleKind, withModelDeps),
    body,
  ].join("\n");
  const args =
    moduleKind === "esm"
      ? ["--input-type=module", "-e", script]
      : ["-e", script];
  const output = execFileSync(process.execPath, args, {
    cwd: PACKAGE_ROOT,
    encoding: "utf8",
  });
  const line = output
    .split("\n")
    .find((entry) => entry.startsWith("__RESULT__"));
  if (!line) throw new Error(`Fresh process produced no result: ${output}`);
  return JSON.parse(line.slice("__RESULT__".length));
}

function undefinedMap(keys: readonly string[]): Record<string, string> {
  return Object.fromEntries(keys.map((key) => [key, "undefined"]));
}

function functionMap(keys: readonly string[]): Record<string, string> {
  return Object.fromEntries(keys.map((key) => [key, "function"]));
}

function freshImportProbe(moduleKind: ModuleKind) {
  return runFreshProcess(
    moduleKind,
    `
${staticTypesExpression("statics")}
${prototypeTypesExpression("prototype")}
const exports = {
  installFabricShared: typeof mod.installFabricShared,
  uninstallFabricShared: typeof mod.uninstallFabricShared,
  FOR_FABRIC_EXTENSION: mod.FOR_FABRIC_EXTENSION,
  freeFunctions: Object.fromEntries(${FREE_SOURCE}.map((key) => [key, typeof mod[key]])),
};
console.log("__RESULT__" + JSON.stringify({
  statics,
  prototype,
  exports,
  registered: Metadata.libraries()[mod.PACKAGE_NAME] ?? null,
  packageName: mod.PACKAGE_NAME,
  version: mod.VERSION,
}));
`
  );
}

function freshLifecycleProbe(moduleKind: ModuleKind) {
  return runFreshProcess(
    moduleKind,
    `
${staticTypesExpression("before")}
${prototypeTypesExpression("prototypeBefore")}
const versionOf = () => Metadata.libraries()[mod.PACKAGE_NAME] ?? null;
const versionBefore = versionOf();
const first = mod.installFabricShared();
const second = mod.installFabricShared();
const versionDuring = versionOf();
${staticTypesExpression("during")}
${prototypeTypesExpression("prototypeDuring")}
const handle = {
  sameHandle: first === second,
  name: first.name,
  extension: mod.FOR_FABRIC_EXTENSION,
  keys: first.keys
    .map((entry) => entry.kind + ":" + entry.target + "." + entry.key)
    .sort(),
};
mod.uninstallFabricShared();
${staticTypesExpression("after")}
${prototypeTypesExpression("prototypeAfter")}
const versionAfter = versionOf();
mod.uninstallFabricShared();
const reinstalled = mod.installFabricShared();
${staticTypesExpression("afterReinstall")}
const versionAfterReinstall = versionOf();
const reinstallHandle = {
  sameAsFirst: reinstalled === first,
  name: reinstalled.name,
};
mod.uninstallFabricShared();
${staticTypesExpression("final")}
const versionFinal = versionOf();
console.log(
  "__RESULT__" +
    JSON.stringify({
      before,
      prototypeBefore,
      versionBefore,
      during,
      prototypeDuring,
      versionDuring,
      handle,
      after,
      prototypeAfter,
      versionAfter,
      afterReinstall,
      versionAfterReinstall,
      reinstallHandle,
      final,
      versionFinal,
      version: mod.VERSION,
    })
);
`
  );
}

function freshDecoratorTriggerProbe(moduleKind: ModuleKind) {
  return runFreshProcess(
    moduleKind,
    `
const factories = {
  contract: () => mod.contract("fixture-contract"),
  chaincode: () => mod.chaincode("fixture-chaincode"),
  channel: () => mod.channel("fixture-channel"),
  submission: () => mod.submission("legacy"),
  ownedBy: () => mod.ownedBy(),
  transactionId: () => mod.transactionId(),
  mirror: () => mod.mirror("mirror-collection", "Org1MSP"),
  privateData: () => mod.privateData("private-collection"),
  sharedData: () => mod.sharedData("shared-collection"),
};
const results = {};
for (const [name, invoke] of Object.entries(factories)) {
  mod.uninstallFabricShared();
  const beforeInstalled = typeof Model.ownerOf === "function";
  invoke();
  results[name] = {
    beforeInstalled,
    ownerOf: typeof Model.ownerOf,
    isSharedPrototype: typeof Model.prototype.isShared,
    sameInstalledHandle:
      mod.installFabricShared() === mod.installFabricShared(),
  };
}
mod.uninstallFabricShared();
console.log("__RESULT__" + JSON.stringify(results));
`
  );
}

function freshFreeFunctionsProbe(moduleKind: ModuleKind) {
  return runFreshProcess(
    moduleKind,
    `
mod.uninstallFabricShared();
${staticTypesExpression("before")}
mod.installFabricShared();
class Base extends Model {
  constructor(arg) {
    super(arg);
  }
}
pk({ type: String })(Base.prototype, "id");
column()(Base.prototype, "publicField");
transient()(Base.prototype, "cache");
mod.chaincode("fixture-chaincode")(Base);
mod.contract("fixture-contract")(Base);
mod.channel("fixture-channel")(Base);
mod.submission("legacy")(Base);
mod.mirror("mirror-collection", "Org1MSP")(Base);
mod.privateData("private-collection")(Base.prototype, "secret");
mod.sharedData("shared-collection")(Base.prototype, "note");
mod.ownedBy()(Base.prototype, "ownedBy");
const FabricFixture = model()(Base);
const instance = new FabricFixture();
Object.assign(instance, {
  id: "1",
  publicField: "public",
  cache: "cached",
  secret: "secret",
  note: "shared-note",
  ownedBy: "Org1MSP",
});
mod.uninstallFabricShared();
${staticTypesExpression("after")}
${prototypeTypesExpression("prototypeAfter")}
const result = {
  before,
  after,
  prototypeAfter,
  chaincode: mod.chaincodeOf(FabricFixture, {}),
  contract: mod.contractOf(FabricFixture, {}),
  channel: mod.channelOf(FabricFixture, {}),
  submission: mod.submissionOf(FabricFixture, {}),
  owner: mod.ownerOf(instance),
  mirrored: !!mod.mirrored(FabricFixture),
  mirroredMsp: mod.mirroredAt(FabricFixture).mspId,
  isPrivate: mod.isPrivate(FabricFixture),
  isShared: mod.isShared(FabricFixture),
  collections: mod.collectionsFor(FabricFixture),
  segregated: instance.segregate(),
  instanceIsPrivate: typeof instance.isPrivate,
};
console.log("__RESULT__" + JSON.stringify(result));
`,
    true
  );
}

@table("explicit_install_fabric_fixture")
@model()
@chaincode("fixture-chaincode")
@contract("fixture-contract")
@channel("fixture-channel")
@submission("legacy")
@mirror("mirror-collection", "Org1MSP")
class FabricSharedFixture extends Model {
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

  @ownedBy()
  ownedBy!: string;

  constructor(arg?: ModelArg<FabricSharedFixture>) {
    super(arg);
  }
}

@table("explicit_install_plain_fixture")
@model()
class PlainFixture extends Model {
  @pk()
  id!: string;

  @column()
  publicField!: string;

  constructor(arg?: ModelArg<PlainFixture>) {
    super(arg);
  }
}

@table("explicit_install_segregation_fixture")
@model()
class SegregationFixture extends Model {
  @pk()
  id!: string;

  @column()
  publicField!: string;

  @transient()
  cache?: string;

  @privateData("private-collection")
  secret?: string;

  @sharedData("shared-collection")
  note?: string;

  constructor(arg?: ModelArg<SegregationFixture>) {
    super(arg);
  }
}

function createFabricFixture(): FabricSharedFixture {
  return new FabricSharedFixture({
    id: "1",
    publicField: "public",
    cache: "cached",
    secret: "secret",
    note: "shared-note",
    ownedBy: "Org1MSP",
  });
}

const DECORATOR_FACTORIES: Array<[string, () => unknown]> = [
  ["contract", () => contract("fixture-contract")],
  ["chaincode", () => chaincode("fixture-chaincode")],
  ["channel", () => channel("fixture-channel")],
  ["submission", () => submission("legacy")],
  ["ownedBy", () => ownedBy()],
  ["transactionId", () => transactionId()],
  ["mirror", () => mirror("mirror-collection", "Org1MSP")],
  ["privateData", () => privateData("private-collection")],
  ["sharedData", () => sharedData("shared-collection")],
];

describe("for-fabric explicit-install contract", () => {
  beforeEach(() => {
    uninstallFabricShared();
  });

  afterAll(() => {
    installFabricShared();
  });

  it("leaves Fabric statics and prototype methods uninstalled while exposing free functions", () => {
    for (const name of MODEL_STATICS) {
      expect((Model as any)[name]).toBeUndefined();
    }
    for (const name of MODEL_PROTOTYPE_METHODS) {
      expect((Model.prototype as any)[name]).toBeUndefined();
    }
    for (const name of FREE_FUNCTIONS) {
      expect(typeof (FREE_FUNCTIONS_MAP as any)[name]).toBe("function");
    }
    expect(FOR_FABRIC_EXTENSION).toBe("@decaf-ts/for-fabric");
  });

  it("free functions read Fabric metadata without installed statics", () => {
    const instance = createFabricFixture();

    expect((Model as any).ownerOf).toBeUndefined();
    expect((Model.prototype as any).isShared).toBeUndefined();
    expect(typeof (instance as any).isShared).toBe("undefined");

    expect(isPrivate(FabricSharedFixture)).toBe(true);
    expect(isShared(FabricSharedFixture)).toBe(true);
    expect(isPrivate(PlainFixture)).toBe(false);
    expect(isShared(PlainFixture)).toBe(false);
    expect(mirrored(FabricSharedFixture)).toBeTruthy();
    expect(mirroredAt(FabricSharedFixture)?.mspId).toBe("Org1MSP");
    expect(mirroredAt(instance)?.mspId).toBe("Org1MSP");
    expect(ownerOf(instance)).toBe("Org1MSP");
    expect(collectionsFor(FabricSharedFixture)).toEqual({
      privateCols: ["private-collection"],
      sharedCols: ["shared-collection"],
    });
    expect(chaincodeOf(FabricSharedFixture as any, {} as any)).toBe(
      "fixture-chaincode"
    );
    expect(contractOf(FabricSharedFixture as any, {} as any)).toBe(
      "fixture-contract"
    );
    expect(channelOf(FabricSharedFixture as any, {} as any)).toBe(
      "fixture-channel"
    );
    expect(submissionOf(FabricSharedFixture as any, {} as any)).toBe("legacy");
  });

  it("installs all Fabric statics and prototype methods with an idempotent handle", () => {
    const first = installFabricShared();
    const second = installFabricShared();

    expect(second).toBe(first);
    expect(first.name).toBe(FOR_FABRIC_EXTENSION);
    expect(Metadata.libraries()[PACKAGE_NAME]).toBe(VERSION);
    expect(
      first.keys
        .map((entry) => `${entry.kind}:${entry.target}.${entry.key}`)
        .sort()
    ).toEqual(EXPECTED_KEYS);
    expect(first.keys).toHaveLength(
      MODEL_STATICS.length + MODEL_PROTOTYPE_METHODS.length
    );

    for (const name of MODEL_STATICS) {
      expect((Model as any)[name]).toBe((FREE_FUNCTIONS_MAP as any)[name]);
    }
    for (const name of MODEL_PROTOTYPE_METHODS) {
      expect(typeof (Model.prototype as any)[name]).toBe("function");
    }

    const instance = createFabricFixture();
    expect(instance.isPrivate()).toBe(true);
    expect(instance.isShared()).toBe(true);
    expect(new PlainFixture({ id: "2", publicField: "public" }).isPrivate()).toBe(
      false
    );
    expect(Model.ownerOf(instance)).toBe("Org1MSP");
  });

  it("removes all Fabric statics and prototype methods on uninstall and reinstalls a fresh handle", () => {
    const first = installFabricShared();

    uninstallFabricShared();
    for (const name of MODEL_STATICS) {
      expect((Model as any)[name]).toBeUndefined();
    }
    for (const name of MODEL_PROTOTYPE_METHODS) {
      expect((Model.prototype as any)[name]).toBeUndefined();
    }
    expect(() => uninstallFabricShared()).not.toThrow();
    expect(Metadata.libraries()[PACKAGE_NAME]).toBe(VERSION);

    const reinstalled = installFabricShared();
    expect(reinstalled).not.toBe(first);
    expect(reinstalled.name).toBe(FOR_FABRIC_EXTENSION);
    for (const name of MODEL_STATICS) {
      expect(typeof (Model as any)[name]).toBe("function");
    }
    for (const name of MODEL_PROTOTYPE_METHODS) {
      expect(typeof (Model.prototype as any)[name]).toBe("function");
    }
  });

  for (const [name, invoke] of DECORATOR_FACTORIES) {
    it(`${name} decorator factory triggers idempotent installation`, () => {
      uninstallFabricShared();
      expect((Model as any).ownerOf).toBeUndefined();

      invoke();

      for (const staticName of MODEL_STATICS) {
        expect(typeof (Model as any)[staticName]).toBe("function");
      }
      for (const methodName of MODEL_PROTOTYPE_METHODS) {
        expect(typeof (Model.prototype as any)[methodName]).toBe("function");
      }
      const handle = installFabricShared();
      expect(installFabricShared()).toBe(handle);
      expect(handle.name).toBe(FOR_FABRIC_EXTENSION);
    });
  }

  it("registers the fabric segregation classifier and keeps its buckets after uninstall", () => {
    installFabricShared();
    const instance = new SegregationFixture({
      id: "1",
      publicField: "public",
      cache: "cached",
      secret: "secret",
      note: "shared-note",
    });

    const result = instance.segregate() as any;
    expect(Object.keys(result).sort()).toEqual([
      "model",
      "privates",
      "public",
      "shared",
      "transient",
    ]);
    expect(result.model).toBeInstanceOf(SegregationFixture);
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
    expect(result.public).toEqual({ id: "1", publicField: "public" });
    expect(result.privates).toEqual({ secret: "secret" });
    expect(result.shared).toEqual({ note: "shared-note" });

    uninstallFabricShared();
    for (const name of MODEL_STATICS) {
      expect((Model as any)[name]).toBeUndefined();
    }

    const afterUninstall = Model.segregate(instance) as any;
    expect(afterUninstall.public).toEqual({ id: "1", publicField: "public" });
    expect(afterUninstall.privates).toEqual({ secret: "secret" });
    expect(afterUninstall.shared).toEqual({ note: "shared-note" });
  });

  for (const moduleKind of ["esm", "cjs"] as const) {
    it(`built ${moduleKind} entry import-only does not install Fabric statics or prototype methods`, () => {
      const result = freshImportProbe(moduleKind);

      expect(result.statics).toEqual(undefinedMap(MODEL_STATICS));
      expect(result.prototype).toEqual(undefinedMap(MODEL_PROTOTYPE_METHODS));
      expect(result.registered).toBeNull();
      expect(result.packageName).toBe("@decaf-ts/for-fabric");
      expect(result.version).toBeTruthy();
      expect(result.exports).toEqual({
        installFabricShared: "function",
        uninstallFabricShared: "function",
        FOR_FABRIC_EXTENSION: "@decaf-ts/for-fabric",
        freeFunctions: functionMap(FREE_FUNCTIONS),
      });
    });

    it(`built ${moduleKind} entry install/uninstall lifecycle is idempotent`, () => {
      const result = freshLifecycleProbe(moduleKind);
      const undefinedStatics = undefinedMap(MODEL_STATICS);
      const functionStatics = functionMap(MODEL_STATICS);
      const undefinedPrototype = undefinedMap(MODEL_PROTOTYPE_METHODS);
      const functionPrototype = functionMap(MODEL_PROTOTYPE_METHODS);

      expect(result.before).toEqual(undefinedStatics);
      expect(result.prototypeBefore).toEqual(undefinedPrototype);
      expect(result.versionBefore).toBeNull();
      expect(result.during).toEqual(functionStatics);
      expect(result.prototypeDuring).toEqual(functionPrototype);
      expect(result.versionDuring).toBe(result.version);
      expect(result.handle).toEqual({
        sameHandle: true,
        name: "@decaf-ts/for-fabric",
        extension: "@decaf-ts/for-fabric",
        keys: EXPECTED_KEYS,
      });
      expect(result.after).toEqual(undefinedStatics);
      expect(result.prototypeAfter).toEqual(undefinedPrototype);
      expect(result.versionAfter).toBe(result.version);
      expect(result.afterReinstall).toEqual(functionStatics);
      expect(result.versionAfterReinstall).toBe(result.version);
      expect(result.reinstallHandle).toEqual({
        sameAsFirst: false,
        name: "@decaf-ts/for-fabric",
      });
      expect(result.final).toEqual(undefinedStatics);
      expect(result.versionFinal).toBe(result.version);
    });

    it(`built ${moduleKind} entry installs from every Fabric decorator factory`, () => {
      const result = freshDecoratorTriggerProbe(moduleKind);

      expect(Object.keys(result).sort()).toEqual(
        DECORATOR_FACTORIES.map(([name]) => name).sort()
      );
      for (const [name, entry] of Object.entries(result)) {
        expect({ factory: name, ...(entry as Record<string, unknown>) }).toEqual({
          factory: name,
          beforeInstalled: false,
          ownerOf: "function",
          isSharedPrototype: "function",
          sameInstalledHandle: true,
        });
      }
    });

    it(`built ${moduleKind} entry free functions work without statics and classifier buckets persist after uninstall`, () => {
      const result = freshFreeFunctionsProbe(moduleKind);

      expect(result.before).toEqual(undefinedMap(MODEL_STATICS));
      expect(result.after).toEqual(undefinedMap(MODEL_STATICS));
      expect(result.prototypeAfter).toEqual(
        undefinedMap(MODEL_PROTOTYPE_METHODS)
      );
      expect(result.chaincode).toBe("fixture-chaincode");
      expect(result.contract).toBe("fixture-contract");
      expect(result.channel).toBe("fixture-channel");
      expect(result.submission).toBe("legacy");
      expect(result.owner).toBe("Org1MSP");
      expect(result.mirrored).toBe(true);
      expect(result.mirroredMsp).toBe("Org1MSP");
      expect(result.isPrivate).toBe(true);
      expect(result.isShared).toBe(true);
      expect(result.collections).toEqual({
        privateCols: ["private-collection"],
        sharedCols: ["shared-collection"],
      });
      expect(result.segregated).toEqual({
        model: { id: "1", publicField: "public", ownedBy: "Org1MSP" },
        transient: { cache: "cached", secret: "secret", note: "shared-note" },
        public: { id: "1", publicField: "public", ownedBy: "Org1MSP" },
        privates: { secret: "secret" },
        shared: { note: "shared-note" },
      });
      expect(result.instanceIsPrivate).toBe("undefined");
    });
  }
});
