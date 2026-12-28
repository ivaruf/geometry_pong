/*
 * rendezvous.js — how two browsers find each other.
 *
 * Copied from NeonFox's js/net/rendezvous.js with the broker namespace
 * changed to this game's; everything below is NeonFox's reasoning and still
 * holds word for word.
 *
 * The game itself never goes through any of this. Once the data channels are
 * up, peers talk directly and none of it is involved again — which is also
 * why a broker being down only stops *new* games from starting.
 *
 * Three ways, tried in this order (hub CLAUDE.md §8):
 *
 *   relay    an explicit meta[name="signal-url"], if you want to run your own.
 *   broker   PeerJS's public broker. Nothing of ours runs anywhere, which is
 *            the whole point on GitHub Pages: there is no server to wake.
 *   tabs     BroadcastChannel. Reaches other tabs in this browser and nothing
 *            else, so it is a last resort and the lobby says so rather than
 *            looking broken.
 *
 * WHY PEERJS ONLY CARRIES SIGNALLING HERE. fishtank uses a PeerJS data
 * connection as the game connection, and pays for it with a single reliable
 * lane on the broker path — its two-lane code only runs over the relay. A
 * PeerJS connection is reliable or, at best, unordered-but-still-retransmitted;
 * there is no maxRetransmits: 0 to be had through it. So this file uses the
 * broker connection as a pipe for OFFER/ANSWER/ICE and nothing else, and every
 * tier then negotiates the same RTCPeerConnection with the same two lanes
 * webrtc.js builds. The cost is real and worth naming: two WebRTC handshakes
 * instead of one, so joining through the broker takes a second or so longer.
 * The gain is that the lane rules in protocol.js are true everywhere, rather
 * than true on one transport and quietly not on the one everybody uses.
 *
 * A public broker is a real trade, stated plainly:
 *   - a third party with no promises. Down means no new games; games already
 *     connected are untouched, because it carries no game traffic.
 *   - it sees room codes and connection metadata. It never sees game data.
 *   - it offers no TURN. That comes from Cloudflare instead, with its own
 *     trade written down at the top of webrtc.js.
 * Against that, it needs nothing running and nothing paid for.
 */

import {
  iceConfig,
  broadcastSignalling,
  relaySignalling,
  hostOverWebRTC,
  joinOverWebRTC,
} from "./webrtc.js";
// Failures are raised with a key (said), so the lobby can say them in either
// language and say them again if the player switches while one is showing.
import { said } from "../i18n.js";

/*
 * Pinned to an exact version with an integrity hash, with a byte-identical
 * local copy behind it (hub CLAUDE.md §1). fishtank ships this CDN tag with
 * no vendor copy and loses multiplayer entirely to one filter rule; the hub
 * file calls that out as a gap rather than a pattern, so vendor/peerjs.js is
 * committed here and verified to hash to exactly the string below.
 *
 * Loaded lazily, on the first attempt to host or join, so a player who never
 * touches Online never runs it. (sw.js precaches the local copy like every
 * shipped file — hub §3 — so the fallback works offline, where the tabs tier
 * is the only one left.)
 */
const PEERJS = {
  url: "https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js",
  integrity:
    "sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu",
  local: "vendor/peerjs.js",
};

/* The broker's id space is shared with every other PeerJS app in the world,
 * so codes are namespaced: this game's slug, and v1 of its protocol. */
const brokerId = (code) => `geometry_pong-v1-${code}`;

function loadScript(src, integrity) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
    }
    // Answered here, and the player is told what it means — so index.html's
    // crash bar leaves this tag alone rather than throwing a fatal-looking
    // red strip over a game that still plays perfectly well alone.
    script.dataset.handled = "peerjs";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.appendChild(script);
  });
}

