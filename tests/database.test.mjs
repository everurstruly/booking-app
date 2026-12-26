import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

let db;
let serviceId;

const root = new URL("../supabase/", import.meta.url);

before(async () => {
  db = new PGlite();
  // Supabase creates these roles for you. A plain Postgres does not have them.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
  `);
  const folder = new URL("migrations/", root);
  for (const file of (await readdir(folder)).sort()) {
    await db.exec(await readFile(new URL(file, folder), "utf8"));
  }
  await db.exec(await readFile(new URL("seed.sql", root), "utf8"));
  const { rows } = await db.query("select id from services where name = 'Intro call'");
  serviceId = rows[0].id;
});

beforeEach(async () => {
  await db.exec("reset role; delete from payments; delete from bookings; delete from payment_events;");
});

after(() => db.close());

let count = 0;
function book(start, end, { blockedUntil = end, status = "confirmed", holdExpiresAt = null } = {}) {
  count += 1;
  return db.query(
    `insert into bookings (service_id, customer_name, customer_email, customer_time_zone,
       starts_at, ends_at, blocked_until, status, hold_expires_at, manage_token_hash)
     values ($1, 'Test Customer', 'customer@example.com', 'Africa/Lagos', $2, $3, $4, $5, $6, $7)
     returning id`,
    [serviceId, start, end, blockedUntil, status, holdExpiresAt, `hash-${count}`],
  );
}

const nine = "2027-01-11T09:00:00Z";
const nineFifteen = "2027-01-11T09:15:00Z";
const nineThirty = "2027-01-11T09:30:00Z";
const nineFortyFive = "2027-01-11T09:45:00Z";
const ten = "2027-01-11T10:00:00Z";

const overlap = { code: "23P01" };
const denied = { code: "42501" };

test("the same time cannot be booked twice", async () => {
  await book(nine, nineThirty);
  await assert.rejects(book(nine, nineThirty), overlap);
});

// This test database has one connection, so the requests run one after the other.
// Two connections at the same moment must be tested on the real database.
test("of two requests sent without waiting, one succeeds", async () => {
  const results = await Promise.allSettled([book(nine, nineThirty), book(nine, nineThirty)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
});

test("a partly overlapping time is refused", async () => {
  await book(nine, nineThirty);
  await assert.rejects(book(nineFifteen, nineFortyFive), overlap);
});

test("the same moment written in another time zone is refused", async () => {
  await book(nine, nineThirty);
  await assert.rejects(book("2027-01-11T10:00:00+01:00", "2027-01-11T10:30:00+01:00"), overlap);
});

test("a booking can start when the previous one ends", async () => {
  await book(nine, nineThirty);
  await book(nineThirty, ten);
});

test("the break after a service is protected", async () => {
  await book(nine, nineThirty, { blockedUntil: nineFortyFive });
  await assert.rejects(book(nineThirty, ten), overlap);
  await book(nineFortyFive, ten);
});

test("an unpaid hold blocks the time until it expires", async () => {
  await book(nine, nineThirty, { status: "held", holdExpiresAt: "2027-01-10T12:35:00Z" });
  await assert.rejects(book(nine, nineThirty), overlap);
  await db.query("update bookings set status = 'expired'");
  await book(nine, nineThirty);
});

test("cancelling frees the time", async () => {
  await book(nine, nineThirty);
  await db.query("update bookings set status = 'cancelled'");
  await book(nine, nineThirty);
});

test("a hold needs an expiry time", async () => {
  await assert.rejects(book(nine, nineThirty, { status: "held" }), { code: "23514" });
});

test("the same payment message is recorded once", async () => {
  const save = () => db.query("insert into payment_events (id, type) values ('evt_1', 'paid')");
  await save();
  await assert.rejects(save(), { code: "23505" });
});

for (const role of ["anon", "authenticated"]) {
  test(`${role}: can read active services only`, async () => {
    await db.exec("update services set active = false where name = 'Full session'");
    await db.exec(`set role ${role}`);
    const { rows } = await db.query("select name from services");
    await db.exec("reset role; update services set active = true");
    assert.deepEqual(rows, [{ name: "Intro call" }]);
  });

  test(`${role}: cannot read private tables`, async () => {
    await book(nine, nineThirty);
    await db.exec(`set role ${role}`);
    for (const table of ["bookings", "payments", "payment_events", "blocked_times", "availability_rules"]) {
      await assert.rejects(db.query(`select * from ${table}`), denied, table);
    }
  });

  test(`${role}: cannot change anything`, async () => {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query("update services set price_cents = 1"), denied);
    await assert.rejects(db.query("delete from page_content"), denied);
    await assert.rejects(book(nine, nineThirty), denied);
  });
}

test("the server can read bookings", async () => {
  await book(nine, nineThirty);
  await db.exec("set role service_role");
  const { rows } = await db.query("select status from bookings");
  assert.deepEqual(rows, [{ status: "confirmed" }]);
});

test("every table has row level security turned on", async () => {
  const { rows } = await db.query(
    "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity",
  );
  assert.deepEqual(rows, []);
});
