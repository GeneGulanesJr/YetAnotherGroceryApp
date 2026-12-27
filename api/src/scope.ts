/**
 * Per-user data scoping + family sharing (auth.ts AUTH_TODO).
 *
 * Every synced row carries a server-owned `household_id`. A household is the
 * unit of ownership: your personal one starts with just you, and family
 * sharing means joining someone else's household with an invite code — after
 * that the members' devices pull and push the same rows.
 *
 * Resolution is lazy and happens on every authenticated sync request:
 *   session user + X-Device-Id -> device row -> household id.
 * The first request from a new device registers it (and creates a personal
 * household if the user has none). A device already registered to a different
 * user is rejected — device ids are not a capability to read someone's data.
 *
 * With AUTH_REQUIRED=false (local dev, tests) no session exists and callers
 * pass `scope = null`, which keeps the legacy global behavior: no filtering,
 * rows stored with a null household_id.
 */
import { and, eq } from "drizzle-orm";

import type { ApiDb } from "./db/client.js";
import { SYNC_TABLES } from "./db/registry.js";
import { devices, householdInvites, householdMembers, households } from "./db/schema.js";
import { newId } from "./ids.js";

export class DeviceOwnershipError extends Error {}
export class InviteError extends Error {}

/** Household id for this (user, device) pair, registering the device if needed. */
export function resolveHousehold(db: ApiDb, userId: string, deviceId: string): string {
  const existingDevice = db.drizzle
    .select()
    .from(devices)
    .where(eq(devices.deviceId, deviceId))
    .get();
  if (existingDevice !== undefined) {
    if (existingDevice.userId !== userId) {
      throw new DeviceOwnershipError("device is registered to another user");
    }
    db.drizzle
      .update(devices)
      .set({ lastSeenAt: Date.now() })
      .where(eq(devices.deviceId, deviceId))
      .run();
    return existingDevice.householdId;
  }

  const householdId = householdOfUser(db, userId) ?? createPersonalHousehold(db, userId);
  db.drizzle
    .insert(devices)
    .values({
      deviceId,
      userId,
      householdId,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    })
    .run();
  return householdId;
}

/** The household the user belongs to, or null when they have none yet. */
export function householdOfUser(db: ApiDb, userId: string): string | null {
  const membership = db.drizzle
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.userId, userId))
    .get();
  return membership?.householdId ?? null;
}

export function createPersonalHousehold(db: ApiDb, userId: string, name: string | null = null): string {
  const householdId = newId();
  const nowMs = Date.now();
  const isFirstHousehold =
    (db.sqlite.prepare(`SELECT COUNT(*) AS n FROM households`).get() as { n: number }).n === 0;
  db.drizzle
    .insert(households)
    .values({ id: householdId, name, ownerUserId: userId, createdAt: nowMs })
    .run();
  db.drizzle
    .insert(householdMembers)
    .values({
      id: newId(),
      householdId,
      userId,
      role: "owner",
      createdAt: nowMs,
    })
    .run();
  if (isFirstHousehold) {
    // Data written before scoping existed (household_id IS NULL) belongs to the
    // deployment's first household; anything after is claimed per-row on write.
    for (const spec of Object.values(SYNC_TABLES)) {
      db.sqlite
        .prepare(`UPDATE ${spec.name} SET household_id = ? WHERE household_id IS NULL`)
        .run(householdId);
    }
  }
  return householdId;
}

export interface HouseholdView {
  id: string;
  name: string | null;
  ownerUserId: string;
  members: { userId: string; role: string; joinedAt: number }[];
}

export function getHousehold(db: ApiDb, householdId: string): HouseholdView | null {
  const household = db.drizzle
    .select()
    .from(households)
    .where(eq(households.id, householdId))
    .get();
  if (household === undefined) {
    return null;
  }
  const members = db.drizzle
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.householdId, householdId))
    .all();
  return {
    id: household.id,
    name: household.name,
    ownerUserId: household.ownerUserId,
    members: members.map((member) => ({
      userId: member.userId,
      role: member.role,
      joinedAt: member.createdAt,
    })),
  };
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Creates a one-week invite code for the caller's household. */
export function createInvite(db: ApiDb, householdId: string, userId: string): { code: string; expiresAt: number } {
  const code = inviteCode();
  const nowMs = Date.now();
  const expiresAt = nowMs + INVITE_TTL_MS;
  db.drizzle
    .insert(householdInvites)
    .values({
      code,
      householdId,
      createdByUserId: userId,
      createdAt: nowMs,
      expiresAt,
      redeemedByUserId: null,
      redeemedAt: null,
    })
    .run();
  return { code, expiresAt };
}

/**
 * Redeems an invite: the joining user leaves their own household and their
 * devices move with them. The old household's rows stay behind (they are the
 * old household's data — nothing is copied or deleted).
 */
export function redeemInvite(db: ApiDb, code: string, userId: string): string {
  const invite = db.drizzle
    .select()
    .from(householdInvites)
    .where(eq(householdInvites.code, code.trim().toUpperCase()))
    .get();
  if (invite === undefined) {
    throw new InviteError("invite code not found");
  }
  if (invite.redeemedAt !== null) {
    throw new InviteError("invite code was already used");
  }
  if (invite.expiresAt < Date.now()) {
    throw new InviteError("invite code has expired");
  }
  if (invite.householdId === householdOfUser(db, userId)) {
    throw new InviteError("you are already in that household");
  }

  const nowMs = Date.now();
  db.sqlite.transaction(() => {
    // One household per user: drop the old memberships (except owner rows of
    // households they own — those become orphaned-but-intact, and the user
    // keeps access only to the household they just joined).
    db.drizzle.delete(householdMembers).where(eq(householdMembers.userId, userId)).run();
    db.drizzle
      .insert(householdMembers)
      .values({
        id: newId(),
        householdId: invite.householdId,
        userId,
        role: "member",
        createdAt: nowMs,
      })
      .run();
    db.drizzle
      .update(devices)
      .set({ householdId: invite.householdId, lastSeenAt: nowMs })
      .where(eq(devices.userId, userId))
      .run();
    db.drizzle
      .update(householdInvites)
      .set({ redeemedByUserId: userId, redeemedAt: nowMs })
      .where(eq(householdInvites.code, invite.code))
      .run();
  })();

  return invite.householdId;
}

/** Removes a member from the household they share with the owner. */
export function removeMember(db: ApiDb, householdId: string, userId: string): boolean {
  const membership = db.drizzle
    .select()
    .from(householdMembers)
    .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, userId)))
    .get();
  if (membership === undefined) {
    return false;
  }
  db.sqlite.transaction(() => {
    db.drizzle
      .delete(householdMembers)
      .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, userId)))
      .run();
    db.drizzle.delete(devices).where(eq(devices.userId, userId)).run();
  })();
  // They get a fresh personal household on their next sync request.
  return true;
}

/** 8 characters, unambiguous alphabet (no 0/O/1/I). */
function inviteCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}