let loading = null;
function loadBroker() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (loading) return loading;
  loading = (async () => {
    try {
      await loadScript(PEERJS.url, PEERJS.integrity);
    } catch {
      // Blocked or offline. The local copy is the same bytes, so this is a
      // fallback rather than a downgrade.
      await loadScript(PEERJS.local, null).catch(() => {
        throw said(
          window.navigator?.onLine === false ? "err.offline" : "err.brokerLoad",
        );
      });
    }
    if (!window.Peer)
      throw said("err.brokerBroken");
    return window.Peer;
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

/*
 * A signalling channel over the broker: PeerJS connections used as pipes.
 *
 * The host gets one connection per guest and has to route by the `to` field
 * webrtc.js puts on every message, so it learns which connection a signalling
 * id lives behind the first time that id says anything.
 */
function brokerHostSignalling(peer) {
  const listeners = new Set();
  const pipes = new Set();
  const routes = new Map(); // signalling id -> PeerJS connection
  const deliver = (connection, data) => {
    if (!data || typeof data !== "object") return;
    if (typeof data.from === "string") routes.set(data.from, connection);
    for (const fn of listeners) fn(data);
  };
  peer.on("connection", (connection) => {
    pipes.add(connection);
    connection.on("data", (data) => deliver(connection, data));
    connection.on("close", () => pipes.delete(connection));
    connection.on("error", () => pipes.delete(connection));
  });
  return {
    post(message) {
      const target = message?.to ? routes.get(message.to) : null;
      const send = (c) => {
        try {
          c.send(message);
        } catch {
          /* A pipe that died takes its guest with it; nothing to do here. */
        }
      };
      if (target) send(target);
      else for (const c of pipes) send(c);
    },
    on: (fn) => listeners.add(fn),
    off: (fn) => listeners.delete(fn),
    close() {
      listeners.clear();
      for (const c of pipes) {
        try {
          c.close();
        } catch {
          /* Already gone. */
        }
      }
      pipes.clear();
    },
  };
}

function brokerGuestSignalling(connection) {
  const listeners = new Set();
  connection.on("data", (data) => {
    if (data && typeof data === "object") for (const fn of listeners) fn(data);
  });
  return {
    post(message) {
      try {
        connection.send(message);
      } catch {
        /* joinOverWebRTC's timeout is the backstop. */
      }
    },
    on: (fn) => listeners.add(fn),
    off: (fn) => listeners.delete(fn),
    close() {
      listeners.clear();
      try {
        connection.close();
      } catch {
        /* Already gone. */
      }
    },
  };
}

const configuredRelay = () =>
  document.querySelector('meta[name="signal-url"]')?.content?.trim() || "";

const waitFor = (peer, ms, onError) =>
  new Promise((resolve, reject) => {
    peer.on("open", resolve);
    peer.on("error", (error) => reject(onError(error)));
    setTimeout(() => reject(said("err.timeout")), ms);
  });

/* Take the code the host was given and start listening for guests. `claim` is
 * quick.js's: hold the id at the broker or throw, because a room opened on a
 * lesser tier would be a second room with the same name.
 * shortcut: a relay of your own cannot say a room is taken, so quick join
 * needs the broker; teach the relay to answer if one is ever configured. */
export async function hostRendezvous(code, onPeer, { claim = false } = {}) {
  const relay = configuredRelay();
  if (relay) {
    const signalling = relaySignalling(code, relay);
    const rtc = hostOverWebRTC(signalling, onPeer);
    return {
      mode: "relay",
      detail: "through your own relay",
      close: rtc.close,
    };
  }
  let peer = null;
  try {
    const Peer = await loadBroker();
    peer = new Peer(brokerId(code), { config: await iceConfig() });
    await waitFor(
      peer,
      20000,
      (error) =>
        error.type === "unavailable-id"
          ? said("err.codeInUse")
          : said("err.matchFailed", error.type),
    );
    const signalling = brokerHostSignalling(peer);
    const rtc = hostOverWebRTC(signalling, onPeer);

    /*
     * Holding the code is not a one-off. The broker drops any peer whose
     * heartbeat stops and releases its id with it, and a locked screen or a
     * switched-to app is enough to stop the heartbeat. Nothing tells the
     * host: the page still shows an open lobby while the code has quietly
     * stopped resolving, which is exactly what a friend's "no game found"
     * is. fishtank measured 90 frozen seconds as plenty to lose it.
     *
     * So reclaim the id whenever we notice it is gone. The visibility event
     * alone is not enough — it can fire while the page is frozen, where the
     * reconnect cannot get out — so a slow beat looks as well.
     */
    let watchers = new Set();
    let health = { reachable: true, note: "" };
    const report = (reachable, note, ...args) => {
      health = { reachable, note, args };
      for (const watcher of watchers) watcher(health);
    };
    const revive = () => {
      if (peer.destroyed || !peer.disconnected) return;
      // The note is a KEY; js/net/lobby.js says it in this device's language.
      report(false, "err.reopening");
      try {
        peer.reconnect();
      } catch {
        /* The next beat tries again. */
      }
    };
    // Left to the beat, never at once: when somebody else holds the id, PeerJS
    // disconnects again on every try, and answering that directly would ask
    // the public broker as fast as it can say no.
    peer.on("disconnected", () => report(false, "err.reopening"));
    peer.on("open", () => report(true, "")); // emitted again on every reconnect
    peer.on("error", (error) =>
      report(
        false,
        error.type === "unavailable-id" ? "err.codeTaken" : "err.trouble",
        error.type,
      ),
    );
    const beat = setInterval(revive, 5000);
    document.addEventListener("visibilitychange", revive);
    return {
      mode: "broker",
      detail: "no server needed",
      /* Lets the lobby say whether the code is actually live, rather than
       * assume it stayed live because it once was. */
      watch(fn) {
        watchers.add(fn);
        fn(health);
        return () => watchers.delete(fn);
      },
      close() {
        clearInterval(beat);
        document.removeEventListener("visibilitychange", revive);
        watchers = new Set();
        rtc.close();
        peer.destroy();
      },
    };
  } catch (error) {
    // A peer that never opened still holds a broker socket and a heartbeat.
    peer?.destroy();
    if (claim) throw error;
    // Offline or blocked: still useful for two tabs on this device, and the
    // lobby says exactly that rather than failing silently.
    const signalling = broadcastSignalling(code);
    const rtc = hostOverWebRTC(signalling, onPeer);
    return { mode: "tabs", detail: error.message, why: error, close: rtc.close };
  }
}

/* Join the game behind a code. Resolves with a channel, or throws with a
 * message worth showing to a person. `patience` is how long a host may take to
 * pick up. */
export async function joinRendezvous(code, { patience = 20000 } = {}) {
  const relay = configuredRelay();
  if (relay) {
    const signalling = relaySignalling(code, relay);
    const channel = await joinOverWebRTC(signalling);
    return { mode: "relay", channel, close: signalling.close };
  }
  // No broker at all — its script would not load, or (a change from
  // NeonFox's copy) it loaded but the broker itself cannot be reached: the
  // other tab in this browser is still reachable, which is exactly the case
  // a parent testing on one laptop is in, and exactly where the host falls
  // back to as well. If no tab answers either, the broker's own failure is
  // the one worth saying.
  const viaTabs = async (error) => {
    const signalling = broadcastSignalling(code);
    let channel;
    try {
      channel = await joinOverWebRTC(signalling, { timeout: 6000 });
    } catch {
      signalling.close();
      throw error;
    }
    return {
      mode: "tabs",
      channel,
      close: signalling.close,
      detail: error.message,
      why: error,
    };
  };
  let Peer;
  try {
    Peer = await loadBroker();
  } catch (error) {
    return viaTabs(error);
  }
  const peer = new Peer({ config: await iceConfig() });
  try {
    await waitFor(
      peer,
      20000,
      (error) => said("err.matchFailed", error.type),
    );
  } catch (error) {
    peer.destroy();
    return viaTabs(error);
  }
  const pipe = peer.connect(brokerId(code), { reliable: true });
  try {
    await new Promise((resolve, reject) => {
      pipe.on("open", resolve);
      // peer-unavailable is a mistyped code, a finished game — or a host whose
      // screen went to sleep, which drops it off the broker. Worth saying,
      // because from here the three are indistinguishable and only one of them
      // is the player's own fault.
      peer.on("error", (error) =>
        reject(
          error.type === "peer-unavailable"
            ? said("err.noGame", code)
            : said("err.noReach", error.type),
        ),
      );
      setTimeout(() => reject(said("err.noAnswer")), patience);
    });
  } catch (error) {
    // A wrong code must not leave its broker socket and heartbeat behind.
    peer.destroy();
    throw error;
  }
  const signalling = brokerGuestSignalling(pipe);
  try {
    const channel = await joinOverWebRTC(signalling);
    return { mode: "broker", channel, close: () => peer.destroy() };
  } catch (error) {
    peer.destroy();
    throw error;
  }
}
