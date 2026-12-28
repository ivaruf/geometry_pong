/*
 * quick-smoke.mjs — the walk through the open rooms, against a pretend broker,
 * so it can be run as often as you like without bothering the real one.
 *
 * Run: node tools/quick-smoke.mjs
 */
import assert from "node:assert/strict";
import { findRoom, QUICK_ROOMS } from "../js/net/quick.js";

const fail = (key) => Object.assign(new Error(key), { key });

function broker() {
  const rooms = new Map(); // room -> { people, refuse }
  const player = (over = {}) =>
    findRoom({
      host: async (room) => {
        await null;
        if (rooms.has(room)) throw fail("err.codeInUse");
        rooms.set(room, { people: 1 });
        return { kind: "host", room };
      },
      join: async (room) => {
        await null;
        const r = rooms.get(room);
        if (r.refuse) throw fail(r.refuse);
        if (r.people >= 4) throw fail("why.full");
        r.people++;
        return { kind: "guest", room };
      },
      cancelled: () => false,
      ...over,
    });
  return { rooms, player };
}

{
  // Two at the same moment: one host, one guest, one room. The fifth and
  // everyone up to the twelfth spill over; the thirteenth hears "full".
  const { player } = broker();
  const all = await Promise.all(Array.from({ length: 12 }, () => player()));
  for (const room of QUICK_ROOMS) {
    const here = all.filter((s) => s.room === room);
    assert.equal(here.length, 4);
    assert.equal(here.filter((s) => s.kind === "host").length, 1);
  }
  assert.equal(await player(), null);
}
{
  // A room whose host has gone silent is walked past; another build is not.
  const { rooms, player } = broker();
  rooms.set("quick-1", { people: 1, refuse: "err.noAnswer" });
  assert.deepEqual(await player(), { kind: "host", room: "quick-2" });
  rooms.get("quick-1").refuse = "why.version";
  await assert.rejects(player(), { key: "why.version" });
}
{
  // No broker: say so at once, do not try the other rooms.
  let tries = 0;
  const host = async () => {
    tries++;
    throw fail("err.offline");
  };
  await assert.rejects(broker().player({ host }), { key: "err.offline" });
  assert.equal(tries, 1);
  assert.equal(await broker().player({ cancelled: () => true }), null);
}
console.log("quick-smoke: ok");
