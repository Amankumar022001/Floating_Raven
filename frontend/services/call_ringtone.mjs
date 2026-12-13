const CYCLE_SECONDS = 2.8;
const PULSE_SECONDS = 0.24;

function ringtoneBuffer(context) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.round(CYCLE_SECONDS * rate), rate);
  const samples = buffer.getChannelData(0);
  for (const offset of [0, 0.32]) {
    const first = Math.round(offset * rate);
    for (let i = 0; i < PULSE_SECONDS * rate; i++) {
      const t = i / rate;
      const envelope = Math.min(1, t / 0.025, (PULSE_SECONDS - t) / 0.06);
      samples[first + i] =
        0.1 * envelope * (Math.sin(2 * Math.PI * 440 * t) + 0.5 * Math.sin(2 * Math.PI * 554 * t));
    }
  }
  return buffer;
}

export function callRingtone(browser = window) {
  let context;
  let tone;
  let playing;
  let requested = false;
  let unlocking;

  function play() {
    if (!requested || playing || context?.state !== "running") return;
    tone ||= ringtoneBuffer(context);
    playing = context.createBufferSource();
    playing.buffer = tone;
    playing.loop = true;
    playing.connect(context.destination);
    playing.start();
  }

  function unlock() {
    const AudioContext = browser.AudioContext || browser.webkitAudioContext;
    if (!AudioContext) return;
    try {
      context ||= new AudioContext();
      if (context.state === "running") play();
      else if (!unlocking) {
        unlocking = context
          .resume()
          .then(play)
          .catch(() => {})
          .finally(() => {
            unlocking = undefined;
          });
      }
    } catch {
      // The incoming call remains visible if audio is unavailable.
    }
  }

  function start() {
    requested = true;
    play();
  }

  function stop() {
    requested = false;
    if (!playing) return;
    playing.stop();
    playing.disconnect();
    playing = undefined;
  }

  function dispose() {
    stop();
    if (context && context.state !== "closed") context.close().catch(() => {});
    context = undefined;
    tone = undefined;
  }

  return { unlock, start, stop, dispose };
}
