import assert from "node:assert/strict";
import test from "node:test";
import { callRingtone } from "../services/call_ringtone.mjs";

function fixture() {
  const sound = { started: 0, stopped: 0, closed: 0 };
  let resume;
  class AudioContext {
    sampleRate = 8000;
    state = "suspended";
    createBuffer(_channels, length) {
      const samples = new Float32Array(length);
      return { getChannelData: () => samples };
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start() {
          sound.started++;
          sound.samples = this.buffer.getChannelData(0);
          sound.loop = this.loop;
        },
        stop() {
          sound.stopped++;
        },
      };
    }
    resume() {
      return new Promise((resolve) => {
        resume = () => {
          this.state = "running";
          resolve();
        };
      });
    }
    async close() {
      sound.closed++;
    }
  }
  return { ringtone: callRingtone({ AudioContext }), sound, resume: () => resume() };
}

test("rings once when audio is unlocked and stops on silence", async () => {
  const { ringtone, sound, resume } = fixture();
  ringtone.start();
  assert.equal(sound.started, 0);
  ringtone.unlock();
  resume();
  await Promise.resolve();
  ringtone.start();
  assert.equal(sound.started, 1);
  assert.equal(sound.loop, true);
  assert.ok(sound.samples.some((value) => value !== 0));
  assert.ok(sound.samples.slice(-800).every((value) => value === 0));
  ringtone.stop();
  ringtone.stop();
  assert.equal(sound.stopped, 1);
  ringtone.dispose();
  assert.equal(sound.closed, 1);
});

test("a call ending before audio unlock does not play a delayed ringtone", async () => {
  const { ringtone, sound, resume } = fixture();
  ringtone.start();
  ringtone.unlock();
  ringtone.stop();
  resume();
  await Promise.resolve();
  assert.equal(sound.started, 0);
});

test("blocked audio initialization cannot prevent a call or cleanup", () => {
  let attempts = 0;
  const ring = callRingtone({
    AudioContext: class {
      constructor() { attempts++; throw new Error("audio unavailable"); }
    },
  });
  ring.start();
  ring.unlock();
  assert.equal(attempts, 1);
  ring.stop();
  ring.dispose();
});

test("a second call reuses an unlocked audio context and stops on disposal", async () => {
  const { ringtone, sound, resume } = fixture();
  ringtone.unlock();
  resume();
  await Promise.resolve();
  ringtone.start();
  ringtone.stop();
  ringtone.start();
  ringtone.unlock();
  assert.equal(sound.started, 2);
  ringtone.dispose();
  assert.equal(sound.stopped, 2);
  assert.equal(sound.closed, 1);
});
