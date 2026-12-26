/**
 * @description Fabric chaincode bootstrap entrypoint
 * @summary Imports upstream decaf packages first, then the Fabric-specific overrides, then the shared overrides. This ordering contract guarantees that Fabric flavour decorators — including the `VALIDATION.DATE` extension and the Fabric-scoped UUID decoration registered by `registerFabricUuidDecoration` through `fabric-overrides` — are registered before any model is defined or evaluated. Preserve this order when adding imports.
 */
import "@decaf-ts/core";
import "@decaf-ts/decorator-validation";
import "@decaf-ts/db-decorators";
import "@decaf-ts/injectable-decorators";
import "@decaf-ts/transactional-decorators";
import "@decaf-ts/ui-decorators";
import "@decaf-ts/for-couchdb";

import "./fabric-overrides";
import "../shared/index";
import { installFabricShared } from "../shared/extensions";

installFabricShared();
