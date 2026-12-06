package pl.preficze.rodzina;

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RodzinaApiPlugin.class);
        registerPlugin(RodzinaAlarmsPlugin.class);
        registerPlugin(RodzinaLinksPlugin.class);
        registerPlugin(RodzinaUpdatesPlugin.class);
        registerPlugin(RodzinaOcrPlugin.class);
        super.onCreate(savedInstanceState);
        applyContentInsets();
        synchronized (AlarmStore.LOCK) {
            try {
                new SystemAlarmScheduler(this).reconcile(java.util.Collections.emptySet());
            } catch (Exception error) {
                android.util.Log.w("RodzinaAlarms", "System alarm startup reconciliation failed");
            }
        }
        // BridgeActivity forwards the launch intent; LocalNotifications retains its action for JS.
    }

    private void applyContentInsets() {
        // Before Android 11 the window fits system bars and adjustResize handles the keyboard.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return;
        }

        // SystemBars inset handling is disabled so only this container accounts for the IME.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        View content = findViewById(android.R.id.content);
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, windowInsets) -> {
            Insets safeArea = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime()
            );
            view.setPadding(safeArea.left, safeArea.top, safeArea.right, safeArea.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(content);
    }
}
