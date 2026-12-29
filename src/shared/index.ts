/**
 * @description Hyperledger Fabric Shared Module for Decaf-ts
 * @summary This module provides common logic to the client and contract sides of Hyperledger Fabric
 * @description Importing this barrel loads `./overrides` eagerly, which restores
 * the Fabric `Model` statics/prototype helpers and registers the `"fabric"`
 * segregation classifier at import time. Fabric shared decorator factories and
 * consumers rely on that static contract with no separate setup step.
 * `package.json#sideEffects` lists the shared override and index entries that
 * execute on import.
 * @namespace shared
 * @memberOf module:for-fabric
 */
import "./overrides";

export * from "./erc20";
export * from "./interfaces";
export * from "./model";
export * from "./overrides";
export * from "./ClientSerializer";
export * from "./constants";
export * from "./decorators";
export * from "./DeterministicSerializer";
export * from "./errors";
export * from "./events";
export * from "./fabric-types";
export * from "./math";
export * from "./SimpleDeterministicSerializer";
export * from "./types";
