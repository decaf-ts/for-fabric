import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { it } from "@decaf-ts/for-testing";
import { Metadata, uses } from "@decaf-ts/decoration";
import { Model, model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { column, pk } from "@decaf-ts/core";
import * as shared from "../../src/shared";
import * as version from "../../src/version";
import {
  chaincode,
  channel,
  contract,
  FabricFlavour,
  mirror,
  ownedBy,
  privateData,
  sharedData,
  submission,
} from "../../src/shared";

const PACKAGE_ROOT = resolve(__dirname, "../..");
const PACKAGE_VERSION = JSON.parse(
  readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")
).version as string;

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

const PROTOTYPE_STATICS = ["isShared", "isPrivate"] as const;

const REMOVED_FREE_FUNCTIONS = [
  "isPrivate",
  "isShared",
  "mirrored",
  "mirroredAt",
  "ownerOf",
  "collectionsFor",
  "chaincodeOf",
  "contractOf",
  "channelOf",
  "submissionOf",
] as const;

const REMOVED_INSTALL_EXPORTS = [
  "installFabricShared",
  "uninstallFabricShared",
  "FOR_FABRIC_EXTENSION",
] as const;

const EXPECTED_SIDE_EFFECTS = [
  "./lib/esm/contracts/bootstrap.js",
  "./lib/cjs/contracts/bootstrap.cjs",
  "./lib/esm/contracts/fabric-overrides.js",
  "./lib/cjs/contracts/fabric-overrides.cjs",
  "./lib/esm/shared/overrides/index.js",
  "./lib/cjs/shared/overrides/index.cjs",
  "./lib/esm/shared/overrides/overrides.js",
  "./lib/cjs/shared/overrides/overrides.cjs",
  "./lib/esm/shared/index.js",
  "./lib/cjs/shared/index.cjs",
  "./lib/esm/version.js",
  "./lib/cjs/version.cjs",
];

type ModuleKind = "esm" | "cjs";

function runFreshProcess(moduleKind: ModuleKind, script: string): any {
  const args =
    moduleKind === "esm"
      ? ["--input-type=module", "-e", script]
      : ["-e", script];
  const output = execFileSync(process.execPath, args, {
    cwd: PACKAGE_ROOT,
    encoding: "utf8",
  });
  return JSON.parse(output.trim());
}

function absolute(kind: ModuleKind, relative: string): string {
  const file = resolve(
    PACKAGE_ROOT,
    kind === "esm"
      ? relative.replace(/\.cjs$/, ".js")
      : relative.replace(/\.js$/, ".cjs")
  );
  return kind === "esm" ? pathToFileURL(file).href : file;
}

function freshSharedProbe(moduleKind: ModuleKind) {
  const header =
    moduleKind === "esm"
      ? [
          'import { Metadata } from "@decaf-ts/decoration";',
          'import { Model, model } from "@decaf-ts/decorator-validation";',
          `import * as mod from ${JSON.stringify(
            absolute(moduleKind, "lib/esm/shared/index.js")
          )};`,
        ]
      : [
          'const { Metadata } = require("@decaf-ts/decoration");',
          'const { Model, model } = require("@decaf-ts/decorator-validation");',
          `const mod = require(${JSON.stringify(
            absolute(moduleKind, "lib/cjs/shared/index.cjs")
          )});`,
        ];
  return runFreshProcess(
    moduleKind,
    [
      ...header,
      `
class FabricProbeModel extends Model { constructor(arg) { super(arg); } }
mod.mirror("mirror-col", "Org1MSP")(FabricProbeModel);
mod.chaincode("probe-chaincode")(FabricProbeModel);
mod.channel("probe-channel")(FabricProbeModel);
mod.contract("probe-contract")(FabricProbeModel);
mod.submission("legacy")(FabricProbeModel);
mod.privateData("private-collection")(FabricProbeModel.prototype, "secret");
mod.sharedData("shared-collection")(FabricProbeModel.prototype, "note");
mod.ownedBy()(FabricProbeModel.prototype, "owner");
const Probe = model()(FabricProbeModel);
const instance = new Probe({ secret: "s", note: "n", owner: "org1", publicField: "p" });
const seg = Model.segregate(instance);
console.log(JSON.stringify({
  modelStatics: Object.fromEntries(${JSON.stringify(MODEL_STATICS)}.map((name) => [name, typeof Model[name]])),
  prototypeStatics: Object.fromEntries(${JSON.stringify(PROTOTYPE_STATICS)}.map((name) => [name, typeof Model.prototype[name]])),
  removedFree: Object.fromEntries(${JSON.stringify(REMOVED_FREE_FUNCTIONS)}.map((name) => [name, typeof mod[name]])),
  removedInstall: Object.fromEntries(${JSON.stringify(REMOVED_INSTALL_EXPORTS)}.map((name) => [name, typeof mod[name]])),
  behavior: {
    isPrivate: Model.isPrivate(Probe),
    isShared: Model.isShared(Probe),
    instanceIsPrivate: instance.isPrivate(),
    instanceIsShared: instance.isShared(),
    mirrored: !!Model.mirrored(Probe),
    mirroredAt: typeof Model.mirroredAt(Probe),
    ownerOf: Model.ownerOf(instance),
    collectionsFor: Model.collectionsFor(Probe),
    chaincodeOf: Model.chaincodeOf(Probe),
    channelOf: Model.channelOf(Probe),
    contractOf: Model.contractOf(Probe),
    submissionOf: Model.submissionOf(Probe),
  },
  segregates: {
    hasPublic: "public" in seg,
    hasPrivates: "privates" in seg,
    hasShared: "shared" in seg,
    privateSecret: seg.privates && seg.privates.secret,
    sharedNote: seg.shared && seg.shared.note,
  },
}));
`,
    ].join("\n")
  );
}

function freshRootProbe(moduleKind: ModuleKind) {
  const header =
    moduleKind === "esm"
      ? [
          'import { Metadata } from "@decaf-ts/decoration";',
          `import * as mod from ${JSON.stringify(
            absolute(moduleKind, "lib/esm/index.js")
          )};`,
        ]
      : [
          'const { Metadata } = require("@decaf-ts/decoration");',
          `const mod = require(${JSON.stringify(
            absolute(moduleKind, "lib/cjs/index.cjs")
          )});`,
        ];
  return runFreshProcess(
    moduleKind,
    [
      ...header,
      `
console.log(JSON.stringify({
  packageName: mod.PACKAGE_NAME,
  version: mod.VERSION,
  library: Metadata.libraries()[mod.PACKAGE_NAME] ?? null,
  removedFree: Object.fromEntries(${JSON.stringify(REMOVED_FREE_FUNCTIONS)}.map((name) => [name, typeof mod[name]])),
  removedInstall: Object.fromEntries(${JSON.stringify(REMOVED_INSTALL_EXPORTS)}.map((name) => [name, typeof mod[name]])),
}));
`,
    ].join("\n")
  );
}

@uses(FabricFlavour)
@model()
@submission("legacy")
@contract("probe-contract")
@channel("probe-channel")
@chaincode("probe-chaincode")
@mirror("mirror-col", "Org1MSP")
class LocalFabricProbeModel extends Model {
  @pk()
  id!: string;

  @column()
  @required()
  publicField!: string;

  @privateData("private-collection")
  secret?: string;

  @sharedData("shared-collection")
  note?: string;

  @ownedBy()
  owner?: string;

  constructor(arg?: ModelArg<LocalFabricProbeModel>) {
    super(arg);
  }
}

describe("for-fabric import-time contract", () => {
  it("registers the library on version import and restores Fabric statics on shared import", () => {
    expect(Metadata.libraries()[version.PACKAGE_NAME]).toBe(version.VERSION);
    for (const name of MODEL_STATICS) {
      expect(typeof (Model as any)[name]).toBe("function");
    }
    for (const name of PROTOTYPE_STATICS) {
      expect(typeof (Model.prototype as any)[name]).toBe("function");
    }
  });

  it("removes free-function and install exports from shared", () => {
    for (const name of REMOVED_FREE_FUNCTIONS) {
      expect((shared as any)[name]).toBeUndefined();
    }
    for (const name of REMOVED_INSTALL_EXPORTS) {
      expect((shared as any)[name]).toBeUndefined();
    }
  });

  it("restores Fabric statics and registers the fabric segregation classifier on import", () => {
    const instance = new LocalFabricProbeModel({
      id: "1",
      publicField: "p",
      secret: "s",
      note: "n",
      owner: "org1",
    });

    expect(Model.isPrivate(LocalFabricProbeModel)).toBe(true);
    expect(Model.isShared(LocalFabricProbeModel)).toBe(true);
    expect(instance.isPrivate()).toBe(true);
    expect(instance.isShared()).toBe(true);
    expect(Model.mirrored(LocalFabricProbeModel)).toBeTruthy();
    expect(Model.mirroredAt(LocalFabricProbeModel)).toBeDefined();
    expect(Model.ownerOf(instance)).toBe("org1");
    expect(Model.collectionsFor(LocalFabricProbeModel)).toEqual({
      privateCols: ["private-collection"],
      sharedCols: ["shared-collection"],
    });
    expect(Model.chaincodeOf(LocalFabricProbeModel)).toBe("probe-chaincode");
    expect(Model.channelOf(LocalFabricProbeModel)).toBe("probe-channel");
    expect(Model.contractOf(LocalFabricProbeModel)).toBe("probe-contract");
    expect(Model.submissionOf(LocalFabricProbeModel)).toBe("legacy");

    const seg = Model.segregate(instance) as any;
    expect(seg.public).toBeDefined();
    expect(seg.privates.secret).toBe("s");
    expect(seg.shared.note).toBe("n");
  });

  it("deletes the removed extension/introspection sources and stale explicit-install test", () => {
    for (const relative of [
      "src/shared/extensions.ts",
      "src/shared/introspection.ts",
      "tests/unit/shared-explicit-install.test.ts",
    ]) {
      expect(existsSync(resolve(PACKAGE_ROOT, relative))).toBe(false);
    }
  });

  it("preserves the uncommitted FabricContractStatement aggregation override and test", () => {
    const source = readFileSync(
      resolve(PACKAGE_ROOT, "src/contracts/FabricContractStatement.ts"),
      "utf8"
    );
    expect(source).toContain("supportsViewAggregation");
    expect(source).toContain("Model.collectionsFor");
    expect(
      existsSync(
        resolve(
          PACKAGE_ROOT,
          "tests/unit/contracts-fabric-statement-aggregation.test.ts"
        )
      )
    ).toBe(true);
  });

  it("declares truthful sideEffects entries backed by source and built outputs", () => {
    const pkg = JSON.parse(
      readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")
    );
    expect(Array.isArray(pkg.sideEffects)).toBe(true);
    const sideEffects: string[] = pkg.sideEffects;
    for (const expected of EXPECTED_SIDE_EFFECTS) {
      expect(sideEffects).toContain(expected);
    }
    for (const entryPath of sideEffects) {
      const rel = entryPath.replace(/^\.\/lib\/(esm|cjs)\//, "");
      const sourceBase = rel.replace(/\.(js|cjs)$/, "");
      expect(
        [`src/${sourceBase}.ts`, `src/${sourceBase}/index.ts`].some((p) =>
          existsSync(resolve(PACKAGE_ROOT, p))
        )
      ).toBe(true);
    }
  });

  for (const moduleKind of ["esm", "cjs"] as const) {
    it(`restores Fabric statics, classifier and removes removed exports on a fresh ${moduleKind} shared import`, () => {
      const result = freshSharedProbe(moduleKind);

      expect(result.modelStatics).toEqual(
        Object.fromEntries(MODEL_STATICS.map((name) => [name, "function"]))
      );
      expect(result.prototypeStatics).toEqual(
        Object.fromEntries(PROTOTYPE_STATICS.map((name) => [name, "function"]))
      );
      for (const name of REMOVED_FREE_FUNCTIONS) {
        expect(result.removedFree[name]).toBe("undefined");
      }
      for (const name of REMOVED_INSTALL_EXPORTS) {
        expect(result.removedInstall[name]).toBe("undefined");
      }
      expect(result.behavior).toEqual({
        isPrivate: true,
        isShared: true,
        instanceIsPrivate: true,
        instanceIsShared: true,
        mirrored: true,
        mirroredAt: "object",
        ownerOf: "org1",
        collectionsFor: {
          privateCols: ["private-collection"],
          sharedCols: ["shared-collection"],
        },
        chaincodeOf: "probe-chaincode",
        channelOf: "probe-channel",
        contractOf: "probe-contract",
        submissionOf: "legacy",
      });
      expect(result.segregates).toEqual({
        hasPublic: true,
        hasPrivates: true,
        hasShared: true,
        privateSecret: "s",
        sharedNote: "n",
      });
    });

    it(`registers the library from a fresh ${moduleKind} root import`, () => {
      const result = freshRootProbe(moduleKind);
      expect(result.packageName).toBe("@decaf-ts/for-fabric");
      expect(result.version).toBe(PACKAGE_VERSION);
      expect(result.library).toBe(result.version);
      for (const name of REMOVED_FREE_FUNCTIONS) {
        expect(result.removedFree[name]).toBe("undefined");
      }
      for (const name of REMOVED_INSTALL_EXPORTS) {
        expect(result.removedInstall[name]).toBe("undefined");
      }
    });
  }
});
