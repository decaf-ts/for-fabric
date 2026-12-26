import {
  ExtensionInstallation,
  Metadata,
  registerExtensionPack,
} from "@decaf-ts/decoration";
import { PACKAGE_NAME, VERSION } from "../version";
import type { Constructor } from "@decaf-ts/decoration";
import { Model } from "@decaf-ts/decorator-validation";
import {
  registerSegregateClassifier,
  type SegregateClassifierContext,
} from "@decaf-ts/db-decorators";
import { FabricModelKeys } from "./constants";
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
} from "./introspection";

/**
 * @description Extension pack identifier for `@decaf-ts/for-fabric` shared runtime
 * @summary Name used when registering the Fabric shared extension pack with the decoration registry
 * @const FOR_FABRIC_EXTENSION
 * @memberOf module:for-fabric
 */
export const FOR_FABRIC_EXTENSION = "@decaf-ts/for-fabric";

let registration: ReturnType<typeof registerExtensionPack> | undefined;

let libraryRegistered = false;

/**
 * @description Registers the package version in decoration metadata
 * @summary Temporarily allows metadata re-registration, registers the package name and version, and restores the previous policy in a `finally` block so the global flag cannot leak when registration throws. Runs once per module instance.
 * @function registerLibraryVersion
 * @memberOf module:for-fabric
 */
function registerLibraryVersion(): void {
  if (libraryRegistered) return;
  Metadata.allowReregistration(true);
  try {
    Metadata.registerLibrary(PACKAGE_NAME, VERSION);
  } finally {
    Metadata.allowReregistration(false);
  }
  libraryRegistered = true;
}
let classifierRegistered = false;

const fabricSegregateClassifier = {
  buckets: ["public", "privates", "shared"],
  prepare: (model: any) => {
    const privateProperties = Metadata.get(
      model.constructor as any,
      FabricModelKeys.PRIVATE
    );
    const sharedProperties = Metadata.get(
      model.constructor as any,
      FabricModelKeys.SHARED
    );
    return {
      privateKeys: Object.keys(privateProperties || {}),
      sharedKeys: Object.keys(sharedProperties || {}),
    };
  },
  classify: (
    { property, value, isTransient }: SegregateClassifierContext,
    state: { privateKeys: string[]; sharedKeys: string[] }
  ) => {
    const prop = String(property);
    const isPrivateProp = state.privateKeys.includes(prop);
    const isSharedProp = state.sharedKeys.includes(prop);
    const buckets: Record<string, any> = {};
    if (!isTransient) buckets.public = value;
    if (isPrivateProp) buckets.privates = value;
    if (isSharedProp) buckets.shared = value;
    return Object.keys(buckets).length ? buckets : undefined;
  },
};

function modelIsShared<M extends Model>(this: M): boolean {
  return isShared(this.constructor as Constructor<M>);
}

function modelIsPrivate<M extends Model>(this: M): boolean {
  return isPrivate(this.constructor as Constructor<M>);
}

/**
 * @description Installs the Fabric shared extension pack
 * @summary Registers the package version, exposes the Fabric model introspection statics and prototype helpers, and registers the Fabric segregation classifier with `@decaf-ts/db-decorators`. Idempotent: repeated calls return the existing installation.
 * @returns {ExtensionInstallation} The active extension installation handle.
 * @function installFabricShared
 * @memberOf module:for-fabric
 */
export function installFabricShared(): ExtensionInstallation {
  registerLibraryVersion();
  if (!registration) {
    registration = registerExtensionPack({
      name: FOR_FABRIC_EXTENSION,
      statics: {
        Model: {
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
        },
      },
      prototype: {
        Model: {
          isShared: modelIsShared,
          isPrivate: modelIsPrivate,
        },
      },
    });
  }
  if (!classifierRegistered) {
    registerSegregateClassifier("fabric", fabricSegregateClassifier);
    classifierRegistered = true;
  }
  return registration.install({ Model });
}

/**
 * @description Uninstalls the Fabric shared extension pack
 * @summary Disposes the active installation and clears cached registration so a later install re-registers the extension.
 * @function uninstallFabricShared
 * @memberOf module:for-fabric
 */
export function uninstallFabricShared(): void {
  registration?.dispose();
  registration = undefined;
}
