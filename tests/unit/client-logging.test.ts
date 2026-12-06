import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import { LogLevel } from "@decaf-ts/logging";
import { FabricLogger } from "../../src/client/logging";

describe("FabricLogger", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("forwards enabled log messages to underlying logger", () => {
    const logger = new FabricLogger("FabricLoggerTest", {
      level: LogLevel.verbose,
    });
    const forwarded = jest
      .spyOn((logger as any).logger, "info")
      .mockImplementation(() => undefined);

    logger.info("publishing-info");

    expect(forwarded).toHaveBeenCalledWith(
      expect.stringContaining("publishing-info")
    );
  });

  it("drops messages below configured threshold", () => {
    const logger = new FabricLogger("FabricLoggerTest", {
      level: LogLevel.error,
    });
    const forwarded = jest
      .spyOn((logger as any).logger, "verbose")
      .mockImplementation(() => undefined);

    logger.verbose("too-verbose");

    expect(forwarded).not.toHaveBeenCalled();
  });

  it("routes actions to the inner logger action sink instead of console.log", () => {
    const logger = new FabricLogger("FabricLoggerTest", {
      level: LogLevel.info,
    });
    const action = jest
      .spyOn((logger as any).logger, "action")
      .mockImplementation(() => undefined);
    const consoleSpy = jest
      .spyOn(console, "log")
      .mockImplementation(() => undefined);

    logger.action("fabric-action", 123, { k: "v" });

    expect(action).toHaveBeenCalledWith("fabric-action", 123, { k: "v" });
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("preserves structured meta on severity records", () => {
    const logger = new FabricLogger("FabricLoggerTest", {
      level: LogLevel.info,
    });
    const forwarded = jest
      .spyOn((logger as any).logger, "info")
      .mockImplementation(() => undefined);

    logger.info("meta-msg", { k: "v" });

    expect(forwarded).toHaveBeenCalledWith(
      expect.stringContaining('"k":"v"')
    );
  });
});
