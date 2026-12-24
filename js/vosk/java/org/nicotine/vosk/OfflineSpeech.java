package org.nicotine.vosk;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioRecordingConfiguration;
import android.os.Build;
import android.os.SystemClock;
import android.media.MediaRecorder;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

/** Worker-owned microphone/model. JS polls events; no JNI callbacks cross threads. */
public final class OfflineSpeech {
    private static final Object SESSION = new Object();
    private static final String MODEL = "vosk-model-small-en-us-0.15";
    private final Context context;
    private final ArrayBlockingQueue<String> events = new ArrayBlockingQueue<>(64);
    private volatile boolean stopped;
    private volatile boolean finishing;
    private volatile String grammar="";

    public OfflineSpeech(Context context) { this(context, ""); }

    public OfflineSpeech(Context context, String grammar) {
        this.grammar=grammar;
        this.context = context.getApplicationContext();
        new Thread(this::run, "Nicotine offline speech").start();
    }

    public void setGrammar(String grammar) { this.grammar=grammar; }

    public void stop() { stopped = true; }
    public void finish() { finishing = true; }

    public String poll() {
        JSONArray batch = new JSONArray();
        String event;
        while ((event = events.poll()) != null) {
            try { batch.put(new JSONObject(event)); }
            catch (Exception ignored) { /* Only our own JSON enters this queue. */ }
        }
        return batch.toString();
    }

    private void emit(String type, String text) throws Exception {
        String event = new JSONObject().put("type", type).put("text", text).toString();
        if (!events.offer(event)) { events.poll(); events.offer(event); }
    }

    private File modelDirectory() throws Exception {
        File root = new File(context.getFilesDir(), "speech-models");
        File model = new File(root, MODEL);
        File marker = new File(model, ".complete");
        if (marker.isFile()) return model;
        emit("status", "Preparing offline speech model…");
        root.mkdirs();
        String prefix = model.getCanonicalPath() + File.separator;
        try (ZipInputStream zip = new ZipInputStream(context.getAssets().open("speech-model.zip"))) {
            byte[] buffer = new byte[65536];
            long total = 0;
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (stopped) throw new InterruptedException();
                File target = new File(root, entry.getName());
                if (!target.getCanonicalPath().startsWith(prefix) && !target.equals(model))
                    throw new IOException("Invalid speech model path");
                if (entry.isDirectory()) { target.mkdirs(); continue; }
                target.getParentFile().mkdirs();
                try (FileOutputStream output = new FileOutputStream(target)) {
                    int count;
                    while ((count = zip.read(buffer)) != -1) {
                        if (stopped) throw new InterruptedException();
                        total += count;
                        if (total > 150 * 1024 * 1024) throw new IOException("Speech model too large");
                        output.write(buffer, 0, count);
                    }
                }
            }
        }
        if (!marker.createNewFile()) throw new IOException("Cannot finish speech model installation");
        return model;
    }

    private void run() {
        // A replacement session waits for the old worker to release its microphone.
        synchronized (SESSION) {
            AudioRecord microphone = null;
            try {
                if (stopped) return;
                File directory = modelDirectory();
                emit("status", "Loading offline speech…");
                try (Model model = new Model(directory.getAbsolutePath());
                     Recognizer recognizer = new Recognizer(model, 16000.0f)) {
                    if (stopped) return;
                    int minimum = AudioRecord.getMinBufferSize(16000,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                    if (minimum <= 0) throw new IOException("Microphone format unavailable");
                    microphone = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,
                        16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                        Math.max(minimum, 8192));
                    if (microphone.getState() != AudioRecord.STATE_INITIALIZED)
                        throw new IOException("Microphone unavailable");
                    microphone.startRecording();
                    if (microphone.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING)
                        throw new IOException("Microphone did not start");

                    byte[] audio = new byte[4096];
                    String previous = "", appliedGrammar="";
                    Boolean capturing = null;
                    long lastAudio = 0, nextCaptureCheck = 0;
                    while (!stopped && !finishing) {
                        String requestedGrammar=grammar;
                        if (!requestedGrammar.equals(appliedGrammar) && previous.isEmpty()) {
                            // Only this worker touches the recognizer. Reset at a
                            // boundary, never replace a graph mid-utterance.
                            recognizer.reset();
                            recognizer.setGrammar(requestedGrammar);
                            appliedGrammar=requestedGrammar;
                            emit("grammar", "Phrase list active");
                        }
                        int count = microphone.read(audio, 0, audio.length, AudioRecord.READ_NON_BLOCKING);
                        if (count < 0) throw new IOException("Microphone read failed: " + count);
                        long now = SystemClock.elapsedRealtime();
                        if (count > 0) lastAudio = now;
                        if (now >= nextCaptureCheck) {
                            nextCaptureCheck = now + 250;
                            boolean available = lastAudio > 0 && now - lastAudio < 750;
                            if (Build.VERSION.SDK_INT >= 29) {
                                AudioRecordingConfiguration recording = microphone.getActiveRecordingConfiguration();
                                available = available && recording != null && !recording.isClientSilenced();
                            }
                            if (capturing == null || capturing != available) {
                                if (Boolean.TRUE.equals(capturing) && !available) {
                                    recognizer.reset(); previous = "";
                                }
                                capturing = available;
                                emit("capture", available ? "active" : "unavailable");
                            }
                        }
                        if (count == 0) { Thread.sleep(20); continue; }
                        if (!Boolean.TRUE.equals(capturing)) continue;
                        boolean complete = recognizer.acceptWaveForm(audio, count);
                        JSONObject result = new JSONObject(complete ? recognizer.getResult() : recognizer.getPartialResult());
                        String text = result.optString(complete ? "text" : "partial", "").replace("[unk]", "").trim();
                        if (complete || !text.equals(previous)) emit(complete ? "final" : "partial", text);
                        previous = complete ? "" : text;
                    }
                    if (finishing && !stopped) {
                        emit("final", new JSONObject(recognizer.getFinalResult()).optString("text", ""));
                        emit("finished", "");
                    }
                }
            } catch (Throwable error) {
                if (!stopped) {
                    try { emit("error", error.toString()); } catch (Exception ignored) {}
                }
            } finally {
                if (microphone != null) {
                    try {
                        if (microphone.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) microphone.stop();
                    } finally { microphone.release(); }
                }
            }
        }
    }
}
