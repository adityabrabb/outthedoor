package app.outthedoor.door;

import android.app.Activity;
import android.content.Intent;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.nfc.tech.NdefFormatable;
import android.os.Parcelable;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * NfcDoor: lets the web app use NFC on Android.
 *
 * - Any NFC card (metro card, college ID, a tag) can be the "door key":
 *   we only read its ID, nothing is written to it.
 * - Writes our door link onto a blank NFC tag (no NFC Tools app needed).
 *
 * Events sent to JS:
 *   "tag"     { uid, url }   a card or tag was tapped (also on cold start)
 *   "written" { ok, error }  result of a write request
 */
@CapacitorPlugin(name = "NfcDoor")
public class NfcDoorPlugin extends Plugin {

    /* Package name, written as an Android Application Record so Android opens this app. */
    private static final String PKG = "app.outthedoor.door";

    private NfcAdapter adapter;
    /* Link to write on the next tag tapped, or null when not writing. */
    private volatile String pendingWrite = null;

    @Override
    public void load() {
        adapter = NfcAdapter.getDefaultAdapter(getContext());
        /* App was launched by tapping a card: pass it on once JS is listening. */
        Intent launch = getActivity().getIntent();
        if (launch != null) handleNfcIntent(launch);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handleNfcIntent(intent);
    }

    /* While the app is open, catch every tap ourselves (no system chooser). */
    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (adapter == null || !adapter.isEnabled()) return;
        int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
                | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V;
        adapter.enableReaderMode(getActivity(), this::onTag, flags, null);
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (adapter != null) adapter.disableReaderMode(getActivity());
    }

    /* ---------- JS methods ---------- */

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("supported", adapter != null);
        r.put("enabled", adapter != null && adapter.isEnabled());
        call.resolve(r);
    }

    @PluginMethod
    public void startWrite(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) { call.reject("No url"); return; }
        pendingWrite = url;
        call.resolve();
    }

    @PluginMethod
    public void cancelWrite(PluginCall call) {
        pendingWrite = null;
        call.resolve();
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_NFC_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /* ---------- Tag handling ---------- */

    /* Called from the system's NFC intents (app was closed / in background). */
    private void handleNfcIntent(Intent intent) {
        String action = intent.getAction();
        if (!NfcAdapter.ACTION_NDEF_DISCOVERED.equals(action)
                && !NfcAdapter.ACTION_TECH_DISCOVERED.equals(action)
                && !NfcAdapter.ACTION_TAG_DISCOVERED.equals(action)) return;

        Tag tag = intent.getParcelableExtra(NfcAdapter.EXTRA_TAG);
        String url = null;
        Parcelable[] raw = intent.getParcelableArrayExtra(NfcAdapter.EXTRA_NDEF_MESSAGES);
        if (raw != null && raw.length > 0) url = firstUri((NdefMessage) raw[0]);
        emitTag(tag, url);
        /* Clear it so a screen rotation doesn't replay the tap. */
        intent.setAction(Intent.ACTION_MAIN);
    }

    /* Called by reader mode (app is open). Runs on a background thread. */
    private void onTag(Tag tag) {
        String toWrite = pendingWrite;
        if (toWrite != null) {
            JSObject r = new JSObject();
            try {
                writeLink(tag, toWrite);
                pendingWrite = null;
                r.put("ok", true);
            } catch (Exception e) {
                r.put("ok", false);
                r.put("error", e.getMessage() == null ? e.toString() : e.getMessage());
            }
            notifyListeners("written", r);
            return;
        }
        String url = null;
        Ndef ndef = Ndef.get(tag);
        if (ndef != null && ndef.getCachedNdefMessage() != null) url = firstUri(ndef.getCachedNdefMessage());
        emitTag(tag, url);
    }

    private void emitTag(Tag tag, String url) {
        JSObject r = new JSObject();
        r.put("uid", tag == null ? "" : hex(tag.getId()));
        r.put("url", url == null ? "" : url);
        /* retain=true: delivered later if JS hasn't added its listener yet (cold start). */
        notifyListeners("tag", r, true);
    }

    /* Write [link + app record] to the tag, formatting it first if it is blank. */
    private void writeLink(Tag tag, String url) throws Exception {
        NdefMessage msg = new NdefMessage(new NdefRecord[] {
            NdefRecord.createUri(url),
            NdefRecord.createApplicationRecord(PKG)
        });
        Ndef ndef = Ndef.get(tag);
        if (ndef != null) {
            ndef.connect();
            try {
                if (!ndef.isWritable()) throw new Exception("This tag is locked (read-only)");
                if (ndef.getMaxSize() < msg.toByteArray().length) throw new Exception("Tag is too small");
                ndef.writeNdefMessage(msg);
            } finally {
                ndef.close();
            }
            return;
        }
        NdefFormatable fmt = NdefFormatable.get(tag);
        if (fmt == null) throw new Exception("This card can't be written. Use a blank NFC sticker (NTAG213/215)");
        fmt.connect();
        try {
            fmt.format(msg);
        } finally {
            fmt.close();
        }
    }

    private static String firstUri(NdefMessage msg) {
        for (NdefRecord rec : msg.getRecords()) {
            android.net.Uri u = rec.toUri();
            if (u != null) return u.toString();
        }
        return null;
    }

    private static String hex(byte[] b) {
        if (b == null) return "";
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02X", x));
        return s.toString();
    }
}
