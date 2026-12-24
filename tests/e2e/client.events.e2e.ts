import { it } from "@decaf-ts/for-testing";
import { Model } from "@decaf-ts/decorator-validation";
import { OperationKeys } from "@decaf-ts/db-decorators";
import {
  FabricClientAdapter,
  FabricClientRepository,
} from "../../src/client";
import { Address } from "../../src/contract/Address";
import {
  SegregatedPrivateDocument,
  SegregatedSharedDocument,
} from "../../src/contract/models/SegregatedDocument";
import { OtherProductShared } from "../../src/contract/models/OtherProductShared";
import { generateGtin } from "../../src/contract/models/gtin";
import {
  createOrgAdapter,
  HEAVY_TIMEOUTS,
  repoFor,
  uniqueId,
  waitForCondition,
} from "./fabric.helpers";

jest.setTimeout(600000);

type ObservedEvent = {
  model: any;
  event: string;
  id: any;
  payload: any;
  args: any[];
};

type Subscription<M extends Model> = {
  repo: FabricClientRepository<M>;
  observer: { refresh: (...args: any[]) => void };
  unobserve: () => void;
  events: ObservedEvent[];
};

function extractPayload(args: any[]): any {
  if (!args.length) return undefined;
  if (args.length > 1) return args[0];
  const only = args[0];
  if (
    only &&
    typeof only === "object" &&
    typeof only.get === "function" &&
    typeof only.accumulate === "function"
  ) {
    return undefined;
  }
  return only;
}

async function waitForDispatch(adapter: FabricClientAdapter, label: string) {
  await waitForCondition(
    () => Boolean((adapter as any).dispatch?.initialized),
    (ready) => ready,
    { label, timeoutMs: 90000, intervalMs: 100 }
  );
}

async function settleClosedDispatch(adapter: FabricClientAdapter) {
  await waitForCondition(
    () => !(adapter as any).dispatch?.initialized,
    (closed) => closed,
    { label: "event dispatch close", timeoutMs: 30000, intervalMs: 100 }
  );
}

async function subscribe<M extends Model>(
  adapter: FabricClientAdapter,
  clazz: any,
  label: string
): Promise<Subscription<M>> {
  const events: ObservedEvent[] = [];
  const repo = repoFor<M>(adapter, clazz);
  const observer = {
    refresh: (model: any, event: string, id: any, ...args: any[]) => {
      events.push({
        model,
        event,
        id,
        payload: extractPayload(args),
        args,
      });
    },
  };
  const unobserve = repo.observe(observer as any);
  await waitForDispatch(adapter, `${label} event subscription`);
  return { repo, observer, unobserve, events };
}

async function waitForEvent(
  events: ObservedEvent[],
  predicate: (event: ObservedEvent) => boolean,
  label: string
) {
  await waitForCondition(
    () => events.slice(),
    (list) => list.some(predicate),
    { label, timeoutMs: 60000, intervalMs: 250 }
  );
}

function findEvent(
  events: ObservedEvent[],
  predicate: (event: ObservedEvent) => boolean
) {
  const match = events.find(predicate);
  if (!match)
    throw new Error(
      `Expected event not found. Observed: ${JSON.stringify(
        events.map((e) => ({
          model:
            typeof e.model === "string"
              ? e.model
              : typeof e.model === "function"
                ? e.model.name
                : Model.tableName(e.model),
          event: e.event,
          id: e.id,
        }))
      )}`
    );
  return match;
}

const isIdMatch = (eventId: any, id: any) => String(eventId) === String(id);

