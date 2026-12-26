import { it } from "@decaf-ts/for-testing";
describe("version module", () => {
  afterEach(() => {
    jest.dontMock("@decaf-ts/decoration");
    jest.resetModules();
    jest.clearAllMocks();
  });

  it("does not register version metadata on import", async () => {
    const registerLibrary = jest.fn();
    jest.doMock("@decaf-ts/decoration", () => ({
      __esModule: true,
      Metadata: { registerLibrary },
    }));

    const moduleExports = await import("../../src/version");
    const { Metadata } = await import("@decaf-ts/decoration");

    expect(moduleExports.VERSION).toBe("##VERSION##");
    expect(moduleExports.PACKAGE_NAME).toBe("##PACKAGE##");
    expect(Metadata.registerLibrary).not.toHaveBeenCalled();
  });

  it("installFabricShared registers the library version idempotently", async () => {
    const { Metadata } = await import("@decaf-ts/decoration");
    const moduleExports = await import("../../src/version");
    const { installFabricShared, uninstallFabricShared } = await import(
      "../../src/shared/extensions"
    );

    expect(
      Metadata.libraries()[moduleExports.PACKAGE_NAME]
    ).toBeUndefined();

    const first = installFabricShared();
    const second = installFabricShared();
    expect(second).toBe(first);
    expect(Metadata.libraries()[moduleExports.PACKAGE_NAME]).toBe(
      moduleExports.VERSION
    );

    uninstallFabricShared();
    expect(Metadata.libraries()[moduleExports.PACKAGE_NAME]).toBe(
      moduleExports.VERSION
    );
    uninstallFabricShared();
  });
});
