package app.outthedoor.door;

import android.Manifest;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract.Instances;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * DeviceCalendar: reads upcoming events from the calendars synced on this phone
 * (Google Calendar included), so the app needs no Google sign-in.
 *
 * Read-only. Nothing leaves the phone: events go straight to the web app.
 *
 * JS:
 *   requestPermissions({ permissions: ['calendar'] }) -> { calendar: 'granted' | 'denied' | ... }
 *   events({ from, to })  (ms since epoch)           -> { events: [{ id, begin, end, title, place }] }
 */
@CapacitorPlugin(
    name = "DeviceCalendar",
    permissions = { @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR }) }
)
public class DeviceCalendarPlugin extends Plugin {

    /* Most events we hand back in one go; two days of plans never get near this. */
    private static final int MAX_EVENTS = 40;
    /* Default window when JS gives none: the next two days. */
    private static final long TWO_DAYS_MS = 48L * 60 * 60 * 1000;

    /* Columns we read, in this order (index used below). */
    private static final String[] COLUMNS = {
        Instances.EVENT_ID,        /* 0 */
        Instances.BEGIN,           /* 1 */
        Instances.END,             /* 2 */
        Instances.TITLE,           /* 3 */
        Instances.EVENT_LOCATION,  /* 4 */
    };

    /*
     * Timed events only (all-day events have no leave-by time), from calendars
     * the user has switched on, and not cancelled.
     */
    private static final String SELECTION =
        Instances.VISIBLE + " = 1 AND " + Instances.ALL_DAY + " = 0 AND ("
        + Instances.STATUS + " IS NULL OR " + Instances.STATUS + " != " + Instances.STATUS_CANCELED + ")";

    @PluginMethod
    public void events(PluginCall call) {
        if (getPermissionState("calendar") != PermissionState.GRANTED) {
            call.reject("No calendar permission");
            return;
        }
        long from = call.getLong("from", System.currentTimeMillis());
        long to = call.getLong("to", from + TWO_DAYS_MS);

        /* Instances expands repeating events into each occurrence inside [from, to]. */
        Uri.Builder uri = Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(uri, from);
        ContentUris.appendId(uri, to);

        JSArray list = new JSArray();
        try (Cursor c = getContext().getContentResolver()
                .query(uri.build(), COLUMNS, SELECTION, null, Instances.BEGIN + " ASC")) {
            while (c != null && c.moveToNext() && list.length() < MAX_EVENTS) {
                JSObject e = new JSObject();
                /* One event can repeat, so its id plus start time names this occurrence. */
                e.put("id", c.getLong(0) + "-" + c.getLong(1));
                e.put("begin", c.getLong(1));
                e.put("end", c.getLong(2));
                e.put("title", c.getString(3));
                e.put("place", c.getString(4));
                list.put(e);
            }
        } catch (Exception ex) {
            call.reject("Could not read calendar: " + ex.getMessage());
            return;
        }
        JSObject result = new JSObject();
        result.put("events", list);
        call.resolve(result);
    }
}