describe("for-fabric E2E: native contract → client events", () => {
  let orgaAdapter: FabricClientAdapter;
  let orgbAdapter: FabricClientAdapter;
  let orgcAdapter: FabricClientAdapter;

  beforeAll(async () => {
    orgaAdapter = await createOrgAdapter("orga");
    orgbAdapter = await createOrgAdapter("orgb");
    orgcAdapter = await createOrgAdapter("orgc");
  });

  afterAll(async () => {
    await orgcAdapter?.shutdown?.();
    await orgbAdapter?.shutdown?.();
    await orgaAdapter?.shutdown?.();
  });

  it("public data: delivers create/update/delete events and supports unsubscribe/re-subscribe", async () => {
    const sub = await subscribe<Address>(
      orgbAdapter,
      Address,
      "Address public events"
    );
    const createdIds: any[] = [];
    try {
      const city = uniqueId("EventCity");
      const created = await sub.repo.override(HEAVY_TIMEOUTS).create(
        new Address({
          city,
          street: "Event Street",
          number: 7,
        })
      );
      createdIds.push(created.id);

      await waitForEvent(
        sub.events,
        (e) =>
          e.model === Address &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, created.id),
        `Address create event for ${created.id}`
      );
      const createdEvent = findEvent(
        sub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, created.id)
      );
      expect(createdEvent.model).toBe(Address);
      expect(createdEvent.id).toBe(created.id);
      expect(createdEvent.payload).toEqual(
        expect.objectContaining({
          id: created.id,
          city,
          street: "Event Street",
          number: 7,
        })
      );

      const updatedCity = `${city}-updated`;
      await sub.repo.override(HEAVY_TIMEOUTS).update(
        new Address({
          ...created,
          city: updatedCity,
          street: "Event Street 2",
          number: 8,
        })
      );

      await waitForEvent(
        sub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, created.id),
        `Address update event for ${created.id}`
      );
      const updateEvent = findEvent(
        sub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, created.id)
      );
      expect(updateEvent.model).toBe(Address);
      expect(updateEvent.payload).toEqual(
        expect.objectContaining({
          id: created.id,
          city: updatedCity,
          street: "Event Street 2",
        })
      );

      await sub.repo.override(HEAVY_TIMEOUTS).delete(created.id);
      createdIds.pop();

      await waitForEvent(
        sub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, created.id),
        `Address delete event for ${created.id}`
      );
      const deleteEvent = findEvent(
        sub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, created.id)
      );
      expect(deleteEvent.model).toBe(Address);
      expect(deleteEvent.payload).toEqual(
        expect.objectContaining({ id: created.id })
      );

      const sequence = sub.events
        .filter(
          (e) =>
            isIdMatch(e.id, created.id) &&
            [
              OperationKeys.CREATE,
              OperationKeys.UPDATE,
              OperationKeys.DELETE,
            ].includes(e.event as any)
        )
        .map((e) => e.event);
      expect(sequence).toEqual([
        OperationKeys.CREATE,
        OperationKeys.UPDATE,
        OperationKeys.DELETE,
      ]);

      // Unsubscribe: events must stop arriving
      sub.unobserve();
      await waitForCondition(
        () => !(orgbAdapter as any).dispatch?.initialized,
        (closed) => closed,
        { label: "Address dispatch closed after unsubscribe", timeoutMs: 30000 }
      );

      const beforeUnsubscribe = sub.events.length;
      const unobserved = await sub.repo.override(HEAVY_TIMEOUTS).create(
        new Address({
          city: `${city}-unobserved`,
          street: "Hidden Street",
          number: 9,
        })
      );
      createdIds.push(unobserved.id);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(
        sub.events
          .slice(beforeUnsubscribe)
          .some((e) => isIdMatch(e.id, unobserved.id))
      ).toBe(false);

      // Re-subscribe: new events flow again
      const unobserveAgain = sub.repo.observe(sub.observer as any);
      sub.unobserve = unobserveAgain;
      await waitForDispatch(orgbAdapter, "Address re-subscription");

      const resubscribedCity = `${city}-resubscribed`;
      await sub.repo.override(HEAVY_TIMEOUTS).update(
        new Address({
          ...unobserved,
          city: resubscribedCity,
          street: "Resubscribed Street",
          number: 10,
        })
      );
      await waitForEvent(
        sub.events,
        (e) =>
          e.model === Address &&
          e.event === OperationKeys.UPDATE &&
          isIdMatch(e.id, unobserved.id),
        `Address update event after re-subscribe for ${unobserved.id}`
      );
      const resubscribedEvent = findEvent(
        sub.events,
        (e) =>
          e.event === OperationKeys.UPDATE && isIdMatch(e.id, unobserved.id)
      );
      expect(resubscribedEvent.payload).toEqual(
        expect.objectContaining({ id: unobserved.id, city: resubscribedCity })
      );
    } finally {
      try {
        if (createdIds.length) {
          for (const id of createdIds) {
            try {
              await sub.repo.override(HEAVY_TIMEOUTS).delete(id);
            } catch {
              // best-effort cleanup for already deleted test records
            }
          }
        }
      } finally {
        try {
          sub.unobserve();
        } catch {
          // already unsubscribed or closed by cleanup
        }
        await settleClosedDispatch(orgbAdapter);
      }
    }
  });

  it("private segregated data: authorized orgb receives hydrated private fields, unauthorized orgc does not", async () => {
    const orgbSub = await subscribe<SegregatedPrivateDocument>(
      orgbAdapter,
      SegregatedPrivateDocument,
      "orgb private doc events"
    );
    const orgcSub = await subscribe<SegregatedPrivateDocument>(
      orgcAdapter,
      SegregatedPrivateDocument,
      "orgc private doc events"
    );
    const docId = uniqueId("evt-priv");
    const secretA = uniqueId("secret-a");
    const secretB = uniqueId("secret-b");
    let deleted = false;
    try {
      await orgbSub.repo.override(HEAVY_TIMEOUTS).create(
        new SegregatedPrivateDocument({
          id: docId,
          title: "Private Event Doc",
          privateNoteA: secretA,
          privateNoteB: secretB,
        })
      );

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, docId),
        `orgb private create event ${docId}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, docId),
        `orgc private create event ${docId}`
      );

      const orgbCreate = findEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, docId)
      );
      expect(orgbCreate.model).toBe(SegregatedPrivateDocument);
      expect(orgbCreate.payload).toEqual(
        expect.objectContaining({
          id: docId,
          title: "Private Event Doc",
          privateNoteA: secretA,
          privateNoteB: secretB,
        })
      );

      const orgcCreate = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, docId)
      );
      expect(orgcCreate.model).toBe(SegregatedPrivateDocument);
      expect(orgcCreate.payload).toEqual(
        expect.objectContaining({ id: docId, title: "Private Event Doc" })
      );
      expect(orgcCreate.payload.privateNoteA).toBeUndefined();
      expect(orgcCreate.payload.privateNoteB).toBeUndefined();
      expect(JSON.stringify(orgcSub.events)).not.toContain(secretA);
      expect(JSON.stringify(orgcSub.events)).not.toContain(secretB);

      const updatedSecretA = `${secretA}-updated`;
      const updatedSecretB = `${secretB}-updated`;
      await orgbSub.repo.override(HEAVY_TIMEOUTS).update(
        new SegregatedPrivateDocument({
          id: docId,
          title: "Private Event Doc Updated",
          privateNoteA: updatedSecretA,
          privateNoteB: updatedSecretB,
        })
      );

      await waitForEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId),
        `orgb private update event ${docId}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId),
        `orgc private update event ${docId}`
      );

      const orgbUpdate = findEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId)
      );
      expect(orgbUpdate.payload).toEqual(
        expect.objectContaining({
          id: docId,
          title: "Private Event Doc Updated",
          privateNoteA: updatedSecretA,
          privateNoteB: updatedSecretB,
        })
      );

      const orgcUpdate = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId)
      );
      expect(orgcUpdate.payload).toEqual(
        expect.objectContaining({
          id: docId,
          title: "Private Event Doc Updated",
        })
      );
      expect(orgcUpdate.payload.privateNoteA).toBeUndefined();
      expect(orgcUpdate.payload.privateNoteB).toBeUndefined();
      expect(JSON.stringify(orgcUpdate.payload)).not.toContain(updatedSecretA);
      expect(JSON.stringify(orgcUpdate.payload)).not.toContain(updatedSecretB);

      await orgbSub.repo.override(HEAVY_TIMEOUTS).delete(docId);
      deleted = true;

      await waitForEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId),
        `orgb private delete event ${docId}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId),
        `orgc private delete event ${docId}`
      );

      const orgbDelete = findEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId)
      );
      const orgcDelete = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId)
      );
      expect(orgbDelete.model).toBe(SegregatedPrivateDocument);
      expect(orgbDelete.payload).toEqual(
        expect.objectContaining({ id: docId })
      );
      expect(orgbDelete.payload.privateNoteA).toBeUndefined();
      expect(orgbDelete.payload.privateNoteB).toBeUndefined();
      expect(JSON.stringify(orgbDelete.payload)).not.toContain(updatedSecretA);
      expect(JSON.stringify(orgbDelete.payload)).not.toContain(updatedSecretB);
      expect(orgcDelete.payload).toEqual(
        expect.objectContaining({ id: docId })
      );
      expect(orgcDelete.payload.privateNoteA).toBeUndefined();
      expect(orgcDelete.payload.privateNoteB).toBeUndefined();

      expect(
        orgbSub.events.filter(
          (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, docId)
        )
      ).toHaveLength(1);
    } finally {
      if (!deleted) {
        try {
          await orgbSub.repo.override(HEAVY_TIMEOUTS).delete(docId);
        } catch {
          // cleanup best effort
        }
      }
      try {
        orgbSub.unobserve();
      } catch {
        // ignore
      }
      try {
        orgcSub.unobserve();
      } catch {
        // ignore
      }
      await settleClosedDispatch(orgcAdapter);
      await settleClosedDispatch(orgbAdapter);
    }
  });

  it("partial shared data: authorized orgb and orga receive hydrated shared fields, unauthorized orgc does not", async () => {
    const orgbSub = await subscribe<SegregatedSharedDocument>(
      orgbAdapter,
      SegregatedSharedDocument,
      "orgb shared doc events"
    );
    const orgaSub = await subscribe<SegregatedSharedDocument>(
      orgaAdapter,
      SegregatedSharedDocument,
      "orga shared doc events"
    );
    const orgcSub = await subscribe<SegregatedSharedDocument>(
      orgcAdapter,
      SegregatedSharedDocument,
      "orgc shared doc events"
    );
    const docId = uniqueId("evt-shared");
    const sharedA = uniqueId("shared-a");
    const sharedB = uniqueId("shared-b");
    let deleted = false;
    try {
      await orgbSub.repo.override(HEAVY_TIMEOUTS).create(
        new SegregatedSharedDocument({
          id: docId,
          name: "Shared Event Doc",
          sharedNoteA: sharedA,
          sharedNoteB: sharedB,
        })
      );

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.model === SegregatedSharedDocument &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, docId),
        `orgb shared create event ${docId}`
      );
      await waitForEvent(
        orgaSub.events,
        (e) =>
          e.model === SegregatedSharedDocument &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, docId),
        `orga shared create event ${docId}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.model === SegregatedSharedDocument &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, docId),
        `orgc shared create event ${docId}`
      );

      const orgbCreate = findEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, docId)
      );
      const orgaCreate = findEvent(
        orgaSub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, docId)
      );
      const orgcCreate = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, docId)
      );

      for (const shared of [orgbCreate, orgaCreate]) {
        expect(shared.model).toBe(SegregatedSharedDocument);
        expect(shared.payload).toEqual(
          expect.objectContaining({
            id: docId,
            name: "Shared Event Doc",
            sharedNoteA: sharedA,
            sharedNoteB: sharedB,
          })
        );
      }
      expect(orgcCreate.model).toBe(SegregatedSharedDocument);
      expect(orgcCreate.payload).toEqual(
        expect.objectContaining({ id: docId, name: "Shared Event Doc" })
      );
      expect(orgcCreate.payload.sharedNoteA).toBeUndefined();
      expect(orgcCreate.payload.sharedNoteB).toBeUndefined();
      expect(JSON.stringify(orgcSub.events)).not.toContain(sharedA);
      expect(JSON.stringify(orgcSub.events)).not.toContain(sharedB);

      const updatedSharedA = `${sharedA}-updated`;
      const updatedSharedB = `${sharedB}-updated`;
      await orgbSub.repo.override(HEAVY_TIMEOUTS).update(
        new SegregatedSharedDocument({
          id: docId,
          name: "Shared Event Doc Updated",
          sharedNoteA: updatedSharedA,
          sharedNoteB: updatedSharedB,
        })
      );

      await waitForEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId),
        `orgb shared update event ${docId}`
      );
      await waitForEvent(
        orgaSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId),
        `orga shared update event ${docId}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId),
        `orgc shared update event ${docId}`
      );

      const orgbUpdate = findEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId)
      );
      const orgaUpdate = findEvent(
        orgaSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId)
      );
      const orgcUpdate = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, docId)
      );

      for (const shared of [orgbUpdate, orgaUpdate]) {
        expect(shared.payload).toEqual(
          expect.objectContaining({
            id: docId,
            name: "Shared Event Doc Updated",
            sharedNoteA: updatedSharedA,
            sharedNoteB: updatedSharedB,
          })
        );
      }
      expect(orgcUpdate.payload).toEqual(
        expect.objectContaining({
          id: docId,
          name: "Shared Event Doc Updated",
        })
      );
      expect(orgcUpdate.payload.sharedNoteA).toBeUndefined();
      expect(orgcUpdate.payload.sharedNoteB).toBeUndefined();
      expect(JSON.stringify(orgcUpdate.payload)).not.toContain(updatedSharedA);
      expect(JSON.stringify(orgcUpdate.payload)).not.toContain(updatedSharedB);

      await orgbSub.repo.override(HEAVY_TIMEOUTS).delete(docId);
      deleted = true;

      await waitForEvent(
        orgbSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId),
        `orgb shared delete event ${docId}`
      );
      await waitForEvent(
        orgaSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId),
        `orga shared delete event ${docId}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId),
        `orgc shared delete event ${docId}`
      );

      for (const events of [orgbSub.events, orgaSub.events, orgcSub.events]) {
        const deletedEvent = findEvent(
          events,
          (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, docId)
        );
        expect(deletedEvent.payload).toEqual(
          expect.objectContaining({ id: docId })
        );
        expect(deletedEvent.payload.sharedNoteA).toBeUndefined();
        expect(deletedEvent.payload.sharedNoteB).toBeUndefined();
        expect(JSON.stringify(deletedEvent.payload)).not.toContain(
          updatedSharedA
        );
        expect(JSON.stringify(deletedEvent.payload)).not.toContain(
          updatedSharedB
        );
      }
    } finally {
      if (!deleted) {
        try {
          await orgbSub.repo.override(HEAVY_TIMEOUTS).delete(docId);
        } catch {
          // cleanup best effort
        }
      }
      try {
        orgbSub.unobserve();
      } catch {
        // ignore
      }
      try {
        orgaSub.unobserve();
      } catch {
        // ignore
      }
      try {
        orgcSub.unobserve();
      } catch {
        // ignore
      }
      await settleClosedDispatch(orgcAdapter);
      await settleClosedDispatch(orgaAdapter);
      await settleClosedDispatch(orgbAdapter);
    }
  });

  it("fully segregated shared data: orgb and mirror reader orga receive hydrated payload, orgc only public pk", async () => {
    const orgbSub = await subscribe<OtherProductShared>(
      orgbAdapter,
      OtherProductShared,
      "orgb fully shared events"
    );
    const orgaSub = await subscribe<OtherProductShared>(
      orgaAdapter,
      OtherProductShared,
      "orga fully shared events"
    );
    const orgcSub = await subscribe<OtherProductShared>(
      orgcAdapter,
      OtherProductShared,
      "orgc fully shared events"
    );
    const productCode = generateGtin();
    const inventedName = uniqueId("FullyShared");
    let deleted = false;
    try {
      await orgbSub.repo.override(HEAVY_TIMEOUTS).create(
        new OtherProductShared({
          productCode,
          inventedName,
          nameMedicinalProduct: `${inventedName} Med`,
          internalMaterialCode: "EVT-1",
        })
      );

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.model === OtherProductShared &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, productCode),
        `orgb fully shared create event ${productCode}`
      );
      await waitForEvent(
        orgaSub.events,
        (e) =>
          e.model === OtherProductShared &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, productCode),
        `orga fully shared create event ${productCode}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.model === OtherProductShared &&
          e.event === OperationKeys.CREATE &&
          isIdMatch(e.id, productCode),
        `orgc fully shared create event ${productCode}`
      );

      for (const sub of [orgbSub, orgaSub]) {
        const evt = findEvent(
          sub.events,
          (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, productCode)
        );
        expect(evt.model).toBe(OtherProductShared);
        expect(evt.payload).toEqual(
          expect.objectContaining({
            productCode,
            inventedName,
            nameMedicinalProduct: `${inventedName} Med`,
            internalMaterialCode: "EVT-1",
          })
        );
      }
      const orgcCreate = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.CREATE && isIdMatch(e.id, productCode)
      );
      expect(orgcCreate.model).toBe(OtherProductShared);
      expect(orgcCreate.payload).toEqual(
        expect.objectContaining({ productCode })
      );
      expect(orgcCreate.payload.inventedName).toBeUndefined();
      expect(JSON.stringify(orgcSub.events)).not.toContain(inventedName);

      const updatedName = `${inventedName}-updated`;
      const current =
        await orgbSub.repo.read(productCode);
      await orgbSub.repo.override(HEAVY_TIMEOUTS).update(
        new OtherProductShared({
          ...current,
          inventedName: updatedName,
        })
      );

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.event === OperationKeys.UPDATE && isIdMatch(e.id, productCode),
        `orgb fully shared update event ${productCode}`
      );
      await waitForEvent(
        orgaSub.events,
        (e) =>
          e.event === OperationKeys.UPDATE && isIdMatch(e.id, productCode),
        `orga fully shared update event ${productCode}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.event === OperationKeys.UPDATE && isIdMatch(e.id, productCode),
        `orgc fully shared update event ${productCode}`
      );

      for (const sub of [orgbSub, orgaSub]) {
        const evt = findEvent(
          sub.events,
          (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, productCode)
        );
        expect(evt.payload).toEqual(
          expect.objectContaining({
            productCode,
            inventedName: updatedName,
          })
        );
      }
      const orgcUpdate = findEvent(
        orgcSub.events,
        (e) => e.event === OperationKeys.UPDATE && isIdMatch(e.id, productCode)
      );
      expect(orgcUpdate.payload).toEqual(
        expect.objectContaining({ productCode })
      );
      expect(orgcUpdate.payload.inventedName).toBeUndefined();
      expect(JSON.stringify(orgcUpdate.payload)).not.toContain(updatedName);

      await orgbSub.repo.override(HEAVY_TIMEOUTS).delete(productCode);
      deleted = true;

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.event === OperationKeys.DELETE && isIdMatch(e.id, productCode),
        `orgb fully shared delete event ${productCode}`
      );
      await waitForEvent(
        orgaSub.events,
        (e) =>
          e.event === OperationKeys.DELETE && isIdMatch(e.id, productCode),
        `orga fully shared delete event ${productCode}`
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.event === OperationKeys.DELETE && isIdMatch(e.id, productCode),
        `orgc fully shared delete event ${productCode}`
      );

      for (const sub of [orgbSub, orgaSub, orgcSub]) {
        const evt = findEvent(
          sub.events,
          (e) => e.event === OperationKeys.DELETE && isIdMatch(e.id, productCode)
        );
        expect(evt.payload).toEqual(
          expect.objectContaining({ productCode })
        );
        expect(evt.payload.inventedName).toBeUndefined();
        expect(JSON.stringify(evt.payload)).not.toContain(updatedName);
      }
    } finally {
      if (!deleted) {
        try {
          await orgbSub.repo.override(HEAVY_TIMEOUTS).delete(productCode);
        } catch {
          // cleanup best effort
        }
      }
      try {
        orgbSub.unobserve();
      } catch {
        // ignore
      }
      try {
        orgaSub.unobserve();
      } catch {
        // ignore
      }
      try {
        orgcSub.unobserve();
      } catch {
        // ignore
      }
      await settleClosedDispatch(orgcAdapter);
      await settleClosedDispatch(orgaAdapter);
      await settleClosedDispatch(orgbAdapter);
    }
  });

  it("bulk segregated operations emit a single bulk event hydrated via readAll and no per-item duplicates", async () => {
    const orgbSub = await subscribe<SegregatedPrivateDocument>(
      orgbAdapter,
      SegregatedPrivateDocument,
      "orgb bulk private events"
    );
    const orgcSub = await subscribe<SegregatedPrivateDocument>(
      orgcAdapter,
      SegregatedPrivateDocument,
      "orgc bulk private events"
    );
    const ids = [uniqueId("evt-bulk-priv"), uniqueId("evt-bulk-priv")];
    const secrets = [uniqueId("bulk-secret"), uniqueId("bulk-secret")];
    let cleaned = false;
    try {
      await orgbSub.repo.override(HEAVY_TIMEOUTS).createAll([
        new SegregatedPrivateDocument({
          id: ids[0],
          title: "Bulk Private One",
          privateNoteA: `${secrets[0]}-a`,
          privateNoteB: `${secrets[0]}-b`,
        }),
        new SegregatedPrivateDocument({
          id: ids[1],
          title: "Bulk Private Two",
          privateNoteA: `${secrets[1]}-a`,
          privateNoteB: `${secrets[1]}-b`,
        }),
      ]);

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.CREATE &&
          Array.isArray(e.id) &&
          ids.every((id) => e.id.some((entry: any) => isIdMatch(entry, id))),
        "orgb bulk create event"
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.CREATE &&
          Array.isArray(e.id) &&
          ids.every((id) => e.id.some((entry: any) => isIdMatch(entry, id))),
        "orgc bulk create event"
      );

      const orgbBulkCreate = findEvent(
        orgbSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.CREATE &&
          Array.isArray(e.id)
      );
      expect(orgbBulkCreate.id).toHaveLength(2);
      expect(orgbBulkCreate.payload).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: ids[0],
            title: "Bulk Private One",
            privateNoteA: `${secrets[0]}-a`,
            privateNoteB: `${secrets[0]}-b`,
          }),
          expect.objectContaining({
            id: ids[1],
            title: "Bulk Private Two",
            privateNoteA: `${secrets[1]}-a`,
            privateNoteB: `${secrets[1]}-b`,
          }),
        ])
      );

      const orgcBulkCreate = findEvent(
        orgcSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.CREATE &&
          Array.isArray(e.id)
      );
      expect(orgcBulkCreate.id).toHaveLength(2);
      expect(orgcBulkCreate.payload).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: ids[0], title: "Bulk Private One" }),
          expect.objectContaining({ id: ids[1], title: "Bulk Private Two" }),
        ])
      );
      expect(JSON.stringify(orgcBulkCreate.payload)).not.toContain(
        secrets[0]
      );
      expect(JSON.stringify(orgcBulkCreate.payload)).not.toContain(
        secrets[1]
      );
      for (const projection of orgcBulkCreate.payload) {
        expect(projection.privateNoteA).toBeUndefined();
        expect(projection.privateNoteB).toBeUndefined();
      }

      // No duplicate per-item single create events
      expect(
        orgbSub.events.filter(
          (e) =>
            e.event === OperationKeys.CREATE &&
            ids.some((id) => isIdMatch(e.id, id))
        )
      ).toHaveLength(0);
      expect(
        orgbSub.events.filter(
          (e) =>
            e.event === OperationKeys.CREATE &&
            Array.isArray(e.id) &&
            ids.every((id) => e.id.some((entry: any) => isIdMatch(entry, id)))
        )
      ).toHaveLength(1);

      await orgbSub.repo.override(HEAVY_TIMEOUTS).updateAll([
        new SegregatedPrivateDocument({
          id: ids[0],
          title: "Bulk Private One Updated",
          privateNoteA: `${secrets[0]}-a2`,
          privateNoteB: `${secrets[0]}-b2`,
        }),
        new SegregatedPrivateDocument({
          id: ids[1],
          title: "Bulk Private Two Updated",
          privateNoteA: `${secrets[1]}-a2`,
          privateNoteB: `${secrets[1]}-b2`,
        }),
      ]);

      await waitForEvent(
        orgbSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.UPDATE &&
          Array.isArray(e.id) &&
          ids.every((id) => e.id.some((entry: any) => isIdMatch(entry, id))),
        "orgb bulk update event"
      );
      await waitForEvent(
        orgcSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.UPDATE &&
          Array.isArray(e.id) &&
          ids.every((id) => e.id.some((entry: any) => isIdMatch(entry, id))),
        "orgc bulk update event"
      );

      const orgbBulkUpdate = findEvent(
        orgbSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.UPDATE &&
          Array.isArray(e.id)
      );
      expect(orgbBulkUpdate.payload).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: ids[0],
            title: "Bulk Private One Updated",
            privateNoteA: `${secrets[0]}-a2`,
          }),
          expect.objectContaining({
            id: ids[1],
            title: "Bulk Private Two Updated",
            privateNoteA: `${secrets[1]}-a2`,
          }),
        ])
      );
      const orgcBulkUpdate = findEvent(
        orgcSub.events,
        (e) =>
          e.model === SegregatedPrivateDocument &&
          e.event === OperationKeys.UPDATE &&
          Array.isArray(e.id)
      );
      for (const projection of orgcBulkUpdate.payload) {
        expect(projection.privateNoteA).toBeUndefined();
        expect(projection.privateNoteB).toBeUndefined();
      }
      expect(JSON.stringify(orgcBulkUpdate.payload)).not.toContain(
        `${secrets[0]}-a2`
      );
      expect(JSON.stringify(orgcBulkUpdate.payload)).not.toContain(
        `${secrets[1]}-a2`
      );

      expect(
        orgbSub.events.filter(
          (e) =>
            e.event === OperationKeys.UPDATE &&
            ids.some((id) => isIdMatch(e.id, id))
        )
      ).toHaveLength(0);
      expect(
        orgbSub.events.filter(
          (e) =>
            e.event === OperationKeys.UPDATE &&
            Array.isArray(e.id) &&
            ids.every((id) => e.id.some((entry: any) => isIdMatch(entry, id)))
        )
      ).toHaveLength(1);

      await orgbSub.repo.override(HEAVY_TIMEOUTS).deleteAll(ids);
      cleaned = true;
    } finally {
      if (!cleaned) {
        try {
          await orgbSub.repo.override(HEAVY_TIMEOUTS).deleteAll(ids);
        } catch {
          // cleanup best effort
        }
      }
      try {
        orgbSub.unobserve();
      } catch {
        // ignore
      }
      try {
        orgcSub.unobserve();
      } catch {
        // ignore
      }
      await settleClosedDispatch(orgcAdapter);
      await settleClosedDispatch(orgbAdapter);
    }
  });
});
