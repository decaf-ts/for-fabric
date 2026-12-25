import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/contracts/bootstrap";
import "../../src/contracts";
import "../../src/index";
import {
  Adapter,
  Context,
  pk,
  table,
  uuid,
  UUID,
} from "@decaf-ts/core";
import { DefaultFlavour } from "@decaf-ts/decoration";
import {
  model,
  Model,
  required,
} from "@decaf-ts/decorator-validation";
import type { ModelArg } from "@decaf-ts/decorator-validation";
import { enforceDBDecorators, OperationKeys } from "@decaf-ts/db-decorators";
import { Logging } from "@decaf-ts/logging";
import { uuidFromSeed } from "../../src/contracts/uuid";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decoratedContext() {
  return new Context().accumulate({
    allowGenerationOverride: false,
    logger: Logging.get(),
  });
}

describe("Fabric UUID global isolation", () => {
  it("leaves UUID.instance.generate synchronous and random after Fabric imports", async () => {
    const first = UUID.instance.generate("fixed-seed");
    const second = UUID.instance.generate("fixed-seed");

    expect(typeof first).toBe("string");
    expect(first).not.toBeInstanceOf(Promise);
    expect(first).toMatch(UUID_PATTERN);
    expect(second).toMatch(UUID_PATTERN);
    expect(first).not.toBe(second);
    expect(first).not.toBe(await uuidFromSeed("fixed-seed"));
  });

  it("keeps a default-flavour @uuid(seed) model random after Fabric imports", async () => {
    const previous = Adapter.currentFlavour;
    Adapter.setCurrent(DefaultFlavour);
    try {
      @table("default_uuid_after_fabric_imports")
      @model()
      class DefaultUuidModel extends Model {
        @pk()
        @uuid((m: DefaultUuidModel) => `default-seed:${m.name}`)
        id!: string;

        @required()
        name!: string;

        constructor(arg?: ModelArg<DefaultUuidModel>) {
          super(arg);
        }
      }

      const seed = "default-seed:alpha";
      const expectedDeterministic = await uuidFromSeed(seed);
      const first = new DefaultUuidModel({ name: "alpha" });
      const second = new DefaultUuidModel({ name: "alpha" });

      await enforceDBDecorators(
        {} as any,
        decoratedContext(),
        first,
        OperationKeys.CREATE,
        OperationKeys.ON
      );
      await enforceDBDecorators(
        {} as any,
        decoratedContext(),
        second,
        OperationKeys.CREATE,
        OperationKeys.ON
      );

      expect(first.id).toMatch(UUID_PATTERN);
      expect(second.id).toMatch(UUID_PATTERN);
      expect(first.id).not.toBe(expectedDeterministic);
      expect(second.id).not.toBe(expectedDeterministic);
      expect(first.id).not.toBe(second.id);
    } finally {
      Adapter.setCurrent(previous);
    }
  });

  it("registers Fabric DATE and UUID decorations on bootstrap before model evaluation without mutating defaults", async () => {
    await (jest as any).isolateModulesAsync(async () => {
      const core = await import("@decaf-ts/core");
      const decor = await import("@decaf-ts/decoration");
      const validation = await import("@decaf-ts/decorator-validation");
      const dbDecorators = await import("@decaf-ts/db-decorators");
      const logging = await import("@decaf-ts/logging");
      const { UUID, PersistenceKeys, pk, table, uuid, Context } = core;
      const { Decoration, DefaultFlavour, uses } = decor;
      const { date, model, Model, required } = validation;
      const { enforceDBDecorators, OperationKeys } = dbDecorators;
      const { FabricFlavour } = await import("../../src/shared/constants");
      const { uuidFromSeed } = await import("../../src/contracts/uuid");

      const originalGenerate = UUID.prototype.generate;
      const defaultBefore = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[DefaultFlavour]?.decorators;
      const fabricBefore = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[FabricFlavour];

      expect(fabricBefore).toBeUndefined();

      await import("../../src/contracts/bootstrap");

      const defaultAfter = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[DefaultFlavour]?.decorators;
      const fabricAfter = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[FabricFlavour];

      expect(fabricAfter).toBeDefined();
      expect(fabricAfter.decorators?.size).toBeGreaterThan(0);
      expect(defaultAfter).toBe(defaultBefore);
      expect(UUID.prototype.generate).toBe(originalGenerate);

      @uses(FabricFlavour)
      @table("isolated_fabric_uuid_date_model")
      @model()
      class IsolatedFabricModel extends Model {
        @pk()
        @uuid((m: IsolatedFabricModel) => `isolated:${m.name}`)
        id!: string;

        @required()
        name!: string;

        @date("yyyy-MM-dd")
        deliveredOn!: Date;

        constructor(arg?: ModelArg<IsolatedFabricModel>) {
          super(arg);
        }
      }

      const props = Reflect.getMetadata(
        "fabric:object-properties",
        IsolatedFabricModel.prototype
      );
      expect(props).toBeDefined();
      expect(props.deliveredOn).toEqual({ $ref: "string:date" });

      @model()
      class IsolatedDefaultDatedModel extends Model {
        @date("yyyy-MM-dd")
        deliveredOn?: Date;

        constructor(arg?: ModelArg<IsolatedDefaultDatedModel>) {
          super(arg);
        }
      }

      expect(
        Reflect.getOwnMetadata(
          "fabric:object-properties",
          IsolatedDefaultDatedModel.prototype
        )
      ).toBeUndefined();

      const ctx = new Context().accumulate({
        allowGenerationOverride: false,
        logger: logging.Logging.get(),
      });
      const fabricModel = new IsolatedFabricModel({ name: "alpha" });
      await enforceDBDecorators(
        {} as any,
        ctx,
        fabricModel,
        OperationKeys.CREATE,
        OperationKeys.ON
      );

      expect(fabricModel.id).toBe(await uuidFromSeed("isolated:alpha"));

      @model()
      class IsolatedDefaultModel extends Model {
        @pk()
        @uuid((m: IsolatedDefaultModel) => `isolated-default:${m.name}`)
        id!: string;

        @required()
        name!: string;

        constructor(arg?: ModelArg<IsolatedDefaultModel>) {
          super(arg);
        }
      }

      const defaultModel = new IsolatedDefaultModel({ name: "alpha" });
      await enforceDBDecorators(
        {} as any,
        new Context().accumulate({
          allowGenerationOverride: false,
          logger: logging.Logging.get(),
        }),
        defaultModel,
        OperationKeys.CREATE,
        OperationKeys.ON
      );

      expect(defaultModel.id).toMatch(UUID_PATTERN);
      expect(defaultModel.id).not.toBe(
        await uuidFromSeed("isolated-default:alpha")
      );
    });
  });

  it("keeps default UUID behavior when only the contracts index is imported", async () => {
    await (jest as any).isolateModulesAsync(async () => {
      const core = await import("@decaf-ts/core");
      const decor = await import("@decaf-ts/decoration");
      const { UUID, PersistenceKeys } = core;
      const { Decoration, DefaultFlavour } = decor;

      const originalGenerate = UUID.prototype.generate;
      const defaultBefore = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[DefaultFlavour]?.decorators;

      await import("../../src/contracts");

      const defaultAfter = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[DefaultFlavour]?.decorators;

      expect(UUID.prototype.generate).toBe(originalGenerate);
      expect(defaultAfter).toBe(defaultBefore);
      expect(
        (Decoration as any).decorators?.[PersistenceKeys.UUID]?.[
          "hlf-fabric"
        ]
      ).toBeDefined();
      expect(typeof UUID.instance.generate("seed")).toBe("string");
      expect(UUID.instance.generate("seed")).toMatch(UUID_PATTERN);
    });
  });

  it("does not change default UUID behavior when only the root index is imported", async () => {
    await (jest as any).isolateModulesAsync(async () => {
      const core = await import("@decaf-ts/core");
      const decor = await import("@decaf-ts/decoration");
      const validation = await import("@decaf-ts/decorator-validation");
      const dbDecorators = await import("@decaf-ts/db-decorators");
      const logging = await import("@decaf-ts/logging");
      const { UUID, PersistenceKeys, pk, table, uuid, Context } = core;
      const { Decoration, DefaultFlavour } = decor;
      const { model, Model, required } = validation;
      const { enforceDBDecorators, OperationKeys } = dbDecorators;
      const { uuidFromSeed } = await import("../../src/contracts/uuid");

      const originalGenerate = UUID.prototype.generate;
      const defaultBefore = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[DefaultFlavour]?.decorators;

      await import("../../src/index");

      const defaultAfter = (Decoration as any).decorators?.[
        PersistenceKeys.UUID
      ]?.[DefaultFlavour]?.decorators;

      expect(UUID.prototype.generate).toBe(originalGenerate);
      expect(defaultAfter).toBe(defaultBefore);
      expect(
        (Decoration as any).decorators?.[PersistenceKeys.UUID]?.[
          "hlf-fabric"
        ]
      ).toBeUndefined();

      const first = UUID.instance.generate("seed");
      const second = UUID.instance.generate("seed");
      expect(typeof first).toBe("string");
      expect(first).toMatch(UUID_PATTERN);
      expect(first).not.toBe(second);

      @model()
      class RootIndexDefaultModel extends Model {
        @pk()
        @uuid((m: RootIndexDefaultModel) => `root-index:${m.name}`)
        id!: string;

        @required()
        name!: string;

        constructor(arg?: ModelArg<RootIndexDefaultModel>) {
          super(arg);
        }
      }

      const instance = new RootIndexDefaultModel({ name: "alpha" });
      await enforceDBDecorators(
        {} as any,
        new Context().accumulate({
          allowGenerationOverride: false,
          logger: logging.Logging.get(),
        }),
        instance,
        OperationKeys.CREATE,
        OperationKeys.ON
      );

      expect(instance.id).toMatch(UUID_PATTERN);
      expect(instance.id).not.toBe(await uuidFromSeed("root-index:alpha"));
    });
  });
});
